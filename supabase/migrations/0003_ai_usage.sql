-- Career Match Hub: daily and monthly limits on paid AI calls, and a record of what was used.
-- Run after 0002_owner_only.sql: SQL Editor -> New query -> paste -> Run. It is safe to run twice.
-- Until it has been run, every paid AI call is refused (the app falls back to its built-in rules).

create table if not exists private.ai_usage (
  id            bigint      generated always as identity primary key,
  at            timestamptz not null default now(),
  feature       text        not null,
  status        text        not null default 'started' check (status in ('started', 'ok', 'failed')),
  model         text,
  input_tokens  integer     not null default 0,
  output_tokens integer     not null default 0,
  web_searches  integer     not null default 0,
  web_fetches   integer     not null default 0
);
create index if not exists ai_usage_at on private.ai_usage (at);
alter table private.ai_usage enable row level security;
revoke all on private.ai_usage from public, anon, authenticated;

-- Takes one place from the limits before a paid call. Days and months are Toronto calendar days and months.
-- Returns {"id": n, "refused": null}, or {"id": null, "refused": "daily" | "monthly" | "feature" | "busy"}.
create or replace function public.reserve_ai_call(p_feature text, p_daily_max integer, p_monthly_max integer, p_feature_daily_max integer, p_max_concurrent integer)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_day   timestamptz := date_trunc('day', now() at time zone 'America/Toronto') at time zone 'America/Toronto';
  v_month timestamptz := date_trunc('month', now() at time zone 'America/Toronto') at time zone 'America/Toronto';
  v_id    bigint;
  v_why   text;
begin
  if not private.is_owner() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_feature is null or p_feature !~ '^[a-z0-9-]{1,40}$'
     or p_daily_max is null or p_daily_max not between 0 and 10000
     or p_monthly_max is null or p_monthly_max not between 0 and 100000
     or (p_feature_daily_max is not null and p_feature_daily_max not between 0 and 10000)
     or p_max_concurrent is null or p_max_concurrent not between 1 and 100 then
    raise exception 'invalid limit' using errcode = '22023';
  end if;
  -- One reservation at a time, so two calls arriving together cannot both take the last place.
  perform pg_advisory_xact_lock(hashtext('cmh.ai_usage'));
  delete from private.ai_usage where at < now() - interval '13 months';

  if (select count(*) from private.ai_usage where at >= v_day) >= p_daily_max then
    v_why := 'daily';
  elsif (select count(*) from private.ai_usage where at >= v_month) >= p_monthly_max then
    v_why := 'monthly';
  elsif p_feature_daily_max is not null and (select count(*) from private.ai_usage where at >= v_day and feature = p_feature) >= p_feature_daily_max then
    v_why := 'feature';
  -- A call that never reported back (a stopped server) stops counting as in progress after five minutes.
  elsif (select count(*) from private.ai_usage where status = 'started' and at > now() - interval '5 minutes') >= p_max_concurrent then
    v_why := 'busy';
  else
    insert into private.ai_usage (feature) values (p_feature) returning id into v_id;
  end if;
  return jsonb_build_object('id', v_id, 'refused', v_why);
end $$;

create or replace function public.finish_ai_call(p_id bigint, p_status text, p_model text, p_input integer, p_output integer, p_searches integer, p_fetches integer)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.is_owner() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_status not in ('ok', 'failed') then
    raise exception 'invalid status' using errcode = '22023';
  end if;
  -- Only a call still marked as started can be finished, so a record cannot be rewritten afterwards.
  update private.ai_usage set
    status        = p_status,
    model         = left(p_model, 80),
    input_tokens  = greatest(coalesce(p_input, 0), 0),
    output_tokens = greatest(coalesce(p_output, 0), 0),
    web_searches  = greatest(coalesce(p_searches, 0), 0),
    web_fetches   = greatest(coalesce(p_fetches, 0), 0)
  where id = p_id and status = 'started';
end $$;

create or replace function public.ai_usage_summary()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_day   timestamptz := date_trunc('day', now() at time zone 'America/Toronto') at time zone 'America/Toronto';
  v_month timestamptz := date_trunc('month', now() at time zone 'America/Toronto') at time zone 'America/Toronto';
  v_out   jsonb;
begin
  if not private.is_owner() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  with periods (period, since) as (values ('today', v_day), ('month', v_month)),
  totals as (
    select p.period, u.feature, u.model,
      count(*) as requests,
      count(*) filter (where u.status = 'failed') as failed,
      sum(u.input_tokens) as input_tokens,
      sum(u.output_tokens) as output_tokens,
      sum(u.web_searches) as web_searches,
      sum(u.web_fetches) as web_fetches
    from periods p join private.ai_usage u on u.at >= p.since
    group by p.period, u.feature, u.model
  )
  select jsonb_object_agg(p.period, coalesce(
    (select jsonb_agg(to_jsonb(t) - 'period' order by t.feature, t.model) from totals t where t.period = p.period), '[]'::jsonb))
  into v_out from periods p;
  return v_out;
end $$;

revoke all on function public.reserve_ai_call(text, integer, integer, integer, integer) from public, anon;
revoke all on function public.finish_ai_call(bigint, text, text, integer, integer, integer, integer) from public, anon;
revoke all on function public.ai_usage_summary() from public, anon;
grant execute on function public.reserve_ai_call(text, integer, integer, integer, integer) to authenticated;
grant execute on function public.finish_ai_call(bigint, text, text, integer, integer, integer, integer) to authenticated;
grant execute on function public.ai_usage_summary() to authenticated;
