# Security assessment

Assessment date: 2026-12-01. Scope: the repository `mushahidur-lgtm/career-match-hub`, its open pull requests #7 and #8,
its GitHub settings (read through the GitHub API) and the local development environment. **Nothing live was tested**: no
Supabase project, Vercel project, Anthropic key or job-board key was available, and production was not probed.

## Executive summary

- **The code on `main` that is live today has no sign-in on any API route.** Search, resume analysis, recruiter lookups and
  the rest answer anyone who can reach the site. The most recent deployment smoke check on `main` (GitHub Actions run
  46717327897, 2026-12-01 18:39 UTC) reached the home page and `/api/status` without a credential and read
  `ai=false, jobProvider=adzuna`. So today a stranger can spend your Adzuna quota; they cannot spend Anthropic credit
  because no key is set in production. This is the main exposure, and it is closed only when pull request #8 (or the
  branch below, which contains it) is merged **after** the manual setup in
  [DEPLOYMENT_SECURITY.md](DEPLOYMENT_SECURITY.md).
- Pull request #8 is a sound design: one owner account, fail-closed configuration, owner-only database policies, a limit
  shared by every server instance, security headers, redaction of contact details from the cloud copy. I reviewed it
  line by line and kept it. It has **one defect that would have broken the app for you**: the networking-draft and
  recruiter-search screens called their routes without the sign-in token, so you would have received 401 on both. That
  is fixed here and guarded by a test.
- Pull request #8 did not limit or record Claude spending, and the default model had been retired the day before this
  review (`claude-sonnet-4-5`, retired 2026-11-30). Both are fixed here.
- Four pieces of work are on local branches. Nothing was pushed, merged or deployed.

| Branch | What it is |
| --- | --- |
| `security/remediation` | PR #8 (`security/private-app`) plus everything in this report except PR #7 |
| `integration/pr7-on-remediation` | `security/remediation` plus PR #7 (`feat/phase2-job-intelligence`), conflicts resolved, both new routes secured |
| `backup/matching-wip-2026-12-01` | Your untouched local matching work (f4d84bc) |
| `main` | Untouched, at `2267418`, the same as `origin/main` |

A full recovery bundle of every local ref, the stash, `prompt/` and `.claude/` is in
`C:\Users\mosra\Downloads\career-match-hub-recovery-2026-12-01\` (see [REMEDIATION_PLAN.md](REMEDIATION_PLAN.md)).

**Ready for restricted production use?** Not yet, and not by code alone. The code is ready to merge. Before it is live:
Supabase set up and verified (`verify_access.sql`), Vercel Deployment Protection on, environment variables set, then merge.
Until you do that, the live site stays as exposed as it is now.

## Original findings and where each stands

Statuses: FIXED AND VERIFIED, FIXED BUT NOT VERIFIED, PARTIALLY FIXED, NOT FIXED, REQUIRES MANUAL ACTION, ACCEPTED RISK.
"Verified" means a test that I ran, named in the last column. Tests use an in-process Postgres (PGlite) imitating
Supabase and stand-ins for the network, never a live service, so anything about live Supabase, Vercel or GitHub
settings can at most be FIXED BUT NOT VERIFIED.

| # | Finding | Status | Evidence or next step |
| --- | --- | --- | --- |
| 1 | No authentication on any API route on `main` (live) | FIXED BUT NOT VERIFIED | Fixed in code by PR #8. 401/403/503 behaviour proven by `tests/security.test.ts`; not deployed |
| 2 | With `DAILY_RUN_EMAILS` empty, any account passed authorization | FIXED AND VERIFIED | Access is `OWNER_USER_ID` only; missing or malformed value gives 503 on every private route (`security.test.ts`, "without ... every private route is closed"); morning run refuses with no owner |
| 3 | Networking drafts and recruiter search sent no sign-in (defect in PR #8) | FIXED AND VERIFIED | `tests/client-calls.test.ts` failed on both files, passes after the fix |
| 4 | Rate limits held in one server instance's memory | FIXED BUT NOT VERIFIED | PR #8's shared counter in Postgres (`take_rate_limit`), atomic via `ON CONFLICT`. Proven across simulated instances and in PGlite; not on Vercel |
| 5 | `X-Forwarded-For` believed from anywhere | FIXED AND VERIFIED | Believed only on Vercel (which overwrites it, per Vercel's docs) or with `TRUST_PROXY=1`; `tests/abuse.test.ts` |
| 6 | Pre-sign-in limiter is per instance | ACCEPTED RISK (proposed, needs your confirmation) | Every attempt is also checked by Supabase, which has its own limits. A stolen-token flood is bounded by the shared owner limits |
| 7 | No limit or record of Claude spending | FIXED AND VERIFIED | Migration `0003`, daily, monthly, per-feature, concurrency; `tests/ai-usage-database.test.ts` (PGlite), `tests/ai-usage.test.ts` |
| 8 | Default model retired (`claude-sonnet-4-5`, 2026-11-30) | FIXED AND VERIFIED | Default is `claude-sonnet-5-5`, which Anthropic's deprecation page lists as active until at least 2027-09-28; asserted in `ai-usage.test.ts`. Web-search tool types were not exercised against the live API |
| 9 | Output budgets of 16,000 tokens on every call | FIXED BUT NOT VERIFIED | Now 8,000 for analysis and insights, 10,000 interview prep, 3,000 drafts, 16,000 only for 10-job review batches. No test covers the caps, and the model's thinking counts toward them, so a cap that is too low would truncate an answer (a paid call that errors). Run one real call per AI feature after deploying |
| 10 | Repeated identical AI request paid twice | FIXED AND VERIFIED | Identical in-flight calls share one request (per instance); `ai-usage.test.ts`. Across instances the concurrency limit applies |
| 11 | Morning run "succeeds" without running | FIXED BUT NOT VERIFIED | Workflow now fails when `SITE_URL` or `CRON_SECRET` is missing. `gh secret list` is empty, so the run has never been configured: REQUIRES MANUAL ACTION. I did not trigger it |
| 11b | GitHub's scheduler starts the morning run hours late | PARTIALLY FIXED | GitHub's own run history: scheduled starts for the 12:00, 13:00 and 15:00 UTC slots have been arriving between about 19:30 and 05:30 UTC, i.e. 8 to 14 hours late (mid-afternoon to evening in Toronto), so "8:00 AM" has not been true. Added Vercel Cron (`vercel.json`, daily at 12:00 and 13:00 UTC, Vercel documents Hobby jobs as starting within the scheduled hour) and a GET handler on the endpoint. Not deployed, so unproven; the GitHub workflow remains as a manual and backup trigger |
| 12 | Cron endpoint guessable without limit | FIXED AND VERIFIED | Constant-time secret check (existing) plus 10 tries a minute per address; `abuse.test.ts` |
| 13 | CodeQL polynomial-regex alerts 1, 2, 9 | FIXED AND VERIFIED | Fixes from PR #7 ported; adversarial test took 13.7 s before and under 2 s after (`tests/slow-regex.test.ts`). The alerts close after a push and scan |
| 14 | CodeQL alert 3, clear-text storage in `use-persistent-state.ts` | ACCEPTED RISK | The app keeps your data in browser storage by design. Mitigation added: "Erase this device". Needs your confirmation |
| 15 | CodeQL alert 15, request forgery in `safe-fetch.ts` (PR #7) | ACCEPTED RISK | Reviewed: public addresses only, DNS pinned, redirects re-checked, allowlist of job systems, size and time limits, tests. A fetch of a user-supplied address is the feature. Dismiss with that reason after you agree |
| 16 | Critical `cross-spawn` advisory (GHSA-ghv9-86vm-4v8m) | FIXED AND VERIFIED | Development-only, via ESLint. `cross-spawn` 7.0.6 to 7.1.2 by a plain `npm audit fix`; `npm audit` and `npm audit --omit=dev` both report 0. Advisory published 2026-12-01 |
| 17 | Node 26 locally, 22 in CI | FIXED BUT NOT VERIFIED | `.nvmrc` and CI both use 22; `engines` `>=22.12.0`. Node 22 is not installed here, so CI on 22 has not been run on this branch |
| 18 | `main` ruleset requires no status checks | REQUIRES MANUAL ACTION | Ruleset exists: pull request required, no force push, no deletion, threads resolved. Add required checks (list in DEPLOYMENT_SECURITY.md) |
| 19 | Dependabot security updates off | REQUIRES MANUAL ACTION | Secret scanning, push protection and private vulnerability reporting are on |
| 20 | Vercel Deployment Protection | REQUIRES MANUAL ACTION | The public smoke check shows the page is reachable by anyone |
| 21 | Supabase sign-ups, RLS, owner row | REQUIRES MANUAL ACTION | Steps and verification SQL in `docs/security-hardening.md` and `supabase/tests/verify_access.sql` |
| 22 | Repository is public | REQUIRES MANUAL ACTION | Your decision. I found no credentials in any ref (details below) |
| 22b | Your email address is on every commit in the public repository | REQUIRES MANUAL ACTION | 46 commits on `main` carry it as author, and so do the commits made here. Forward-only fix: GitHub, Settings, Emails, tick "Keep my email addresses private" and "Block command line pushes that expose my email", then `git config user.email <id>+<name>@users.noreply.github.com`. Rewriting existing history would need a force push, which I did not do and will not do without you asking |
| 23 | Cloud copy held contact details from the resume | PARTIALLY FIXED | PR #8 removes recognised email, phone and LinkedIn text (`tests/cloud-redaction.test.ts`). Names, street addresses, cover letters, notes and saved contacts still sync in full, and the resume text itself syncs |
| 24 | No way to erase this browser | FIXED AND VERIFIED | "Erase this device" in Settings; `abuse.test.ts` checks which keys go and that others stay |
| 25 | CSV formula injection | FIXED AND VERIFIED | Existing `csvCell`; tests in `analysis.test.ts` and `refine.test.ts` |
| 26 | CSP allows inline scripts and styles | ACCEPTED RISK (proposed, needs your confirmation) | Next writes inline scripts; nonces would force dynamic rendering. Everything else is limited to this site and your database |
| 27 | Session token in `localStorage` | ACCEPTED RISK (proposed, needs your confirmation) | Cookie sessions are a redesign. Mitigated by the CSP and by Erase this device |
| 28 | Two morning-run calls at once could both search | ACCEPTED RISK (proposed, needs your confirmation) | Workflow `concurrency` group stops the common case; the day's result is unique per day in the database |
| 29 | Two new routes in PR #7 had no owner check on one of them | FIXED AND VERIFIED | `job-assessment` had none, `job-check` used sign-in but not the shared limit. Both now use the same guard, are in the all-routes test and the 400/413 matrix (integration branch) |
| 30 | Dependabot major upgrades (TypeScript 7, ESLint 10, `@types/node` 26) | NOT FIXED, deliberately | Kept separate from security work, as asked. PR #11 (CodeQL action 4) and #10 (minor and patch) are the safe ones to take first |

## What I checked and found no problem with

- **Secrets and personal data in history.** I scanned every ref, including the stash and backup branch, for Anthropic,
  Supabase, GitHub and private-key patterns: none. The only personal address in history is the commit author address.
  `prompt/` (46 files, the original build prompts) and `.claude/launch.json` are untracked and now ignored. The wiki
  branch `docs/project-wiki` holds a generic prompt library: none of its 15 prompt files has the same content as a
  local one (compared by hash), and a sample of 13 local prompt files found one long line that also appears in
  `src/app/page.tsx` (an on-screen message the prompt quoted), nothing else. The sample was not exhaustive.
- **Service-role key.** Read in one `server-only` file (`src/lib/cloud/admin.ts`), used only by the morning run, and CI
  fails the build if any server secret appears in browser files (`scripts/check-bundle.mjs`, ran: 27 files, none).
- **Row-level security.** Restrictive owner-only policies on both tables, no table privileges for visitors, a private
  schema the API does not expose, no storage buckets at all. Verified in PGlite (`tests/database-access.test.ts`,
  `ai-usage-database.test.ts`): another signed-in account sees nothing and cannot call any function.
- **Resume files.** Never uploaded; read in the browser, with archive-bomb checks (`tests/resume-file.test.ts`).
  The old `/api/parse-resume` route is gone.
- **External addresses.** Links open only `http` and `https` (`safeUrl`); the server reads pages only on known job
  systems through `safe-fetch.ts`.

## Test summary

| Check | Result | Branch |
| --- | --- | --- |
| `npm test` (Node 26.13) | 858 passed, 46 files | `security/remediation` |
| `npm test` | 984 passed, 1 skipped, 53 files | `integration/pr7-on-remediation` |
| `npm run typecheck`, `npm run lint` | clean | both |
| `npm run build` and `npm run check:bundle` | clean; no server secret in 27 browser files | both |
| `npm run test:e2e` (Chromium) | 11 passed | both |
| `npm audit`, `npm audit --omit=dev` | 0 vulnerabilities | both (baseline: 1 critical, dev only) |
| Backup branch `f4d84bc`, its own tests | 701 passed, typecheck clean (run in a temporary worktree, removed) | backup |

Not run: Node 22, Firefox and Safari, any live service, `npm run benchmark` against real data, the morning-run workflow.
