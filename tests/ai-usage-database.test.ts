import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/** The AI usage limits of migration 0003, run in an in-process Postgres that imitates Supabase's roles. */

const OWNER = "11111111-1111-4111-8111-111111111111";
const STRANGER = "22222222-2222-4222-8222-222222222222";

const SUPABASE_LIKE = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth, public to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
`;

const migration = (name: string) => readFileSync(fileURLToPath(new URL(`../supabase/migrations/${name}`, import.meta.url)), "utf8");

let db: PGlite;

async function as(role: "anon" | "authenticated", who: string | null, sql: string) {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role ${role}`);
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [who ?? ""]);
    return tx.query<Record<string, unknown>>(sql);
  });
}
const owner = (sql: string) => as("authenticated", OWNER, sql);

const reserve = async (feature: string, daily = 100, monthly = 1000, featureDaily: number | null = null, concurrent = 100) =>
  (await owner(`select public.reserve_ai_call('${feature}', ${daily}, ${monthly}, ${featureDaily ?? "null"}, ${concurrent}) as r`)).rows[0].r as { id: number | null; refused: string | null };
const finish = (id: number, status = "ok") => owner(`select public.finish_ai_call(${id}, '${status}', 'claude-sonnet-5-5', 1000, 200, 2, 1)`);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SUPABASE_LIKE);
  for (const name of ["0001_init.sql", "0002_owner_only.sql", "0003_ai_usage.sql", "0003_ai_usage.sql"]) await db.exec(migration(name));
  await db.exec(`insert into auth.users values ('${OWNER}', 'owner@example.com'), ('${STRANGER}', 'other@example.com')`);
  await db.exec(`insert into private.app_owner (user_id) values ('${OWNER}')`);
}, 60_000);
afterAll(() => db.close());
beforeEach(() => db.exec("delete from private.ai_usage"));

describe("who may use the usage functions", () => {
  it("refuses a visitor and another account", async () => {
    for (const sql of ["select public.reserve_ai_call('x', 1, 1, null, 1)", "select public.finish_ai_call(1, 'ok', 'm', 0, 0, 0, 0)", "select public.ai_usage_summary()"]) {
      await expect(as("anon", null, sql)).rejects.toThrow(/permission denied/);
      await expect(as("authenticated", STRANGER, sql)).rejects.toThrow(/not allowed/);
    }
  });

  it("keeps the table itself closed, even to the owner", async () => {
    await expect(owner("select * from private.ai_usage")).rejects.toThrow(/permission denied/);
  });

  it("rejects a malformed feature name or limit", async () => {
    await expect(reserve("Not A Name")).rejects.toThrow(/invalid/);
    await expect(reserve("x", -1)).rejects.toThrow(/invalid/);
  });
});

describe("limits", () => {
  it("stops at the daily limit, counting every feature", async () => {
    expect((await reserve("a", 2)).id).toBeTypeOf("number");
    expect((await reserve("b", 2)).id).toBeTypeOf("number");
    expect(await reserve("c", 2)).toEqual({ id: null, refused: "daily" });
  });

  it("stops at the monthly limit", async () => {
    await reserve("a", 100, 1);
    expect(await reserve("a", 100, 1)).toEqual({ id: null, refused: "monthly" });
  });

  it("holds one feature to its own daily limit", async () => {
    await reserve("recruiter-search", 100, 1000, 1);
    expect(await reserve("recruiter-search", 100, 1000, 1)).toEqual({ id: null, refused: "feature" });
    expect((await reserve("job-insights", 100, 1000, null)).id).toBeTypeOf("number");
  });

  it("limits calls in progress, and frees the place when one finishes", async () => {
    const first = await reserve("a", 100, 1000, null, 1);
    expect(await reserve("a", 100, 1000, null, 1)).toEqual({ id: null, refused: "busy" });
    await finish(first.id!);
    expect((await reserve("a", 100, 1000, null, 1)).id).toBeTypeOf("number");
  });

  it("does not count a call left unfinished long ago as in progress", async () => {
    await reserve("a", 100, 1000, null, 1);
    await db.exec("update private.ai_usage set at = now() - interval '10 minutes'");
    expect((await reserve("a", 100, 1000, null, 1)).id).toBeTypeOf("number");
  });

  it("does not let a zero limit through", async () => {
    expect(await reserve("a", 0)).toEqual({ id: null, refused: "daily" });
  });

  it("purges rows older than 13 months", async () => {
    await reserve("a");
    await db.exec("update private.ai_usage set at = now() - interval '14 months'");
    await reserve("b");
    expect((await db.query("select count(*)::int as n from private.ai_usage")).rows).toEqual([{ n: 1 }]);
  });
});

describe("the summary", () => {
  it("totals today and this month by feature and model", async () => {
    await finish((await reserve("job-insights")).id!);
    await finish((await reserve("job-insights")).id!, "failed");
    const summary = (await owner("select public.ai_usage_summary() as s")).rows[0].s as { today: Record<string, unknown>[]; month: Record<string, unknown>[] };
    const row = { feature: "job-insights", model: "claude-sonnet-5-5", requests: 2, failed: 1, input_tokens: 2000, output_tokens: 400, web_searches: 4, web_fetches: 2 };
    expect(summary.today).toEqual([row]);
    expect(summary.month).toEqual([row]);
  });

  it("records a finished call only once", async () => {
    const { id } = await reserve("a");
    await finish(id!);
    await owner(`select public.finish_ai_call(${id}, 'failed', 'other', 0, 0, 0, 0)`);
    expect((await db.query("select status from private.ai_usage")).rows).toEqual([{ status: "ok" }]);
  });
});
