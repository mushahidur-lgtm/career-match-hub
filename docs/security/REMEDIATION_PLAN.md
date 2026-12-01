# Remediation plan and ledger

This file is the working record of the security remediation of 2026-12-01: what was found, in what order it was done,
what was decided and why, and what still needs a person. Findings and their statuses are in
[SECURITY_ASSESSMENT.md](SECURITY_ASSESSMENT.md).

## Starting state (verified, not assumed)

The earlier assessment's figures were out of date. Checked on 2026-12-01:

| Item | Earlier assessment | Found |
| --- | --- | --- |
| GitHub `main` | `0a240a8` | `2267418` (pull requests #2, #12 and #13 had since merged) |
| Local `main` | diverged, 19 conflicts on trial merge | Identical to `origin/main`, nothing ahead; the local branch is 18 commits ahead of the unrelated `gitlab` remote only |
| Local matching work | branch `backup/matching-wip-2026-12-01` at `f4d84bc` | Present, plus `stash@{0}` holding the same work |
| `prompt/`, `.claude/` | untracked | Still untracked; now in `.gitignore` |
| Open pull requests | #7, #8 | #4, #5, #7, #8, #9, #10, #11 (Dependabot: 4, 5, 9, 10, 11) |
| PR #8 | private-to-owner hardening | Branch `security/private-app`, already contains current `main`, all CI checks green |
| PR #7 | Phase 2 | CodeQL check **failing** (alert 15), conflicts with #8 in 4 files (5 once `.gitignore` changed) |

## Recovery point

Taken before any change, outside the repository:

```
C:\Users\mosra\Downloads\career-match-hub-recovery-2026-12-01\
  all-refs.bundle   every branch, remote-tracking ref, tag and the stash (git bundle verify: complete history)
  prompt\           copy of the 46 untracked prompt files
  .claude\          copy of launch.json
```

To restore anything:

```powershell
git bundle list-heads C:\Users\mosra\Downloads\career-match-hub-recovery-2026-12-01\all-refs.bundle
git fetch C:\Users\mosra\Downloads\career-match-hub-recovery-2026-12-01\all-refs.bundle refs/heads/backup/matching-wip-2026-12-01:refs/heads/restored-matching-wip
```

No `reset --hard`, no force push, no branch deleted, nothing pushed, no pull request merged. `main` was never checked
out for editing.

## Branches and how they relate

```
origin/main 2267418
  └─ origin/security/private-app (PR #8)
       └─ security/remediation              4 commits: AI limits, regex fixes, sign-in fix, documentation
            └─ integration/pr7-on-remediation   + PR #7 merged in (not rebased: no history rewritten)
```

I **merged** PR #7 into the integration branch rather than rebasing it. Rebasing a published branch needs a force push,
which was off the table; the merge keeps PR #7's commits intact and records the resolution in one commit. When you
want PR #7 to land, open the pull request from `integration/pr7-on-remediation` (or merge PR #8 first, then ask for
PR #7 to be re-targeted).

### Conflicts and how they were resolved

| File | Resolution |
| --- | --- |
| `.gitignore` | Kept both sets of entries |
| `README.md` | Kept both diagrams' lines; PR #7 text changed to say the owner must be signed in |
| `src/app/api/status/route.ts` | PR #8's owner check, PR #7's extra fields; `webSearchEnabled()` takes no argument any more |
| `src/lib/providers/common.ts` | PR #7's retry and timeout classification, PR #8's refusal to follow redirects on requests that carry an API key |
| `src/lib/providers/index.ts` | PR #7's provider health reporting, PR #8's content-free logging |
| `job-check`, `job-assessment` | Not textual conflicts, but not secured by inheritance either: both now call the same `guard` |

## Workstream ledger

| # | Workstream | Result |
| --- | --- | --- |
| 1 | Repository and Git security | Recovery bundle; `.gitignore` covers `prompt/`, `.claude/`; `.gitattributes` with `* text=auto eol=lf` (the repository already stores LF, so nothing was renormalised); history scanned. Visibility of the repository is left to you |
| 2 | Review PR #8 | Reviewed in full; fail-closed owner check confirmed; one defect fixed (missing sign-in on two screens). Not merged |
| 3 | Authentication and authorization on every route | Every route is in the all-routes test (new routes fail it until secured); 401 / 403 / 400 / 413 matrix added. See [API_SECURITY_MATRIX.md](API_SECURITY_MATRIX.md) |
| 4 | Rate limiting | Shared Postgres counter kept (no new service, no cost); forwarded-address trust fixed; cron endpoint limited |
| 5 | AI cost protection | Migration `0003`, per-call metering at the single chokepoint, usage card in Settings, model replaced |
| 6 | Supabase, resumes, personal data | Reviewed; "Erase this device" added; retention rules written. See [DATA_PRIVACY_REVIEW.md](DATA_PRIVACY_REVIEW.md) |
| 7 | Matching v2 stability | Compared (below). No scoring change was made, so nothing needed re-evaluating |
| 8 | Review PR #7 | Integrated on a separate branch with both routes secured |
| 9 | Dependencies, CI, GitHub | `cross-spawn` fixed; audit step in CI; Node 22 used everywhere; GitHub settings reviewed |
| 10 | Automation, deployment, final validation | Workflow repaired and found to run hours late, so Vercel Cron added; deployment guide; local validation. See [DEPLOYMENT_SECURITY.md](DEPLOYMENT_SECURITY.md) and [PENETRATION_TEST_REPORT.md](PENETRATION_TEST_REPORT.md) |

## Decisions I made (rulings)

| Decision | Why | Cost if wrong |
| --- | --- | --- |
| Build on PR #8 instead of on `main` | It already implements most of what was asked, tested; redoing it would only add risk | If you dislike PR #8's approach, this branch inherits that |
| Count Claude **calls**, not dollars, for limits | Dollars need exact token prices at call time; I will not invent them. The Settings card shows an estimate and says it is one | A cheap-looking call limit can still be expensive if a single call is huge; per-call output caps bound that |
| Fail closed when the usage counter cannot be reached | A broken counter must not mean unlimited spend | Paid AI stops working until migration `0003` is run (rules-based matching keeps working) |
| Give each call site its own output cap | The shared 16,000 default was far above what any call needs | A cap set too low truncates an answer: Claude's thinking counts toward it, so drafts got 3,000 rather than 1,200 |
| Believe `X-Forwarded-For` only on Vercel or with `TRUST_PROXY=1` | Vercel documents that it overwrites the header; elsewhere anyone can forge it | Off Vercel, all callers share one count unless `TRUST_PROXY=1` is set |
| Add Vercel Cron and keep the GitHub workflow as a backup | GitHub started the scheduled runs 8 to 14 hours late | A second scheduler; harmless because the endpoint runs once a day, but unproven until deployed |
| Make the morning-run workflow **fail** when not configured | A green run that did nothing hid the problem for weeks | You will get a failure email until you add the two secrets or set `MORNING_RUN=off` |
| Merge PR #7 into a new branch, not rebase | No history rewrite | A merge commit instead of a linear history |
| Keep Dependabot major upgrades out | You asked; also unrelated to security | They remain open |
| Port the slow-regex fixes from PR #7 into the remediation branch as well | They are security fixes and should not wait for a large feature PR | None: the same hunks, so they merge cleanly later |
| Did not port anything from the local matching backup | See below | You keep a working but un-ported branch |

## Matching: local backup compared with `main`

All three share base `8e8b101`. Local backup `f4d84bc`: 44 files, +2,435 / -215, 701 tests, typecheck clean (I ran it).
`main`: 47 files, +3,035 / -293. With PR #7, a further 79 files (+5,298 / -112) and about 980 tests.

| | Local backup | `main` | `main` + PR #7 |
| --- | --- | --- | --- |
| Engine | Edited the base `engine.ts` in place; adds `weights.ts` (tunable numbers in one file), `ranking.ts`, `job-requirements.ts` | Rewrote around `extraction.ts`, `confidence.ts`, `transfer.ts`, `knowledge.ts`, `recommend.ts`; eligibility moved to `eligibility/engine.ts` and `detect.ts` | Adds qualification gates, deep assessment, benchmark with labelled data and a recorded baseline |
| Eligibility | `eligibility-engine.ts` (the base file, extended) | Replaced; false positives fixed in #12 | Education and certification gates |
| Tests | 661 test cases, scenario baseline | 685 cases; engine comparison against a recorded v1 baseline | Largest suite; the only one with a labelled benchmark |
| Extras | Search cache (10-minute, saves job-board quota); posting-status judged from the listing | Hybrid AI shortlist, caching of AI review | Real posting checks, page reader, analytics |

**Canonical:** `main` plus PR #7. It has the stronger architecture (separated extraction, confidence and transfer
modules), the strongest tests, a benchmark, and it is what is deployed. The backup's engine edits overlap the same
functions as `main`'s rewrite, which is why the trial merge conflicted 19 times.

**Worth keeping, as small controlled ports, each with a test and a benchmark run before and after:**

1. `search-cache.ts` (the 10-minute job-board cache). Independent of scoring, saves quota. It needs the shared
   `ProviderResult` type from `main`, so port the file and wire it in `search-jobs` only.
2. `weights.ts` as a place for the tunable numbers (caps, evidence credit). A refactor with no behaviour change, only
   worth doing if you plan to tune scoring.
3. `ranking.ts`: `main` already has `search/rank.ts` doing the same job. Compare, do not copy.

**Do not port** the backup's scoring edits wholesale: I have no labelled data showing they score better, and I will not
claim improved accuracy without it. Run `npm run benchmark` (from PR #7) on a candidate port to get evidence.

## Manual actions, in order

1. Supabase: create or open the project, run migrations `0001`, `0002`, `0003`, turn off sign-ups and anonymous
   sign-ins, create your user, add the owner row, run `supabase/tests/verify_access.sql`.
2. Vercel: set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `OWNER_USER_ID`; leave Anthropic variables
   unset unless you want AI; turn on Deployment Protection (All Deployments).
3. Merge pull request #8 or `security/remediation` (your decision; it deploys).
4. After deploying, read the first Vercel cron log (Schedules, Cron Jobs). Then GitHub: add required status checks to the `main` ruleset, enable Dependabot security updates, dismiss CodeQL alerts
   3 and 15 with the reasons above if you agree, add `SITE_URL` and `CRON_SECRET` secrets (or set `MORNING_RUN=off`).
5. Anthropic Console: set a monthly spend limit regardless of the app's own limits.
6. Then, and only then, PR #7 from the integration branch.
