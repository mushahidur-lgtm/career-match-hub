# Deployment security

What must be true for the deployed site to be private, what to set where, and how to check. Nothing here has been done
for you: I had no access to Vercel, Supabase or GitHub settings beyond reading GitHub's through its API, and changed
none of them.

## Current state of the live site (read-only evidence)

- The latest "Deployment smoke check" on `main` (run 46717327897, 2026-12-01 18:39 UTC) fetched the home page and
  `/api/status` with no credentials and got the page and `ai=false, jobProvider=adzuna, recruiterWebSearch=false`.
  So **Deployment Protection is not on, and the API has no sign-in** on the version deployed from `main`.
- `ai=false` means no Anthropic key is set in production, so no Claude spending is exposed. The Adzuna key is exposed
  to anyone who calls `/api/search-jobs`.
- The repository is public. GitHub secret scanning, push protection and private vulnerability reporting are on.
- The repository has **no Actions secrets or variables**, so the morning run has never been configured.

## Order of work (do not merge first)

Merging deploys to production, and with the new code **every server feature is closed until sign-in is set up**.

1. **Supabase.** Run `0001_init.sql`, `0002_owner_only.sql`, `0003_ai_usage.sql` in the SQL editor, in that order.
   Create your user. Turn **off** "Allow new users to sign up" and anonymous sign-ins; turn off unused providers.
   Name yourself the owner:
   `insert into private.app_owner (user_id) select id from auth.users where email = '<your email>';`
   Run `supabase/tests/verify_access.sql` and compare each result with its comment.
2. **Vercel environment variables** (Production and Preview; Preview can use the same project but should never get the
   service key):

   | Variable | Required | Where | Notes |
   | --- | --- | --- | --- |
   | `NEXT_PUBLIC_SUPABASE_URL` | yes | build and runtime | Public by design; fixed at build, redeploy after changing |
   | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | yes | build and runtime | Public by design; protected by row-level security |
   | `OWNER_USER_ID` | yes | server | Your Supabase user id. Empty or malformed closes every private route |
   | `ADZUNA_APP_ID`, `ADZUNA_APP_KEY` or `RAPIDAPI_KEY` | for live jobs | server | |
   | `AI_ENABLED=1`, `ANTHROPIC_API_KEY` | only for Claude | server | A key without `AI_ENABLED=1` does nothing |
   | `ANTHROPIC_MODEL` | no | server | Leave empty: default is `claude-sonnet-5-5`. Remove any old `claude-sonnet-4-5` value |
   | `AI_DAILY_LIMIT` (50), `AI_MONTHLY_LIMIT` (600), `AI_DAILY_RECRUITER_LOOKUPS` (10), `AI_MAX_CONCURRENT` (4) | no | server | Counts of calls; `0` stops them |
   | `RECRUITER_WEB_SEARCH=1` | no | server | Paid web search; also needs `AI_ENABLED` |
   | `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET` (16+ characters) | only for the morning run | server | Never `NEXT_PUBLIC`. Without the morning run, do not set the service key at all. Production only |
   | `DAILY_RUN_EMAILS` | morning run | server | Extra filter; the run is limited to `OWNER_USER_ID` regardless |
   | `TRUST_PROXY` | no | server | Only when self-hosting behind your own proxy; not needed on Vercel |

   Check after the first build: CI already proves no server value reaches browser files
   (`npm run check:bundle -- --require-values`).
3. **Vercel Deployment Protection.** Project, Settings, Deployment Protection: Vercel Authentication, scope **All
   Deployments**, so production, previews and generated URLs all ask for a Vercel login. Create no shareable links and
   no exceptions. Only if you use the morning run behind this, create **Protection Bypass for Automation** and store it
   as the GitHub secret `VERCEL_AUTOMATION_BYPASS_SECRET`; treat it as a password. I could not confirm plan
   availability for your account.
4. **Merge** (your decision): pull request #8, or `security/remediation` which contains it. Then PR #7 from
   `integration/pr7-on-remediation`.
5. **Check** (all read-only): a private window shows Vercel's login, not the app; signed in to the app, Settings shows
   your job source; a search works; **Settings, Claude usage, Show usage** responds. Then run the "Deployment smoke
   check" workflow by hand with your address.

## GitHub settings

| Setting | State found | Action |
| --- | --- | --- |
| Ruleset "Protect main branch" | Active: pull request required (0 approvals, threads must be resolved), no deletion, no force push, no bypass actors | Add **required status checks**: `Unit tests, lint, typecheck, build`, `Browser smoke tests`, `Analyze (javascript-typescript)`, `Review changed dependencies`. Optionally require 1 approval, noting you are the only collaborator |
| Secret scanning, push protection | On | None |
| Private vulnerability reporting | On | None; `SECURITY.md` points to it |
| Dependabot security updates | **Off** | Turn on (Settings, Code security) |
| Dependabot alerts | 1 open (`cross-spawn`, dev only) | Closes when the lockfile fix lands |
| CodeQL | Runs; 4 open alerts (3 on `main` code, 1 in PR #7) | See assessment findings 13, 14, 15 |
| Default workflow permissions | Read; Actions cannot approve pull requests | Good |
| Actions allowed | All, SHA pinning not required | Optional hardening: pin third-party actions to commit SHAs. The workflows use only `actions/*` and `github/codeql-action` |
| Repository visibility | Public | Your decision. The code holds no secrets; the security design is documented openly. Keeping it public lets others read how the site is protected; making it private reduces what an attacker can study. I did not change it, and did not add a licence (that depends on how you intend to distribute it) |

## The morning run

- **Schedule: use Vercel Cron.** GitHub's scheduler is not reliable enough for a morning job. Its own history for this
  repository shows the runs asked for at 12:00, 13:00 and 15:00 UTC starting between about 19:30 and 05:30 UTC the same
  or next day, 8 to 14 hours late, on every day I could see (2026-11-27 to 2026-12-01, 12 runs), and none on 2026-12-01
  by 19:00 UTC. A morning run that happens in the evening is not a morning run, and "late is fine" was wrong. `vercel.json`
  now asks Vercel to call the endpoint daily at 12:00 and at 13:00 UTC. 8:00 in Toronto is 12:00 UTC in summer and 13:00
  UTC in winter; the endpoint runs only from 8:00 Toronto time and once per Toronto day, so whichever call is too early
  does nothing (`tests/cloud.test.ts`, `tests/schedule-dst.test.ts`, `tests/cron-vercel.test.ts`). Vercel's documentation
  (pages dated 2026-07-15 and 2026-08-11) says cron jobs are available on all plans, on Hobby run once a day within the
  scheduled hour (so about 8:00 to 8:59 Toronto time), run only on the production deployment, send
  `Authorization: Bearer <CRON_SECRET>` with a GET, are not retried, and may occasionally be delivered twice or missed.
  **Not verified:** whether Deployment Protection lets Vercel's own call through (the documentation I read does not say),
  and no cron has run, because nothing is deployed. After deploying, open the project's Schedules, Cron Jobs tab and read
  the first invocation's log. The GitHub workflow is kept for manual runs and as a backup; if you use Vercel Cron alone,
  set the repository variable `MORNING_RUN` to `off` so it does not report failures.
- **Authentication.** `Authorization: Bearer <CRON_SECRET>`, compared in constant time; an unset or short secret means
  no access, never open access. The endpoint then runs only for the one account in `OWNER_USER_ID`. The secret also
  authorises `{"force":true}`, which re-runs the day's searches and spends job-board quota again, so treat the secret as
  the key to that quota.
- **What changed.** Before, a missing `SITE_URL` or `CRON_SECRET` printed a notice and **succeeded**, so every run since
  setup showed green while doing nothing (the three most recent runs on 2026-12-01 each lasted 6 to 7 seconds and logged
  "Morning run not set up yet"). Now it **fails** with an error naming what is missing, unless the repository variable
  `MORNING_RUN` is `off`. It also refuses a `SITE_URL` that is not `https://`, retries a failed call once after 30
  seconds, and cannot run twice at once (`concurrency` group).
- **To turn it on:** add repository secrets `SITE_URL` (for example `https://career-match-hub.vercel.app`) and
  `CRON_SECRET` (the same value as in Vercel), plus Vercel's `SUPABASE_SERVICE_ROLE_KEY`, then turn on sync in the app
  (the run reads your synced resume). To leave it off: Settings, Secrets and variables, Variables, `MORNING_RUN` = `off`.
  I did not run it and will not without your say-so, because it searches and spends job-board quota.
- **Failure notifications:** GitHub emails you when a scheduled workflow fails, which is what the change relies on.
  There is no other notification channel.
- GitHub also disables scheduled workflows after 60 days without repository activity.

## Environments

Preview deployments should have no production credentials: give Preview only the three sign-in values (and no
`SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`, `ANTHROPIC_API_KEY`), or, better, protect them with Deployment Protection as
above. The CSP's `connect-src` allows only this site and your Supabase origin.

## Spending protection (summary)

1. App limits per day, month, feature and concurrency (`0003`), failing closed.
2. Per-call output caps and one overall deadline on web lookups.
3. AI off unless `AI_ENABLED=1`; web search needs a second switch.
4. **Set a monthly spend limit in the Anthropic Console as well.** The app's limits count calls, not dollars, and the
   Console limit is the only control that stops every path.
