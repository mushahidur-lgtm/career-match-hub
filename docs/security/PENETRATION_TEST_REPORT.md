# Security test report

Date: 2026-12-01. Target: the production build of `security/remediation` running on `localhost:3111`, plus the automated
suites. **This is not a penetration test of a deployed system.** No staging or production environment was authorised or
available, no live Supabase project existed, and no request left this machine except package-registry lookups for the
dependency audit. Anything marked "not tested" below needs you or a later pass.

## Method

1. Automated suites (Vitest, 860 tests on `security/remediation`, 986 on the PR #7 integration branch; Playwright, 11
   tests in Chromium) with the database and Anthropic replaced by stand-ins at the network layer, and the SQL
   migrations run in an in-process Postgres (PGlite) that imitates Supabase's roles.
2. A production build started with `next start` with **no** Supabase variables, probed with `curl`. That configuration is
   the one a mis-set deployment would have, so it shows that the app fails closed.
3. Dependency audit and a scan of all Git refs for credential patterns.

## Results against the 20 requested areas

| # | Area | Result | Evidence |
| --- | --- | --- | --- |
| 1 | Unauthenticated API access | **Pass.** Every route answered 401 without credentials, for the method it serves; unsupported methods 405; the removed `parse-resume` 404 | `curl`: 9 routes; `security.test.ts` checks every `route.ts` found on disk, and that the body is never read and nothing is called |
| 2 | Authenticated but unauthorized | **Pass in tests.** A real account that is not the owner, and an anonymous session, get 403 before the body is read | `security.test.ts`. Not tested against live Supabase |
| 3 | Session expiry | **Partial.** A token the database rejects gets 401. True expiry is Supabase's behaviour | `security.test.ts` |
| 4 | Authentication bypass attempts | **Pass.** Junk and over-long `Authorization` values are refused without asking the database; forged token with sign-in unset gave 503, not access; client-supplied identity is never read | `curl` forged token: 503; `security.test.ts` |
| 5 | Rate-limit enforcement | **Pass in tests.** 12 searches a minute, the thirteenth gets 429 with `Retry-After` | `security.test.ts` |
| 6 | Distributed rate limits | **Pass in tests, not live.** Three fresh copies of the server code share one counter and stop together; the SQL function counts atomically in PGlite; a broken counter refuses rather than allows | `security.test.ts`, `database-access.test.ts` |
| 7 | Request-size enforcement | **Pass.** 413 on every body route over its cap; `curl` with a 700 KB body to search got 401 first, so nothing was read | `abuse.test.ts`, `curl` |
| 8 | Malformed input | **Pass.** Broken JSON, `null`, a string and `{}` give 400 on all body routes | `abuse.test.ts` |
| 9 | Prompt injection | **Partly tested.** Prompts mark resume and posting text as untrusted data; every quote or claim Claude returns is checked against the resume or posting and dropped if absent, and a draft is discarded if it states anything untrue. This limits what an injected instruction can make the app show; it does not stop the model reading it. I ran no live adversarial prompts (that would spend credit) | existing `hardening`, `job-insights-api`, `networking` tests |
| 10 | Cross-user Supabase access | **Pass in PGlite, not live.** Another account reads zero rows from both tables and cannot call the limit or usage functions; a visitor gets "permission denied"; before an owner is named nobody can read or write | `database-access.test.ts`, `ai-usage-database.test.ts`. Run `verify_access.sql` live |
| 11 | Resume privacy | **Pass.** No upload route; files read in the browser; hostile archives rejected | `resume-file.test.ts`, Playwright reading PDF, DOCX, TXT without a network call |
| 12 | Cloud backup access | **Pass in tests, not live.** Owner-only policies; contact details removed from resume-derived text | `cloud-redaction.test.ts`, `database-access.test.ts` |
| 13 | CSV formula injection | **Pass.** Cells starting `=`, `+`, `-`, `@`, tab or return are prefixed | `analysis.test.ts`, `refine.test.ts` |
| 14 | External URL validation | **Pass in tests.** Links open only `http` and `https`; server page reads go through `safe-fetch.ts` (public addresses only, DNS pinned, redirects re-checked, job-system allowlist) | PR #7's `job-check.test.ts`, `security-page-reader.md`. Not tested against the open internet |
| 15 | Cron-secret validation | **Pass.** No secret, wrong secret, short secret, or no configured secret: 401, never open; eleventh try from one address in a minute: 429 | `curl`, `abuse.test.ts`, `cloud.test.ts` |
| 16 | AI usage limits | **Pass in tests.** Daily, monthly, per-feature, concurrency; zero means none; refusals stop before Claude is called; unreachable counter stops it; one record per call; a finished record cannot be rewritten; double submissions send one request | `ai-usage-database.test.ts` (12), `ai-usage.test.ts` (13) |
| 17 | API error handling | **Pass.** Generic messages; logs carry only the error type and status; a scan fails the build if any code logs an error message | `security.test.ts` |
| 18 | Security headers | **Pass, observed.** Real response from the built server: CSP (`frame-ancestors 'none'`, `object-src 'none'`, no `unsafe-eval`), HSTS two years, `nosniff`, `X-Frame-Options: DENY`, no referrer, Permissions-Policy, COOP, `noindex`; API responses `Cache-Control: no-store`. The CSP still allows inline scripts and styles (accepted risk) | `curl -I`, Playwright header test |
| 19 | Dependency vulnerabilities | **Pass.** `npm audit` and `npm audit --omit=dev`: 0, after `cross-spawn` 7.0.6 to 7.1.2 | audit output; baseline was 1 critical (dev only) |
| 20 | Regression tests | **Pass.** 860 and 986 tests, lint, type check, build, bundle check, 11 browser tests | see assessment |

## Defects found by testing

| Defect | Found by | State |
| --- | --- | --- |
| Networking drafts and recruiter search sent no sign-in, so the owner would get 401 | A search of the code for plain `fetch("/api/...")`, then a test that failed on exactly those two files | Fixed; `client-calls.test.ts` |
| A hostile-text test took 13.7 seconds on regular expressions with quadratic backtracking | The adversarial test written before the fix | Fixed; under 2 seconds |
| `/api/job-assessment` (PR #7) had no authentication at all | Reading the route; PR #8 had already warned of it | Fixed on the integration branch; both new routes are in the all-routes test |
| `/api/status` is called with no argument in one older test | Typecheck after merging PR #7 | Test updated |

## Not tested

- Any live system: Supabase policies, Vercel protection, Vercel's behaviour of `X-Forwarded-For`, GitHub Actions on Node
  22, the morning-run workflow, real job boards, real Anthropic responses and billing, Anthropic web search tool types.
- Firefox, Safari, mobile.
- Denial of service beyond the per-route limits; slow-body attacks (body reads stop at the cap but I did not test a
  trickling sender).
- Social-engineering and account takeover of your Supabase, Vercel, GitHub or Anthropic accounts: enable two-factor
  sign-in on all four.

## Verdict

Within what could be tested locally, no authentication bypass, cross-user access, secret exposure or unlimited-spend
path was found in this branch, after the fixes above. The live site is **not** protected until the code is deployed with
Supabase and Vercel set up as described in [DEPLOYMENT_SECURITY.md](DEPLOYMENT_SECURITY.md).
