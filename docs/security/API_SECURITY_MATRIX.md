# API security matrix

Every route under `src/app/api`. A test (`tests/security-docs.test.ts`) fails if a route exists that is not listed here,
and `tests/security.test.ts` fails if a route does not refuse visitors.

Routes marked **(PR #7)** exist only on `integration/pr7-on-remediation`.

## Controls by route

All private routes call `guard()` or `authenticate()` from `src/lib/cloud/guard.ts` **before reading the request body**.
That checks the bearer token with Supabase, requires the account id to equal `OWNER_USER_ID`, rejects anonymous
sessions, and then takes one place from a limit counted in the database (shared by every server instance) after one
counted in this instance's memory.

| Route | Method | Who | Shared limit | Body cap | Claude | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `/api/status` | GET | owner | in-memory only | none (no body) | no | Reports which features are on; never key values |
| `/api/search-jobs` | POST | owner | 12 / min | 600 KB | review of the top jobs, metered as `career-fit` | Zod-validated filters; spends job-board quota |
| `/api/analyze-resume` | POST | owner | 15 / min | 300 KB | metered as `analyze-resume`; falls back to the free analysis | Resume text capped at the route |
| `/api/job-insights` | POST | owner | 10 / min | 600 KB | metered as `job-insights` | 503 when Claude is off |
| `/api/interview-prep` | POST | owner | 10 / min | 600 KB | metered as `interview-prep` | 503 when Claude is off |
| `/api/networking-draft` | POST | owner | 10 / min | 800 KB | metered as `networking-draft` | AI draft discarded if it states anything untrue |
| `/api/find-recruiter` | POST | owner | 3 / min and 12 / hour, plus an instance cap | 64 KB | web search, metered as `recruiter-search`, own daily cap | Needs `AI_ENABLED=1` and `RECRUITER_WEB_SEARCH=1`; one overall deadline; never retried |
| `/api/ai-usage` | GET | owner | 30 / min | none | no | Totals and estimates only; no content, no keys |
| `/api/job-check` (PR #7) | POST | owner | 15 / min | 300 KB | no | Reads pages only on known job systems, through `safe-fetch.ts`; uses JSearch quota |
| `/api/job-assessment` (PR #7) | POST | owner | 6 / min | 600 KB | metered as `job-assessment` | Quotes not in the resume or posting are removed |
| `/api/cron/daily` | POST | `CRON_SECRET` bearer, constant-time compare, at least 16 characters | 10 / min per address, in memory | read only after the secret matches | no | Runs only for `OWNER_USER_ID`; refuses when the secret, the service key or the owner is missing |

Removed: `/api/parse-resume`. Resume files are read in the browser and never reach the server.

## Responses

| Situation | Status | Tests |
| --- | --- | --- |
| No `Authorization` header, or not a bearer token | 401 before the body is read | `security.test.ts` "answers 401 without a sign-in, and reads and calls nothing" |
| Forged or expired token | 401 | `security.test.ts` "made-up or expired token" |
| Real account that is not the owner; anonymous session | 403 before the body is read | `security.test.ts` "refuses another account, and an anonymous session" |
| `OWNER_USER_ID`, Supabase URL or anon key missing or malformed | 503 for everyone, owner included | `security.test.ts` "without ... every private route is closed" |
| Limit counter cannot be reached | 503, nothing runs | `security.test.ts` "refused, not let through" |
| Malformed JSON, wrong shape, missing field | 400 | `abuse.test.ts` "answers 400" (every body route) |
| Body over the cap | 413, stopped while reading | `abuse.test.ts` "answers 413"; `security.test.ts` "held to size limits" |
| Over a limit | 429 with `Retry-After` for the shared limits | `security.test.ts` "shares one limit across server instances" |
| Over an AI limit | 429 (daily, monthly, feature, busy) or 503 (cannot be checked); Claude not called | `ai-usage.test.ts` |
| Server failure | Generic message; only the error type and HTTP status are logged | `security.test.ts` "stay out of responses and logs" |
| Cron: no or wrong secret, or no secret configured | 401 | `security.test.ts`, `cloud.test.ts` |

## Not covered

- "Expired session" is tested as a token the database stand-in rejects; real expiry behaviour belongs to Supabase.
- Limits are shared through the database, which I could only test in PGlite and with a stand-in counter, not on Vercel.
