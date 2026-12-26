# Building beside work in flux

Both cloud builders read this first. Written 26 December 2026.

## Where to start and what to return

- Base: `origin/feat/apply-app`. Not `main`, which has none of the app work.
- Your plan is in this folder of the `cloud/plans` branch. Read it with `git show`; do not merge `cloud/plans`.
- Commit in small pieces on your own branch and push only that branch. No pull request, no merge, no push to any other branch, no tags, no releases, no workflow runs.
- Write `docs/cloud/<updates|learning>-report.md` on your branch: what was built, what was left out and why, every command run with its result, what could not be tested, the review and its fixes, and exact merge notes.

## Files other branches are changing now

Five local branches you cannot see (preview mode, Sheets sync, crash recovery, request queue, LinkedIn outreach) merge into `feat/apply-app` before yours. They change these files. Prefer not to touch them. If you must, add the fewest lines, never move or reformat, and list each hunk in the merge notes.

- App: `apps/app/messages/en.json` (append your keys as one block), `apps/app/src/components/{ActivityTray,AppShell,PreviewBanner}.tsx`, `components/layout/nav.tsx`, `components/editor/{BrowserRequest,Generation,Requirements,ReviewAndSubmit}.tsx`, `routes/__root.tsx`, `pages/{Forms,Outreach,Workflows}.tsx`
- Server, all under `packages/functions/src`: `config.ts`, `services.ts`, `lifecycle.ts`, `application-types.d.ts`; `functions/editor/{assessment,outline,outreach,letter,tracker}.function.ts`; `functions/{companies/company,inbox/inbox,scout/planning,workflow/codex,workflow/document}.function.ts`; `job-applier/{activity,assessment,codex-actions,codex-queue,codex.schemas,company-research,company.schemas,download,google-sheets,inbox,letters,local-sheet-store,outreach,outreach.schemas,pdf,requirements,storage,tracker}.ts`; `wirings/{codex,company,outreach,sheet-sync,letter-pdf,preview}.*`
- Tests: `packages/functions/test/job-applier/{applications,discovery-workflow,inbox,local-sheet-store,outreach,retries,tracker}.test.ts`, `test/lib/start-once.test.ts`
- Root: `package.json`, `.oxlintrc.json`, `pikku-native-baseline.json`, `provider-boundary-baseline.json`

New routes, functions, tables, tests and pages belong in new files. When a file above must call yours, put all logic behind one function in your own file so the change there is one import and one line.

Migration numbers 0027, 0028 and 0031 are taken. Learning uses 0032, updates uses 0033 if it needs one. Never edit an existing migration.

What the preview branch adds: with `JOB_APPLIER_PREVIEW=1` the app is a test copy. Nothing may leave the Mac, no assistant starts, and no scheduler or queue runs. A test there scans source for new code that starts processes or uses the network. List every such file of yours in the merge notes.

## Rules

- `AGENTS.md` is binding, above all "Backend rules: Pikku native, always". Read the named skills in `node_modules/@pikku/skills/skills/` before writing code. The owner is angry that parts of this app were hand-rolled.
- Workflows start through `nextRun` in `packages/functions/src/lib/start-once.ts`; read its callers and tests. Steps can run twice. A crash with `retries: 0` fails the step and never repeats it, and a workflow's `catch` does not see a crash.
- Prompts, answers, résumé text and postings never go into workflow inputs or step outputs. Pass IDs, counts and codes. `wirings/text-task.workflow.ts` is the shape for a step that asks an assistant.
- No vendor names outside `packages/functions/src/providers/adapters/`. Claude and ChatGPT use the same prompt and logic.
- Updates only go forward. Existing rows, files and unfinished runs must survive.
- Synthetic data only. No real name, employer, résumé, email or transcript in code, tests or the report. Never ask for, create or commit a secret, key or certificate.
- UI: shared shadcn components, `m.*()` strings, theme tokens. See `AGENTS.md`.
- The app is macOS only and you are on Linux. Run what works there: `bun install --frozen-lockfile`, `bunx --bun pikku bootstrap`, `bun run build`, `bunx --bun pikku db codegen`, `bunx --bun pikku all`, `bunx tsc --noEmit`, `bun run lint`, `bun run format:check`, and tests for files you changed. Set `JOB_APPLIER_ROOT` and `PIKKU_DATA_DIR` to fresh temporary folders for tests. Do not run the whole suite or the résumé editor's existing tests. Never report something untested as working.
- Commits end with a `Co-Authored-By:` trailer naming your own model and `<noreply@anthropic.com>`.

## Adversarial review before you finish

The owner asked for this. When the code is complete, start one fresh reviewer agent with the plan, this file and your full diff, but not your reasoning. Tell it to try to break the work: data loss, a repeated or lost effect, a crash between any two steps, a private value leaving its place, a hand-rolled substitute for something Pikku provides, a claim the tests do not support, and scope nobody asked for. Check each finding against the code. Fix the real ones with a test, and record the rest with the reason. One review and one round of fixes; do not loop.
