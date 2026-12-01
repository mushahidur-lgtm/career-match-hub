# Data privacy review

Scope: what personal information the app handles, where it goes, who can reach it, how long it lives and how it is
deleted. Based on the code and tests; **no live Supabase project or Anthropic account was inspected**.

## Personal information inventory and data flows

| Data | Where it starts | Where it goes | Kept where, how long |
| --- | --- | --- | --- |
| Resume file (PDF, DOCX, TXT) | Your disk | Read in the browser only (`src/lib/resume-file.ts`); the file never reaches the server | Not kept; only its text is |
| Resume text, profile (skills, titles, summary) | Parsed in the browser | Browser storage. Sent to your server with each search for scoring, held in memory for that request. With Claude on, also to Anthropic | Browser: until you erase it. Server: not stored. Anthropic: per Anthropic's terms for the API (I have not verified their retention period) |
| Name, email, phone, LinkedIn on the resume | Resume text | Same as above. Email, phone and LinkedIn text are removed before the cloud copy | See cloud row |
| Employment history, skills, certificates, eligibility answers | Resume and your own entry | Same as resume text; eligibility facts stay in the browser and in the cloud copy if sync is on | Same |
| Job applications, notes, interviews, cover letters | You | Browser. Cloud copy only if sync is on, **in full** | Until you delete them |
| Recruiter and networking contacts | The posting text, a web lookup you ran, or your entry | Browser. Web lookups send the company and job title (not your resume) to Anthropic. Cloud copy in full if sync is on | Until you delete them |
| AI-generated documents (insights, prep, drafts) | Claude | Browser; cached suggestions in browser storage | Until erased |
| Search history | You | Browser, capped (1,500 jobs, 500 searches); cloud copy if sync is on | Rolling |
| Cloud backup | Browser, when you turn sync on | `public.user_data` (one row) and `public.daily_runs` in your Supabase project | Daily runs: 30 days, pruned by each run. Backup: until you delete it |
| AI usage record (this work) | The server, per Claude call | `private.ai_usage`: feature, model, token counts, status, time. **No prompt, no resume, no output** | 13 months, pruned on each reservation |
| Sign-in session | Supabase | Browser storage (`sb-...-auth-token`) | Until sign-out or erase |

Nothing is written to any storage bucket (there is no file storage in the app), to server disk, or to a public
directory; `tests/security.test.ts` fails if a migration or the code touches Supabase storage.

## Supabase review

| Control | State | Evidence |
| --- | --- | --- |
| Row-level security on every table in `public` and `private` | Yes | `0001`, `0002`, `0003`; `verify_access.sql` query 1 checks your live project |
| Another account reads or changes your rows | No: restrictive `owner only` policy on top of per-user policies, no grants for visitors | `tests/database-access.test.ts` in PGlite; **not run live** |
| Functions callable by visitors | None from this app; limits and usage functions raise `not allowed` unless the caller is the owner | `ai-usage-database.test.ts`, `database-access.test.ts` |
| Direct client access to the usage and limit tables | None: the `private` schema is not exposed by the API and the tables grant nothing | `ai-usage-database.test.ts` "keeps the table itself closed" |
| Service-role key | Server only, one file, used only by the morning run; absent from browser files | `check:bundle` in CI; ran locally: 27 files, none |
| Encryption in transit | HTTPS to Supabase and Anthropic; HSTS sent by the site | `security-headers.ts` |
| Encryption at rest | Supabase encrypts its storage; the app adds no extra layer, and the cloud backup is readable by the Supabase project admin | Not verified by me |
| Who can read the cloud backup | Your signed-in account; anyone with Supabase dashboard, SQL or service-key access to your project | Protect those accounts |
| Browser storage is encrypted | **No**. Resume text, applications and the session token sit in `localStorage` in clear text (CodeQL alert 3, accepted) | Anyone using your browser profile can read it |

## Data minimisation

- Resume files are not uploaded. The old upload route is removed.
- The cloud copy drops email addresses, phone numbers and LinkedIn addresses that match known patterns from everything
  that came from a resume (`src/lib/cloud/redact.ts`, `tests/cloud-redaction.test.ts`). What is **not** removed: names,
  street addresses, phone numbers in unusual formats, anything you typed yourself (notes, cover letters, contacts), and
  the resume's remaining text. If that is more than you want in the cloud, leave sync off: it is optional, and the
  app, including search, works without it once you are signed in.
- Anthropic receives resume text only when you switch Claude on (`AI_ENABLED=1`), and only for the action you press.
- The usage record stores counts, not content.

## Retention and deletion

| What | Rule | How to delete |
| --- | --- | --- |
| Everything in this browser | Kept until you remove it | **Settings, Erase this device** (new): removes every `cmh:` key and the sign-in session, then reloads. Export a backup first if you may want it. Does not touch the cloud |
| Upgrade copies in this browser | Kept after an upgrade | Settings, Delete upgrade copies (existing) |
| Cloud backup and morning runs | Until deleted; runs older than 30 days are pruned by each morning run | **Settings, Cloud sync, Delete my cloud data** (existing). It deletes your rows only, using your own sign-in and the owner-only policies, so it cannot touch another account's records |
| AI usage record | 13 months | Rows older than that are removed on the next reservation. To clear it now: `delete from private.ai_usage;` in the SQL editor |
| Rate-limit counters | 2 days | Pruned automatically |
| Supabase automatic backups | Supabase's own schedule (plan dependent) | A deleted row can remain in a Supabase project backup until that backup expires. I cannot see or change that; check your plan |

Deleting cloud data does **not** erase the browser, and erasing the browser does **not** delete the cloud copy. Delete
the cloud copy first if you want both gone, then erase the device (the page says so).

Nothing in this work deleted any data, and no destructive statement was run against any database.

## Recommendations

1. Keep sync off unless you need a second device. If you turn it on, treat the Supabase project like the resume itself.
2. Turn on Vercel Deployment Protection so the page is not public, even though it holds no personal data.
3. Use a browser profile only you can open; there is no passcode on browser storage.
4. If you want encrypted browser storage, that is a separate design (a passphrase-derived key); I did not start it.
5. Check Anthropic's current data-retention terms for your account before turning Claude on with a real resume.
