# Job Applier Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the shared rules every later stage builds on (provider interface, retry ownership, durable storage), and find out by experiment whether the risky parts of the design work.

**Architecture:** A provider contract in `packages/functions/src/providers/` that names no vendor, with a policy function deciding what follows each failure and a fake provider for tests. Existing Codex calls keep working and move behind the contract in stage 1; a test stops new ones appearing outside it. Spikes are throwaway and only their written results are committed.

**Tech Stack:** Pikku 0.12 (core 0.12.175, cli 0.12.233), Bun, TypeScript 7, zod 4, Kysely on SQLite, `node:test` run by `bun test`, oxlint, oxfmt. Tauri 2 and Rust for the shell spike only.

**Spec:** `docs/superpowers/specs/2026-12-26-job-applier-app-design.md`. This plan covers section 6, stage 0. Later stages get their own plans, because the spike results can change them.

## Global Constraints

- **Pikku native, no hand-rolled substitutes (Ben, 2026-12-26).** Read the matching skill in `node_modules/@pikku/skills/skills/` before writing code (`pikku-workflow`, `pikku-content`, `pikku-build`, `pikku-services`, `pikku-kysely`; `pikku-incidents` when debugging) and check calls with `pikku doc`. Reviewers use `pikku-review` and give each changed function its verdict.
  - Pikku's workflow run owns the state, retries and crash recovery of multi-step work. Don't add a status table, lease, retry loop or recovery schedule that repeats them. A domain table may hold what the person sees or a unique key that stops an effect happening twice.
  - Waiting for anything outside is `workflow.waitFor` or `workflow.sleep`, never a step held open, a timer or a check-and-sleep loop. Waiting for the person is `workflow.approval`.
  - Steps can run twice after a crash, so an effect uses a stable key built from the workflow's own data. An outside effect that can't be checked stays at `retries: 0` and ends as uncertain.
  - A schedule only starts a workflow.
  - Files the app stores go through Pikku's `content` service in a declared bucket, with the key saved on the row. Files the person owns in their own folders stay ordinary files, reached through one injected service.
- App name: `Job Applier`. Bundle identifier: `tech.benpollack.job-applier`. Signing team: `XWW34782F3`.
- Work on `feat/apply-app` in this worktree. Never build, migrate or run a server in the main checkout: your live tracker runs there on port 7104.
- Every test and packaged run sets `JOB_APPLIER_ROOT` and `PIKKU_DATA_DIR` to fresh temporary folders. Never the real `local/` or `outputs/`.
- Nothing in this plan sends, connects, fills, or creates or changes a calendar event. Spikes on real accounts only read.
- No real transcript, email, name or meeting title is committed. Results describe shapes and pass or fail.
- Subscriptions only. `ANTHROPIC_API_KEY` is unset for every Claude run. No fallback to another provider or a paid API.
- Export function schemas as named constants (PKU489). Keep Bun's hoisted linker. Never bypass lint or `apps/app/test/controls.test.mjs`.
- In a fresh worktree run `bun install --frozen-lockfile`, `bunx --bun pikku bootstrap` and `bun run build` first; type checks and `pikku validate` need the generated files.
- Checks before finishing a task that changes code: `bunx --bun pikku all`, `bun run lint`, `bun run format:check`, `bunx --bun pikku validate`, `(cd apps/app && bun run tsc)`, `(cd packages/functions && bun run tsc)`, `bun test`.
- Commit messages end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`. Do not push.

## Needed from Ben

| What                                            | Before         | Why                                                                      |
| ----------------------------------------------- | -------------- | ------------------------------------------------------------------------ |
| Yes to downloading Rust                         | Task 9         | It compiles the Mac app shell. Building needs it; using the app does not |
| Fathom connected in Claude and in Codex         | Task 8         | No Fathom connector was visible to either                                |
| A throwaway chat in the Claude desktop app      | Task 7         | Tests whether a visible chat shows an event                              |
| Notarization credentials stored in the Keychain | Task 9, Step 5 | Only you can create them                                                 |

Bun 1.5.0 was installed on 2026-12-26, so Tasks 1 to 6 need nothing. A missing item blocks its own steps, not the rest.

## Decisions this plan fixes

**Opportunity identity.** An opportunity's ID is a lowercase UUID created by the app. The LinkedIn number becomes an optional, unique `jobId` on it. Existing folders keep their numeric names; an opportunity without a LinkedIn number uses its UUID as the folder name. Folders are never renamed. The migration belongs to stage 2, which first needs it.

**Port.** On first launch the service tries 7104, then asks macOS for a free port. The choice is saved in `server.json` in the data folder and reused. If the saved port is busy later, the service stops with a clear message rather than moving, because a pinned browser tab depends on it.

**Pairing.** The per-install token lives in the Keychain. The app shows a one-time code, valid for five minutes and one use. The browser page submits it by POST and receives an `HttpOnly`, `SameSite=Strict` cookie. Neither the token nor the code appears in a URL.

**Retry ownership.**

| Work                                      | The one retry owner                                       | Pikku step setting                                        |
| ----------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------- |
| Codex runs in `jobApplierCodexRuns`       | `recoverRuns`, using the stored `attempts`                | `retries: 0`                                              |
| LinkedIn outreach                         | Nobody. Unknown sends become `uncertain`                  | `retries: 0`                                              |
| Mail scan                                 | The scan's own single retry, then the next scheduled scan | `retries: 0`                                              |
| Child workflows                           | The child's own steps                                     | `retries: 0`                                              |
| Everything else, including new text tasks | The Pikku step                                            | An explicit number, at most 2, so three attempts in total |

The three existing database-only steps with `retries: 3` may stay. The three-attempt limit is for agent work.

**Open branches.** `main` already has newer Pikku versions than `feat/pikku-upgrade`, and commit 19e9b60 says it integrated the Plate, outreach and Pikku work. By file and symbol comparison, one useful thing did not land: recovery of a review whose request was saved but never queued. Task 2 ports it. `feat/plate-editor` still has a Plate test page and `design/outreach-review` an outreach preview page and headshots. Those are prototypes, so they stay on their branches. No branch is merged or deleted here.

## Review Focus

1. **The Mac restarts while a message is being sent.** The person expects no second message and a clear "check this". Pinned in Task 6.
2. **A provider reaches its limit or is signed out halfway through filling a form.** They expect the form left alone, not refilled when the limit resets. Pinned in Task 3.
3. **A disk or migration problem leaves no durable storage.** They expect a refusal to start, not an app that forgets its work. Pinned in Task 5.
4. **A review was requested just as the app stopped.** They expect it to finish, not stay "pending" forever. Pinned in Task 2.
5. **A provider answers with fenced or almost-right JSON.** They expect one quiet repair, and never a half-valid document saved. Pinned in Tasks 3 and 4.

---

### Task 1: Baseline

**Files:**

- Create: `docs/superpowers/results/2026-12-26-foundation.md`

**Interfaces:**

- Produces: a results file with one heading per spike (`Kill and restart`, `Claude background runs`, `Notes sources`, `Mac shell`), each with **Question**, **Result** (`pass`, `fail` or `blocked`), **Evidence**, **What it changes**.

- [ ] **Step 1: Prepare the worktree**

Run: `bun install --frozen-lockfile && bunx --bun pikku bootstrap && bunx --bun pikku all`
Expected: exit 0. `git status --short` lists no tracked file.

- [ ] **Step 2: Record the baseline**

Run every check in Global Constraints with a temporary `JOB_APPLIER_ROOT`. Write pass or fail for each into the results file. A check that already fails is recorded, not fixed here.

- [ ] **Step 3: Confirm the branch decision**

For each of the three branches, run `git diff --diff-filter=A --name-only $(git merge-base main <branch>) <branch>` and list the files absent from `main`.
Expected: only `OUTREACH.md`, `outreach-preview.tsx`, `PLATE-LAB.md`, the `plate-lab` files, `plate-parity.ts` and `0020-pikku-runtime.sql`. Record anything else and ask Ben before continuing.

- [ ] **Step 4: Commit** as `Record foundation baseline`.

---

### Task 2: Recover a review that was saved but never queued

Today `requestDocumentAssessment` writes the review file, then inserts the database row. A stop between the two leaves the review pending forever.

**Files:**

- Modify: `packages/functions/src/job-applier/assessment.schemas.ts` (`AssessmentView`)
- Modify: `packages/functions/src/job-applier/assessment.ts` (`requestAssessment`)
- Modify: `packages/functions/src/job-applier/codex-queue.ts` (`recoverRuns`)
- Modify: `packages/functions/src/functions/editor/assessment.function.ts:58-73`
- Test: `packages/functions/test/job-applier/tracker.test.ts`

**Interfaces:**

- Produces: `AssessmentView.dispatch?: 'background'`; `requestAssessment(input, paths?, dispatch?: 'background')`; `queueAssessment(db: Store, key: { jobId: string; document: NonNullable<Run['document']> }, paths?: JobApplierPaths): Promise<Ticket | undefined>`; `recoverRuns(db: Store, paths?: JobApplierPaths)`.

`git show feat/pikku-upgrade:packages/functions/src/job-applier/codex-queue.ts` has a working version. Port only `queueAssessment` and the pending-review loop. Name the marker `background`, not `codex`. Keep `main`'s `editApplication` guard, `bodyOnly` field and `eu-enterprise` document type, which the branch lacks.

- [ ] **Step 1: Write the failing tests** using that file's `setup()` helper

```ts
void test('a saved review that was never queued is recovered once', async (t) => {
  // after requestAssessment(input, paths, 'background') and no enqueue
  await recoverRuns(db, paths)
  await recoverRuns(db, paths)
  const rows = await db.selectFrom('jobApplierCodexRuns').selectAll().execute()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].requestId, review.revision)
  assert.equal(rows[0].state, 'queued')
})
void test('a pending review without the background marker is left alone', async (t) => {
  // after requestAssessment(input, paths)
  await recoverRuns(db, paths)
  assert.equal((await db.selectFrom('jobApplierCodexRuns').selectAll().execute()).length, 0)
})
void test('a replaced review revision is never revived', async (t) => {
  // two background requests for one document, then recovery
  await recoverRuns(db, paths)
  const rows = await db.selectFrom('jobApplierCodexRuns').selectAll().execute()
  assert.deepEqual(
    rows.map((r) => r.requestId),
    [second.review.revision],
  )
})
```

- [ ] **Step 2: Run them to see them fail**

Run: `bun test packages/functions/test/job-applier/tracker.test.ts`
Expected: the first and third fail with zero rows.

- [ ] **Step 3: Implement.** `queueAssessment` re-reads the review under `lockedApplication` before inserting. The function calls it in place of its direct `enqueue`.
- [ ] **Step 4: Run the file again.** Expected: PASS, with all earlier tests still passing.
- [ ] **Step 5: Run the Global Constraints checks and commit** as `Recover review requests saved before they were queued`.

---

### Task 3: Provider contract and failure policy

**Files:**

- Create: `packages/functions/src/providers/contract.ts`
- Create: `packages/functions/src/providers/policy.ts`
- Test: `packages/functions/test/providers/policy.test.ts`

**Interfaces:**

- Produces, from `contract.ts`:

```ts
export const Capability = z.enum([
  'text', 'connector.gmail.read', 'connector.calendar.read', 'connector.calendar.write',
  'connector.sheets.write', 'notes.list', 'notes.fetch', 'browser.read', 'browser.act', 'lead.wake',
])
export const ErrorCode = z.enum([
  'signed_out', 'quota', 'timeout', 'interrupted', 'invalid_output',
  'needs_user', 'unknown_outcome', 'unavailable', 'cancelled',
])
export type TaskRequest<T> = {
  taskId: string
  capability: z.infer<typeof Capability>
  prompt: string
  schema: z.ZodType<T>
  effort: 'medium' | 'high'
  tools: readonly string[]
  deadlineMs: number
  signal: AbortSignal
}
export type TaskError = {
  code: z.infer<typeof ErrorCode>
  message: string            // safe to show and log; never prompt or answer text
  effects: 'none' | 'possible'
  resumeAt?: number          // epoch ms, when a quota reset time is known
}
export type RunRecord = {
  taskId: string; provider: string; model: string | null
  startedAt: number; durationMs: number; error: TaskError['code'] | null
}
export type TaskResult<T> =
  | { ok: true; value: T; run: RunRecord }
  | { ok: false; error: TaskError; run: RunRecord }
export type ProviderStatus = {
  installed: boolean; launches: boolean; signedIn: boolean
  version: string | null; capabilities: readonly z.infer<typeof Capability>[]
}
export interface Provider {
  readonly id: string
  check(signal: AbortSignal): Promise<ProviderStatus>
  run<T>(request: TaskRequest<T>): Promise<TaskResult<T>>
}
export const changesOutside: (capability: z.infer<typeof Capability>) => boolean
```

- Produces, from `policy.ts`:

```ts
export type NextStep =
  | { do: 'retry'; delayMs: number }
  | { do: 'repair' }
  | { do: 'pause'; until: number | null }
  | { do: 'ask_user' }
  | { do: 'mark_uncertain' }
  | { do: 'stop' }
export function nextStep(
  error: TaskError,
  run: { capability: z.infer<typeof Capability>; attempt: number; repaired: boolean },
): NextStep
```

`changesOutside` is true for `browser.act`, `connector.calendar.write` and `connector.sheets.write` only. `lead.wake` is false because an event carries an ID and is acknowledged. `attempt` starts at 1. A run does one attempt; the owner named in the retry table acts on `nextStep`.

- [ ] **Step 1: Write the failing tests**, one per row

| Capability     | Error, effects                  | attempt, repaired | Expected                          |
| -------------- | ------------------------------- | ----------------- | --------------------------------- |
| `text`         | `timeout`, none                 | 1, false          | `{ do: 'retry', delayMs: 5000 }`  |
| `text`         | `interrupted`, none             | 2, false          | `{ do: 'retry', delayMs: 30000 }` |
| `text`         | `timeout`, none                 | 3, false          | `{ do: 'stop' }`                  |
| `text`         | `invalid_output`, none          | 1, false          | `{ do: 'repair' }`                |
| `text`         | `invalid_output`, none          | 1, true           | `{ do: 'stop' }`                  |
| `text`         | `quota`, none, `resumeAt: 9000` | 1, false          | `{ do: 'pause', until: 9000 }`    |
| `text`         | `signed_out`, none              | 1, false          | `{ do: 'pause', until: null }`    |
| `browser.act`  | `quota`, none                   | 1, false          | `{ do: 'pause', until: null }`    |
| `browser.act`  | `quota`, possible               | 1, false          | `{ do: 'mark_uncertain' }`        |
| `browser.act`  | `signed_out`, possible          | 1, false          | `{ do: 'mark_uncertain' }`        |
| `browser.act`  | `timeout`, none                 | 1, false          | `{ do: 'ask_user' }`              |
| `browser.act`  | `invalid_output`, possible      | 1, false          | `{ do: 'mark_uncertain' }`        |
| `text`         | `needs_user`, none              | 1, false          | `{ do: 'ask_user' }`              |
| `browser.read` | `unavailable`, none             | 1, false          | `{ do: 'ask_user' }`              |
| `browser.act`  | `cancelled`, none               | 1, false          | `{ do: 'stop' }`                  |
| `browser.act`  | `cancelled`, possible           | 1, false          | `{ do: 'mark_uncertain' }`        |

Add a loop over every `ErrorCode` and all three outside-changing capabilities with both `effects` values, asserting the result is never `retry` or `repair`. Assert `unknown_outcome` gives `mark_uncertain` for those three.

- [ ] **Step 2: Run** `bun test packages/functions/test/providers/policy.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement both files.** Check outside-changing work first, so no later branch can return a retry for it.
- [ ] **Step 4: Run it again.** Expected: PASS.
- [ ] **Step 5: Run the checks and commit** as `Define the provider contract and failure policy`.

---

### Task 4: Fake provider, contract tests and the vendor boundary

**Files:**

- Create: `packages/functions/src/providers/parse-answer.ts`
- Create: `packages/functions/test/providers/fake-provider.ts`
- Create: `packages/functions/test/providers/contract-cases.ts`
- Create: `packages/functions/test/providers/fake-provider.test.ts`
- Create: `scripts/provider-boundary.test.ts`
- Create: `provider-boundary-baseline.json`

**Interfaces:**

- Consumes: Task 3's types.
- Produces: `parseAnswer<T>(text: string, schema: z.ZodType<T>): { ok: true; value: T } | { ok: false; message: string }`; `fakeProvider(script: readonly FakeReply[]): Provider & { calls: TaskRequest<unknown>[] }` where `FakeReply = { answer: string } | { error: TaskError } | { hang: true }`; `contractCases(name: string, make: (reply: FakeReply) => Promise<Provider>): void`, which stage 1 runs unchanged against each real adapter.

- [ ] **Step 1: Write the contract cases**, using schema `z.object({ ok: z.boolean() })`

| Case          | Reply                               | Must hold                                              |
| ------------- | ----------------------------------- | ------------------------------------------------------ |
| valid answer  | `{"ok":true}`                       | `ok: true`, value `{ ok: true }`, `run.taskId` matches |
| fenced answer | the same inside a `json` code fence | `ok: true`                                             |
| wrong shape   | `{"ok":"yes"}`                      | `invalid_output`, and `message` does not contain `yes` |
| not JSON      | `Sure! Here it is`                  | `invalid_output`                                       |
| deadline      | hang, `deadlineMs: 50`              | `timeout` within 2 seconds                             |
| cancel        | hang, abort after 20 ms             | `cancelled` within 2 seconds                           |
| signed out    | that error                          | returned unchanged, `run.error` is `signed_out`        |
| no exception  | every case above                    | `run()` resolves and never rejects                     |

- [ ] **Step 2: Write the boundary test.** It scans tracked `.ts`, `.tsx`, `.mjs` and `.json` files under `packages/functions/src`, `apps/app/src`, `apps/app/messages` and `scripts`, skipping `*.gen.ts`, tests, `scripts/provider-boundary.test.ts` and `packages/functions/src/providers/adapters/`. It counts lines matching `/codex|claude|cua_repl/i` per file and compares them with the baseline.

```ts
assert.deepEqual(grown, [], 'Name a provider only inside providers/adapters')
assert.deepEqual(stale, [], 'Lower these counts in provider-boundary-baseline.json')
```

`grown` holds files above their baseline or missing from it; `stale` holds files below it. A comment in the test says the baseline may only shrink and reaches `{}` at the end of stage 2.

- [ ] **Step 3: Run** `bun test packages/functions/test/providers scripts/provider-boundary.test.ts`. Expected: FAIL, modules and baseline missing.
- [ ] **Step 4: Implement the parser and fake, and write the baseline from the real counts.**
- [ ] **Step 5: Run again.** Expected: PASS. Then add a line containing `codex` to `contract.ts`, confirm the boundary test fails naming that file, and remove the line.
- [ ] **Step 6: Run the checks and commit** as `Add provider contract tests and stop new vendor names spreading`.

---

### Task 5: One retry owner, and no in-memory fallback

Pikku retries a step five times when no number is given. `runOutreachBatch`, which sends messages, gives none. The packaged server also falls back to memory with only a warning when durable workflow storage fails.

**Files:**

- Modify: `packages/functions/src/wirings/{codex,outreach,inbox,company,job-applier}.workflow.ts`
- Create: `packages/functions/src/lib/durable-storage.ts`
- Modify: `packages/functions/src/lifecycle.ts` (add `beforeStart`)
- Test: `packages/functions/test/job-applier/retries.test.ts`, `packages/functions/test/lib/durable-storage.test.ts`

**Interfaces:**

- Produces: `assertDurableStorage(services: { workflowService?: unknown; kysely: Kysely<DB> }, packaged: boolean): Promise<void>`.

- [ ] **Step 1: Write the retry test.** Parse each `wirings/*.workflow.ts` with `oxc-parser`, and collect every `workflow.do(name, step, data, options)` call.

```ts
assert.deepEqual(withoutRetries, []) // every call passes a literal `retries`
for (const step of [
  'runCodexTurn',
  'runOutreachBatch',
  'scanApplicationMail',
  'researchCompany',
  'reconcileApplications',
])
  assert.deepEqual(
    retriesOf(step).filter((n) => n !== 0),
    [],
    step,
  )
assert.equal(retriesOf('runOutreachBatch').length, 2)
```

- [ ] **Step 2: Write the storage tests**

```ts
await assert.rejects(
  assertDurableStorage({ workflowService: new InMemoryWorkflowService(), kysely }, true),
  /cannot save its work/,
)
await assert.rejects(
  assertDurableStorage({ workflowService: undefined, kysely }, true),
  /cannot save its work/,
)
await assert.rejects(
  assertDurableStorage({ workflowService: durable, kysely: withoutLeaseTable }, true),
  /cannot save its work/,
)
await assert.doesNotReject(assertDurableStorage({ workflowService: durable, kysely }, true))
await assert.doesNotReject(
  assertDurableStorage({ workflowService: new InMemoryWorkflowService(), kysely }, false),
)
```

- [ ] **Step 3: Run both files.** Expected: FAIL. The retry test lists the two outreach steps, the mail scan and the child workflow calls.
- [ ] **Step 4: Set the numbers from the retry table.** Remove `retryDelay` where retries become 0.
- [ ] **Step 5: Implement the guard.** Import `InMemoryWorkflowService` from `@pikku/core/services/in-memory-workflow`, and read one row from `pikku_lease` to prove that table exists. The error text is: `Job Applier cannot save its work, so it did not start. Your data has not been changed.` `beforeStart` treats the process as packaged when `PIKKU_DATA_DIR` or `PIKKU_DATABASE_FILE` is set; `pikku dev` is not.
- [ ] **Step 6: Run both files, then the checks.** Expected: PASS.
- [ ] **Step 7: Commit** as `Give each task one retry owner and refuse in-memory workflows`.

---

### Task 6: Prove recovery by killing the packaged server

**Files:**

- Create: `scripts/test-packaged-recovery.mjs`
- Modify: `.github/workflows/ci.yml` (run it after the existing packaged test)
- Modify: `docs/superpowers/results/2026-12-26-foundation.md`

**Interfaces:**

- Consumes: `.deploy/standalone/root-dist/root` from `bun run package:standalone`; `JOB_APPLIER_CODEX_BIN`, which already lets a test replace the agent program.

The script writes a fake agent program, modelled on the one in `test/job-applier/thread-cleanup.test.ts`, that appends one line to `calls.log` per started turn and then waits until a `release` file appears. It starts the server on a free loopback port with fresh folders, seeds synthetic data as `scripts/test-packaged-pdf.mjs` does, and stops it with `SIGKILL`. To avoid waiting six minutes, it moves the row's `updatedAt`, or the outreach run's `until`, into the past while the server is stopped.

- [ ] **Step 1: Write the scenarios**

| Kill during                                       | After restart, assert                                                                         |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| A document review turn                            | The same `requestId` reaches `done`, `attempts` is 2, `calls.log` has 2 lines                 |
| The same review, killed twice                     | State is `blocked` with reason `interrupted`, and there is no third call                      |
| A form fill turn                                  | State is `blocked`, `calls.log` has 1 line                                                    |
| An outreach send, after `claim` and before `sent` | The lead is `uncertain`, `calls.log` has 1 line, and still 1 after two more scheduler minutes |
| Any of these                                      | No row stays `running`, and no fake agent process survives                                    |

Add one start with an unreadable database file, asserting a non-zero exit and that the port never opens.

- [ ] **Step 2: Build and run**

Run: `bun run package:standalone && bun scripts/test-packaged-recovery.mjs`
Expected: every scenario prints `ok`. A failure is a finding: use superpowers:systematic-debugging, fix it in the file that owns the state, and add a unit test there. If Pikku's own recovery repeats a sending step, stop and tell Ben, because B7 then needs a new decision.

- [ ] **Step 3: Record the result, add the CI step and commit** as `Prove workflows survive a killed server without repeating sends`.

---

### Task 7: Spike: Claude in the background

Throwaway scripts live in the session scratch folder. Only the results are committed.

**Files:**

- Modify: `docs/superpowers/results/2026-12-26-foundation.md`

Starting command, run from an empty folder with `ANTHROPIC_API_KEY` unset:

```bash
claude -p "$PROMPT" --output-format stream-json --verbose --json-schema "$SCHEMA" --setting-sources "" --strict-mcp-config --tools "" --permission-mode dontAsk --no-session-persistence
```

Evidence comes from the stream's own start event, which lists the loaded tools and servers, never from asking the model.

- [ ] **Step 1: Text.** Pass: the final event holds a schema-valid `structured_output` in 5 of 5 runs, and `claude auth status` shows a subscription login.
- [ ] **Step 2: Isolation.** Put a harmless marker hook and marker instruction in a temporary project folder and run there. Pass: neither marker appears, and the start event lists no user plugin or MCP server. Record the smallest flag set that passes, and what happens to `~/.claude/CLAUDE.md`.
- [ ] **Step 3: Failures.** Record exit code and events for a cancelled run, an expired deadline, a bad schema, and a signed-out run using a temporary `CLAUDE_CONFIG_DIR`. Do not sign out the real account or use up its quota. Map each to an `ErrorCode`.
- [ ] **Step 4: Connectors.** The documentation does not say whether `--strict-mcp-config` also removes claude.ai connectors, so test with and without it. Allow only the Gmail profile and search tools and the calendar list tool, by exact name. Ask for one message ID and one event ID. Pass: the raw `tool_result` holds them, and a request to use a write tool is refused by the permission rules.
- [ ] **Step 5: Browser.** Serve a local page with one text field and a button. With `--chrome` and Brave open, ask Claude to read the heading, then type a word. Pass: both work in 5 of 5 runs without a prompt nobody can answer. Then repeat with the extension disconnected and record the signal setup can use for the C9 warning. Never use an employer or LinkedIn page.
- [ ] **Step 6: Visible chat.** Using the ID of the throwaway chat Ben made, run `claude -p --resume <id>` with `Test event 1. Reply OK.` Ask Ben whether it appeared in the open chat, and again after reopening it.
- [ ] **Step 7: Write each result and commit** as `Record Claude background run findings`.

If Step 5 fails, browser features stay locked for Claude users (C9). If Step 6 fails, Claude users get events in the app only (C7). Neither blocks stage 1.

---

### Task 8: Spike: transcripts from Fathom and Google Meet

**Files:**

- Modify: `docs/superpowers/results/2026-12-26-foundation.md`

Use one meeting Ben picks for each source. Read only. Delete fetched text from the scratch folder afterwards.

- [ ] **Step 1: Fathom through Claude.** Allow only `list_meetings` and `get_meeting_transcript`. Pass: the raw `tool_result` holds segments with speaker, time and text.
- [ ] **Step 2: Fathom through Codex.** Call the same tools directly through the app server, as `readMailbox` in `mail-agent.ts` does for Gmail. Pass: the same transcript, with no model turn.
- [ ] **Step 3: Google Meet through both.** Search Drive for `Notes by Gemini` documents and fetch one. Pass: the transcript part has speakers and times, includes `Transcription ended`, and links its calendar event.
- [ ] **Step 4: Exact text.** Compare the SHA-256 of the text taken from the raw tool result across two fetches. Pass: identical. Text repeated by the model does not count.
- [ ] **Step 5: Right event.** Using only the fields each source returned, apply rule D17 to that week's calendar. Pass: exactly one event, and the right one. Record whether Fathom returns the scheduled time or the meeting link.
- [ ] **Step 6: Record which fields each source fills in the D11 common shape, and commit** as `Record notes source findings`.

If a connector works in chat but not in the background, that source moves to its direct API, and Ben decides before stage 2.

---

### Task 9: Spike: signed app with a background service

**Files:**

- Modify: `docs/superpowers/results/2026-12-26-foundation.md`

Work on a throwaway branch `spike/mac-shell` in its own worktree. Nothing from it is merged.

- [ ] **Step 1: Build Pikku's shell as generated.** Install Rust, run `pikku app native init app --bundle-server` with the identifier from Global Constraints, build it, and open it. Pass: the UI loads.
- [ ] **Step 2: Move the server out of the window.** Ship it as a LaunchAgent inside the app bundle, registered with Apple's `SMAppService`. Do not set `PIKKU_PARENT_PID`, which ties the server to the window. Use a fixed test port and a temporary data folder. The window connects to that port.
- [ ] **Step 3: Check its life cycle.** Pass: a 60-second fake task finishes after Quit; the service returns after `kill -9` and after logging out and in; it is listed in Login Items; switching it off there is detected; unregistering leaves no process and no login item.
- [ ] **Step 4: Sign everything** with the Developer ID certificate, hardened runtime and a secure timestamp, including the server, the PDF renderer and its native canvas library. Record the fewest entitlements that let the Bun server start. Pass: `codesign --verify --deep --strict` succeeds and Steps 1 to 3 still pass.
- [ ] **Step 5: Notarize.** Ben runs `xcrun notarytool store-credentials` himself. An agent only uses the saved profile name. Pass: accepted, stapled, and `spctl -a -vv` reports a notarized Developer ID.
- [ ] **Step 6: Install from the DMG on this Mac as a stranger would.** Put the DMG through a real browser download so macOS marks it as quarantined, then install and open it from Finder. Use the test port and temporary data folder, so the live tracker on 7104 is untouched. Pass: no security override, Step 3 holds, and a Keychain read and a PDF export work with `PATH` limited to the system folders. List every macOS permission prompt for A11. Record what this Mac cannot prove, because it already has developer tools and granted permissions; the first tester's Mac covers that.
- [ ] **Step 7: Remove the test service and app. Record the results and commit them on `feat/apply-app`** as `Record Mac shell findings`.

---

### Task 10: Close the foundation

**Files:**

- Modify: `docs/superpowers/specs/2026-12-26-job-applier-app-design.md`
- Modify: `docs/superpowers/results/2026-12-26-foundation.md`

- [ ] **Step 1: Replace each `[verify]` tag this stage tested** with `[confirmed <test date, YYYY-MM-DD>]` or the changed requirement, linking the result. A blocked spike keeps its tag.
- [ ] **Step 2: Copy the four decisions above into sections A8, B6, B7 and D2** so the design is the only source for them.
- [ ] **Step 3: List any result that needs Ben's decision** at the top of the results file, each with a recommendation.
- [ ] **Step 4: Run every check once more, commit** as `Update the design with foundation results`, and ask Ben to review before the stage 1 plans are written.
