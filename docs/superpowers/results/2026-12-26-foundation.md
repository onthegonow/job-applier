# Foundation results

## Baseline

Recorded 2026-12-26 on macOS with Bun 1.5.0. In the table, the first column is the untouched code (same product code as `main` at dfed8ed) and the second is after 08320ed and 216257d. Every check ran with fresh temporary `JOB_APPLIER_ROOT` and `PIKKU_DATA_DIR` folders.

Install: `bun install --frozen-lockfile`, `pikku bootstrap` and `pikku all` pass and change no tracked file.

| Check | First result | After the fix |
|---|---|---|
| `bunx --bun pikku all` | pass | pass |
| `bun run lint` | pass (warnings only) | pass (warnings only) |
| `bun run format:check` | **fail**, 13 files | pass |
| `bunx --bun pikku validate` | **fail**, 11 errors after a build (22 before) | pass after a build, 126 warnings |
| `(cd apps/app && bun run tsc)` | **fail** | pass after a build |
| `(cd packages/functions && bun run tsc)` | **fail** | pass |
| `bun test` | pass, 129 of 129 | pass, 129 of 129 |
| `(cd apps/app && bun run lint)` | pass | pass (warnings only), rerun with the Task 5 code included |
| `pikku i18n list` | pass | pass, rerun with the Task 5 code included |
| `bun run build` | pass | pass |
| `bun run package:standalone` | pass | pass |
| Packaged server on 127.0.0.1:17409: session, UI (system Chrome), résumé and cover letter PDF | pass | pass, run with the Task 5 code included, so the storage guard lets a healthy app start |

The fix is two commits: `Point database types at their generated location` and `Format files the check already flagged`. The second changes layout and `package.json` key order only; parsed before and after, all 13 files are identical. The results after the fix hold in a fresh clone with no `.pikku/db` at the repository root. In a fresh clone, run `bun run build` before the app type check and `pikku validate`.

### Failures found at first run

**Type check and validate: real defect.** `tsconfig.json` and `apps/app/tsconfig.json` mapped `#job-db/*.js` to `.pikku/db` at the repository root, but Pikku generates it in `packages/functions/.pikku/db`. A fresh checkout reported `TS2307: Cannot find module '#job-db/schema.gen.js'` in the database modules and two tests, then `TS2322` at `local-sheet-store.ts:174`. A checkout that still had an older root `.pikku/db` would have hidden this. With the mapping pointed at the generated folder in a temporary config, the backend type check passed. The 11 validate errors were these same errors. Fixed in 08320ed.

**Order dependency, not a defect.** Before `bun run build`, the app type check and validate also miss `src/paraglide` and `routeTree.gen`, which the build generates.

**Format: real, cosmetic.** `oxfmt --check` with the pinned version reports:

- `packages/emails/package.json`
- `packages/emails/project.inlang/settings.json`
- `packages/emails/src/action-email.tsx`
- `packages/emails/src/index.ts`
- `packages/emails/src/magic-link.tsx`
- `packages/emails/src/reset-password.tsx`
- `packages/functions/package.json`
- `packages/functions/src/functions/applications/application-cli.functions.ts`
- `packages/functions/src/functions/forms/forms.function.ts`
- `packages/functions/src/job-applier/local-sheet-store.ts`
- `packages/functions/src/job-applier/tracker.ts`
- `packages/functions/src/lifecycle.ts`
- `packages/functions/src/wirings/scout.http.ts`

**Test note.** `scripts/inbox-timeout.test.ts` starts the installed Codex program with a 1 ms deadline. It fails when `JOB_APPLIER_CODEX_BIN` points at a program that does not speak its protocol (`ActionError: interrupted`, expected `/timeout/`), and passes against the installed Codex.

### Branches

Files added on each branch and absent from `main`, as the plan expected:

- `feat/pikku-upgrade`: `db/sqlite/0020-pikku-runtime.sql`
- `feat/plate-editor`: `PLATE-LAB.md`, `apps/app/src/plate-lab/` (`Discussion.tsx`, `PlateLab.tsx`, `PlateWorkspace.tsx`, `fields.ts`, `fixture.ts`, `model.ts`), `apps/app/src/routes/plate-lab.tsx`, `apps/app/test/plate-lab.test.ts`, `scripts/plate-parity.ts`
- `design/outreach-review`: `OUTREACH.md`, `apps/app/src/routes/outreach-preview.tsx`

## Kill and restart

**Question:** Does the packaged server recover after being killed during agent work, without repeating it?

**Result:** blocked

**Evidence:** Not run yet.

**What it changes:** Nothing yet.

## Claude background runs

**Question:** Can Claude run in the background on the subscription with only the intended tools?

**Result:** blocked

**Evidence:** Not run yet.

**What it changes:** Nothing yet.

## Notes sources

**Question:** Can Fathom and Google Meet transcripts be read exactly and matched to the right calendar event?

**Result:** blocked

**Evidence:** Not run yet.

**What it changes:** Nothing yet.

## Mac shell

**Question:** Can a signed, notarized app run the service in the background and manage its life cycle?

**Result:** blocked

**Evidence:** Not run yet.

**What it changes:** Nothing yet.
