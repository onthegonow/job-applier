# Job Applier Providers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Route every agent call through one interface, so the app runs on ChatGPT or on Claude with the person's own subscription.

**Architecture:** Adapters in `src/providers/adapters/` implement the contract from the foundation plan. A registry picks the chosen provider; features ask for a capability and never name a vendor. Work moves over in order of risk: text first, connectors next, browser work last.

**Tech Stack:** Pikku 0.12, Bun, zod 4, Codex app-server, Claude Code

**Spec:** `docs/superpowers/specs/2026-12-26-job-applier-app-design.md`. Ben set this order and the interview screen on 2026-12-26; where they differ from section 6 of the spec, this plan wins.

## Global Constraints

- **Pikku native, no hand-rolled substitutes (Ben, 2026-12-26).** Read the matching skill in `node_modules/@pikku/skills/skills/` before writing code (`pikku-workflow`, `pikku-content`, `pikku-build`, `pikku-services`, `pikku-kysely`; `pikku-incidents` when debugging) and check calls with `pikku doc`. Reviewers use `pikku-review` and give each changed function its verdict.
  - Pikku's workflow run owns the state, retries and crash recovery of multi-step work. Don't add a status table, lease, retry loop or recovery schedule that repeats them. A domain table may hold what the person sees or a unique key that stops an effect happening twice.
  - Waiting for anything outside is `workflow.waitFor` or `workflow.sleep`, never a step held open, a timer or a check-and-sleep loop. Waiting for the person is `workflow.approval`.
  - Steps can run twice after a crash, so an effect uses a stable key built from the workflow's own data. An outside effect that can't be checked stays at `retries: 0` and ends as uncertain.
  - A schedule only starts a workflow.
  - Files the app stores go through Pikku's `content` service in a declared bucket, with the key saved on the row. Files the person owns in their own folders stay ordinary files, reached through one injected service.
- App name `Job Applier`, bundle identifier `tech.benpollack.job-applier`, signing team `XWW34782F3`.
- Work only in this stream's own worktree. Never build, install, migrate or run a server in the `opportunity-scout` checkout, and never use port 7104: the owner's live tracker runs there.
- Every test and server run sets `JOB_APPLIER_ROOT` and `PIKKU_DATA_DIR` to fresh temporary folders.
- Nothing sends, submits, connects or fills anything, or creates or changes a calendar event. Checks on real accounts only read, and print shapes and counts, never content.
- No real transcript, email, name, address or meeting title is committed. Fixtures are synthetic. Never open the sibling folder `internal - do not reference`.
- Subscriptions only. Unset `ANTHROPIC_API_KEY` for every Claude run. Never fall back to another provider or a paid API.
- **Pikku first:** scheduled or multi-step work is a `pikkuWorkflowFunc` whose steps are named `workflow.do` calls with a literal `retries`; reads and writes are Pikku functions with named schema constants (PKU489). No private queue, timer loop or background promise. A failed step throws, so Pikku's run history shows it as failed. Step inputs and outputs hold IDs, counts and short summaries, never email bodies, transcripts or prompts, because Pikku stores them.
- UI uses `@project/blocks/ui/*`, `m.*()` strings, theme tokens and TanStack. Never bypass lint or `apps/app/test/controls.test.mjs`.
- In a fresh worktree run `bun install --frozen-lockfile`, `bunx --bun pikku bootstrap` and `bun run build` first; type checks and `pikku validate` need the generated files.
- Checks before finishing a task that changes code: `bunx --bun pikku all`, `bun run lint`, `bun run format:check`, `bunx --bun pikku validate`, `bunx --bun pikku i18n list`, `(cd apps/app && bun run tsc && bun run lint)`, `(cd packages/functions && bun run tsc)`, and `bun test` on the test files that cover the changed files only. Never test untouched code or the résumé editor. The wider suite runs once, when branches are combined. "All checks" in a task means this list.
- Any visible test window opens on the non-primary monitor without taking focus, or the check is skipped and reported.
- Commits end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`. Do not push.
- Do not touch files another stream owns (listed under Ownership). Report the need instead.

## Ownership while the streams run in parallel

| Stream    | Worktree, branch                                | Owns                                                                                                                                              |
| --------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Features  | `job-applier-apply`, `feat/apply-app`           | `db/sqlite/*` (the only stream that adds migrations), `inbox*`, `mail-*`, `tracker*`, new `interviews/` and `mail/` code, their pages             |
| Providers | `job-applier-providers`, `feat/apply-providers` | `src/providers/**`, `codex-*`, `document-model.ts`, `assessment.ts`, `outreach*`, `generation*`, `download.ts`, `scripts/lead.ts`                 |
| Mac app   | `job-applier-tauri`, `feat/apply-tauri`         | `apps/app/src-tauri/**`, `pikku.config.json`, `scripts/package-*`, `src/lifecycle.ts`, `src/services.ts`, `src/lib/cors-origins.ts`, `.github/**` |

`apps/app/messages/en.json` is shared: append keys with the stream's own prefix (`mail__`, `interview__`, `provider__`, `mac__`). Merge order: Providers, then Mac app, into `feat/apply-app`.

Task 1 lands on `feat/apply-app` before the streams split, because Features needs it.

## Review Focus

1. **`ANTHROPIC_API_KEY` is set in the person's shell.** Claude must still use the subscription, or stop and say so. Pinned in Task 3.
2. **The person's own Claude hooks and MCP servers.** A background run loads none of them. Pinned in Task 3.
3. **Only Claude is installed.** No Codex process starts, and the reverse. Pinned in Task 4.
4. **The provider is changed while work is running.** Running work finishes where it began. Pinned in Task 4.
5. **A send is interrupted.** It becomes uncertain and is not sent again. Pinned in Task 6.

---

### Task 1: Text adapter for Codex, and the registry

**Files:**

- Create: `packages/functions/src/providers/adapters/codex-text.ts`, `packages/functions/src/providers/registry.ts`
- Test: `packages/functions/test/providers/{codex-text,registry}.test.ts`

**Interfaces, produced:** `codexProvider(deps?: { turn?: typeof codexTurn }): Provider` with ID `codex`; `providerFor(capability): Promise<Provider>`; `runTask<T>(request: Omit<TaskRequest<T>, 'taskId'> & { taskId?: string }): Promise<T>`, which throws `ProviderError` carrying a `TaskError`.

- Wrap `codexTurn` for `text` only; other capabilities return `unavailable`. Map its existing `ActionError` reasons to `ErrorCode`, keeping `effects: 'none'`. An unknown failure is `interrupted`.
- `runTask` performs one attempt plus at most one repair of invalid output. It never retries; the workflow step does.
- `test` code can replace the provider: `setProviderForTests(provider | null)`.

- [ ] **Step 1: Run `contractCases('codex', …)`** through an injected turn, and write registry tests: one repair then stop; a repair prompt that holds the validation message and not the earlier answer in any log; `ProviderError` survives a workflow step with its code. Expected: FAIL.
- [ ] **Step 2: Implement. Step 3: Run tests and checks.** Expected: PASS. Move any vendor-name counts down.
- [ ] **Step 4: Commit** as `Add the Codex text adapter and provider registry`.

---

### Task 2: Move writing, reviewing and assessing behind the interface

**Files:** Modify `document-model.ts`, the review branch of `codex-actions.ts`, `assessment.ts`, their tests and `provider-boundary-baseline.json`

- `writeDocument`, `reviewAndAmend` and the coverage review call `runTask`. Prompts keep their exact wording. The reviewer still gets a fresh context.
- A failure throws, so the workflow step fails visibly. A user-facing "blocked" state is derived from the error code.
- Also port the recovery of a review whose request was saved but never queued: `queueAssessment` from `feat/pikku-upgrade`, as described in Task 2 of `docs/superpowers/plans/2026-12-26-foundation.md`.

- [ ] **Step 1: Write failing tests** that run these functions on the fake provider, including signed out, quota with a reset time, and an unqueued review recovered once. **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement. Step 4: Run tests and checks.** Expected: PASS.
- [ ] **Step 5: Commit** as `Run writing and review through the provider interface`.

---

### Task 3: Claude text adapter

**Files:** Create `packages/functions/src/providers/adapters/claude-text.ts`; Test `packages/functions/test/providers/claude-text.test.ts`, `scripts/claude-live-check.ts`

- Start `claude -p` by absolute path with `--output-format stream-json --verbose --json-schema … --setting-sources "" --strict-mcp-config --tools "" --permission-mode dontAsk --no-session-persistence`, the prompt on standard input, an empty temporary folder as its working directory, and an environment without `ANTHROPIC_API_KEY`. Read the current `claude --help` first; if a flag differs, use the real one and record it.
- `check()` finds the program in `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin` and the login shell's PATH, runs `--version`, and reports the sign-in type. If the sign-in is not a subscription, `run` returns `signed_out` and says which sign-in it found.
- Map rate limits to `quota` with `resumeAt` when given. Cancel and deadline stop the whole process group.

- [ ] **Step 1: Write failing tests** with a stand-in executable that replays recorded synthetic output: every contract case; the API key absent from the child's environment; no prompt text in the arguments; the process gone after cancel. **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement. Step 4: Run tests and checks.** Expected: PASS.
- [ ] **Step 5: Run the live check once** with a harmless prompt and schema. Record the tool list and MCP servers named in the first stream message; both must be empty. If the person's hooks still run, the task is not done.
- [ ] **Step 6: Commit** as `Add the Claude text adapter`.

---

### Task 4: Choose the provider

**Files:** Create `packages/functions/src/providers/{settings,detect}.ts`, `functions/providers/provider.function.ts`, `wirings/provider.http.ts`, `apps/app/src/components/ProviderSetup.tsx`; Modify `registry.ts`, `en.json`, the place `AppShell.tsx` opens settings from; Test `packages/functions/test/providers/{settings,detect}.test.ts`

- One provider usable: choose it. Both: ask "Which should Job Applier use, ChatGPT or Claude?". None: explain what to install, and let the person browse their data.
- Usable means installed, launches, signed in, and answers a tiny test task. Each failed part has its own message and fix.
- The choice is stored in the app's settings file, not a new table. Each run records the provider it started on, and finishes there.
- Then ask "Should this thread be your main job application manager?" through the existing lead commands. When an agent runs setup, `job-applier setup --json` returns the next question and accepts its answer, so the agent can ask its user.

- [ ] **Step 1: Write failing tests** for none, one, both, installed but signed out, a provider removed later, and a change during a run; assert which programs were started. **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement. Step 4: Run tests, checks and a screen check** on a free port. **Step 5: Commit** as `Let people choose ChatGPT or Claude at setup`.

---

### Task 5: Gmail and meeting notes through either provider

**Files:** Create `packages/functions/src/providers/notes-source.ts`, `adapters/{codex-connectors,claude-connectors}.ts`; Test `packages/functions/test/providers/connectors.test.ts`

- Runs after Features Task 6 is merged in, and implements `MailSource` from Features Task 3 for both providers.
- `NotesSource`: `check()`, `list(since)`, `fetch(externalId): Promise<Transcript>`, using Features Task 6's `Transcript`. Fathom first, Google Meet second, each with its own switch. A Meet document is complete only with its "Transcription ended" line, and only its transcript part is used.
- Text must be exactly what the connector returned. For Claude, take it from the tool-result message in the stream, never from the model's reply. If that is not possible, report the capability as unavailable.
- Codex connector access moves out of `mail-agent.ts` into its adapter.

- [ ] **Step 1: Write failing tests** on synthetic connector responses: exact text kept; a truncated Meet document refused; a missing field left empty; the same meeting from both sources gives the same common shape. **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement. Step 4: Run tests and checks.**
- [ ] **Step 5: Read-only live check** of one meeting per connected source, reporting counts and field names only. Fathom waits until Ben connects it.
- [ ] **Step 6: Commit** as `Read mail and meeting notes through either provider`.

---

### Task 6: Browser work behind the interface

**Files:** Create `adapters/codex-browser.ts`; Modify `codex-actions.ts`, `codex-queue.ts`, `outreach.ts`, `outreach-search.ts`, `download.ts`, `storage.ts`, UI strings naming a vendor; Test: existing suites plus `packages/functions/test/providers/browser-boundary.test.ts`

- Download, capture, fill, contact and outreach ask for `browser.read` or `browser.act`. Codex implements them with today's behaviour. Claude reports them unavailable, and the UI says "Browser tasks need ChatGPT for now".
- `browser.act` never retries. One browser task runs at a time, through the run-owned browser claim that outreach creates (free, already this run's, or held by a run that has ended). Never a time-based lease.
- UI strings say "your assistant" or the chosen provider's name. The table name `job_applier_codex_runs` stays, because renaming needs a migration and changes nothing for the person.
- Finish with vendor names only in `providers/adapters/`, the settings screen and the listed exceptions in the baseline file, each with a reason.

- [ ] **Step 1: Write failing tests:** an interrupted send becomes uncertain with one attempt; choosing Claude starts no Codex process; two browser tasks run one after the other. **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement. Step 4: Run tests and checks**, with every browser call faked. **Step 5: Commit** as `Put browser tasks behind the provider interface`.

---

### Task 7: Let the main agent run Job Applier

**Files:** Create `packages/functions/src/wirings/operator.mcp.ts` (or extend the existing `job-applier` CLI wiring, see Step 1), `packages/functions/src/functions/operator/operator.function.ts`, `job-applier/OPERATOR.md`; Test `packages/functions/test/operator/operator.test.ts`

Ben expects the main Claude or Codex agent to operate the app most of the time **[Ben, 2026-12-26]**. The agent decides and starts work; Pikku runs it durably. So nothing is lost when the chat closes, and the screens and the agent always show the same state. This replaces the narrower role in spec C5.

- **Everything a person can do on a screen, the agent can do through a tool,** using the same Pikku function: list and update applications, start writing and reviews, check email and file it, add and map a transcript, read the interview table, see what is waiting, pause work, read a run and its error.
- Three tools an agent needs first: `overview` (what changed, what is waiting for a person, what is running, what failed), `next_steps`, and `run_details(runId)` from Pikku's own run history.
- **Still approved by the person, every time:** sending a message, submitting an application, and creating or changing a calendar event. The agent can prepare these and ask. The approval is given in the app, so text the agent read in an email or a posting cannot grant it.
- Works for both providers and needs no source checkout. `OPERATOR.md` tells a new main agent what it runs, how to start, and what needs approval.
- Runs last, after Features and the Mac app are merged, so it covers the finished functions.

- [ ] **Step 1: Compare Pikku's MCP wiring with the existing CLI** for a Claude desktop thread and a Codex desktop thread. Prefer one definition that serves both. Record the choice and why.
- [ ] **Step 2: Write failing tests:** a parity test listing every function the UI calls, each with an agent tool or a written reason; each approval-only action refused without an approval from the app; an instruction inside an email that asks for a send is refused; a run started by the agent appears in the app, and the reverse. **Step 3: Run.** Expected: FAIL.
- [ ] **Step 4: Implement. Step 5: Run tests and checks**, then drive one whole synthetic job from saved posting to interview table using only the agent tools.
- [ ] **Step 6: Commit** as `Let the main agent operate Job Applier`.
