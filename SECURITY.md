# Security policy

Career Match Hub is a **private, single-owner application**. It is built to be used by one person, with that person's
own Supabase, Vercel, job-board and (optionally) Anthropic accounts.

## Supported versions

Only the latest commit on `main` is supported. There are no maintained release branches.

## Reporting a vulnerability

Use GitHub's private reporting: **Security, Report a vulnerability** on this repository. Please do not open a public
issue or pull request for a security problem, and do not include real resumes, keys or personal data in a report. You
can expect an acknowledgement within a week; this is a personal project, so there is no service-level commitment.

## Security architecture

- **One owner.** Every API route except the morning run requires a Supabase session whose user id equals
  `OWNER_USER_ID`. The check runs on the server before the request body is read. A missing or malformed owner,
  database URL or anon key closes every private route (503). Nothing the browser sends about who it is is trusted.
- **Database.** Row-level security on every table, an extra restrictive owner-only policy, no privileges for visitors,
  no storage buckets. The service-role key exists only on the server and only for the morning run.
- **Limits.** A request limit shared by all server instances (kept in Postgres), request-size caps, and daily, monthly,
  per-feature and concurrency limits on paid Claude calls. If a limit cannot be checked, the call is refused.
- **Browser.** Content-Security-Policy, HSTS, frame denial, no referrer, restricted permissions, no caching of API
  responses. Resume files are read in the browser and never uploaded.
- **Automation.** The morning run needs `CRON_SECRET` (constant-time check) and runs only for the owner.
- **CI.** Tests, lint, type check, build, a check that no server secret reaches browser files, `npm audit`, CodeQL and
  dependency review on every pull request.

Details: [docs/security](docs/security/SECURITY_ASSESSMENT.md), the setup guide
[docs/security-hardening.md](docs/security-hardening.md), and [the API matrix](docs/security/API_SECURITY_MATRIX.md).

## Environment variables

Names only; never commit values. `.env.example` lists all of them. **Only** `NEXT_PUBLIC_SUPABASE_URL` and
`NEXT_PUBLIC_SUPABASE_ANON_KEY` may carry the `NEXT_PUBLIC_` prefix. `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`,
`ANTHROPIC_API_KEY` and job-board keys are server-only; CI fails the build if one appears in browser files.

## Data privacy

Resume text, applications and contacts live in your browser. Optional cloud sync copies them to your own Supabase
project with recognised email addresses, phone numbers and LinkedIn addresses removed from resume-derived text; notes,
cover letters and contacts are copied in full. With Claude switched on, resume text and the posting in view are sent to
Anthropic for the action you press. See [the data review](docs/security/DATA_PRIVACY_REVIEW.md) for what is stored where,
how long, and how to delete it (Settings: Delete my cloud data, Erase this device).

## Deployment requirements

Before the site is reachable: complete the Supabase setup and run `verify_access.sql`; set the three sign-in variables;
turn on Vercel Deployment Protection for all deployments; set a monthly spend limit in the Anthropic Console if you use
Claude. See [DEPLOYMENT_SECURITY.md](docs/security/DEPLOYMENT_SECURITY.md).

## Known accepted risks

The page's content policy allows inline scripts (a Next.js constraint); the session token and data sit unencrypted in
browser storage; per-instance limits apply before sign-in. See the assessment for the full list and reasons.

## Licence

None is declared. Add one only once you have decided how the code may be used by others.
