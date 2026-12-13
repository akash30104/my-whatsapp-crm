# Baseline: upstream wacrm, unchanged

Recorded 2026-12-13 on upstream commit `183b310`, before any customisation.
Every later phase must be at least this good.

| Check | Command | Result |
|---|---|---|
| Install | `npm ci` | OK, 0 vulnerabilities |
| Types | `npm run typecheck` | Pass |
| Lint | `npm run lint` | Pass: 0 errors, 39 warnings (all upstream) |
| Tests | `npm test` | Pass: 181 files, 2027 tests |
| Build | `npm run build` | Pass (needs the Supabase values in `.env.local`) |
| Formatting | `npm run format:check` | Fails upstream: 543 files flagged. Left as is to keep diffs readable. |

Environment: Node 22.23.5, npm 10.9.9, Next.js 16.4.6.

Database: all 68 migrations (`001` to `070`, no `050` or `056`) applied with
`npx supabase db push --remote`. 38 tables.

Manual check: sign up, email confirmation, log in and dashboard work on
`http://localhost:3000`.
