# Job Applier: Mac app, provider choice, and interview tracking

Approved 2026-12-26, after an adversarial review and a rewrite around your answers. Nothing here is built yet. Section 8 records your answers, how I read them, and what is still open.
Tags: **[you]** you asked for it. **[proposed]** I added it, and you can strike it. **[verify]** needs a spike before anyone relies on it.

## 1. Intent

**The app is called Job Applier [you].** The current version keeps that name too, so where it matters this document says "today" or "your current install" for the existing one. The new app's bundle identifier is `tech.benpollack.job-applier`, from your domain benpollack.tech.

**Who it is for [you]:** you and a few testers first, then the public soon after. Nothing in the tester version may need a rewrite to go public.

**Job Applier is the orchestrator [you].** The app schedules and runs all the work. The main thread is a visible, pinned chat for changing Job Applier and talking to it. It does not run the pipeline.

Turn Job Applier from a checkout on one Mac, driven by Codex, into an app anyone can install on macOS. It runs on whichever agent subscription the person already has, and it keeps the full history of each opportunity: posting, application, emails, interviews and preparation.

**Success looks like:** a person with a Mac and either ChatGPT or Claude installs the app, is guided through anything missing (Claude users also need Claude Code), answers the setup questions, and can take one job from saved posting to prepared application. When an interview happens, its transcript appears on the right opportunity.

**Non-goals [proposed]:** submitting applications automatically, a hosted service, Windows or Linux, an iPhone app, running both providers side by side on one task.

**Failure even if it works [proposed]:** a message sent twice after a retry; an interview filed under the wrong company without anyone noticing; work that keeps running after Quit without the person knowing; private career data in a release or a log.

## 2. What exists today

### Job Applier (`opportunity-scout`, main at dfed8ed)

- Pikku 0.12 on Bun, a TanStack and shadcn web app, SQLite, and private files under `local/`.
- `bun run package:standalone` already compiles one executable that serves the UI and API. It is not an `.app`: the user sets environment variables and runs it from a terminal. `feat/standalone-app` has no commits that main lacks.
- `feat/pikku-upgrade`, `feat/plate-editor` and `design/outreach-review` each have commits that are not on main by hash. Some of that work may have landed through the integration commit 19e9b60, so this needs checking before anyone branches.
- Jobs are keyed by numeric LinkedIn job ID. There is no record for an opportunity, an interview round or a meeting.
- Email attribution exists: mail is classified, matched to a job by reference, thread, or company and role, and ambiguous matches go to review.

### How Learner does it

Learner's latest version (`learner-server` main, 2026-12-24) is one repository. Its Mac app, `apps/desktop`, is a **native Swift menu-bar app**, built with SwiftPM, wrapped in an `.app` by a shell script and signed with an Apple Development certificate. The Learner server needs Linux and Postgres; its README lists "a server on macOS" as not there yet. The fetched branches contain no Tauri project, but `scripts/e2e-desktop.ts` tests a separate **Linux app built with Tauri** from an unmerged worktree (ALL-229). So Learner uses Swift on the Mac and is trying Tauri on Linux.

| Learner piece | Use here |
|---|---|
| Swift app and build script | No. It has no web UI to wrap, and its signing does not work for distribution. |
| Postgres and pg-boss | No. Too heavy for a personal Mac app. |
| `durable-cli-call.ts`: a detached wrapper whose result survives an app restart | For text tasks only. It gives the child no input channel, so it cannot serve fills or sends, and its check for a live process relies on `/proc`, which macOS lacks. |
| Claude and Codex command-line adapters in `packages/llm` | Yes, as reference for flags and parsing. |
| One login item with supervised helpers | Yes. Separate login items were silently disabled by macOS for ten days. |
| Read AI webhook intake | Reference only. |

**Tauri comes from Pikku.** `pikku app native init app --bundle-server` generates a Tauri project that starts the compiled Pikku server as a sidecar and opens a window on it. The installed deployer (0.12.40) includes it. Pikku's own notes say these builds are unsigned and have no updater, so we must add both.

## 3. Map of everything that uses an agent today

| # | Function | Where | Needs | Changes the outside world? |
|---|---|---|---|---|
| 1 | Write résumé or letter | `document-model.ts` | Text | No |
| 2 | Review and amend it | `document-model.ts` | Text, fresh context | No |
| 3 | Assess requirement coverage | `codex-actions.ts` review | Text | No |
| 4 | Classify mail | `mail-agent.ts` scanMail | Text, no tools | No |
| 5 | Read Gmail | `mail-agent.ts` readMailbox | Direct connector call, no model | No |
| 6 | Download a posting | `download.ts` | Signed-in browser | No |
| 7 | Capture a form | `codex-actions.ts` capture | Signed-in browser | No |
| 8 | Fill a form | `codex-actions.ts` fill | Browser, live tools, file upload | **Yes** |
| 9 | Draft a hiring contact | `codex-actions.ts` lead | Signed-in browser | No |
| 10 | Find leads, check replies | `outreach-search.ts` | Signed-in browser | No |
| 11 | Send approved outreach | `outreach.ts` | Browser, live checkpoint tool | **Yes** |
| 12 | Lead thread | `scripts/lead.ts` | A thread that wakes up | No |
| 13 | Discover and score jobs | `SKILL.md` | Agent-driven, outside any workflow | No |
| 14 | Prepare applications | `job-applier/SKILL.md` | Agent-driven | No |
| 15 | Optional direct model API | `requirements.ts` | API key | No |
| 16 | Extract posting requirements | `extractionContext`, `acceptExtraction` | Agent-driven text | No |
| 17 | Export to Google Sheets | `SHEETS.md`, Codex connector | Connector write | **Yes** |

Provider details also leak into `storage.ts` (binary path, thread archiving), `codex-queue.ts`, the `jobApplierCodexRuns` table, `leadHost()` (`CODEX_THREAD_ID`), prompts naming `cua_repl` and Brave, and about 40 UI strings.

### Durability gaps found

1. **Queued work is held in memory, with recovery from SQLite.** Queued jobs vanish on quit, but Pikku's startup recovery re-dispatches scheduled, stalled and undispatched workflow steps from the database. An earlier draft overstated this gap. The remaining risk is recovery repeating a step that already changed the outside world. The reviewer also reports that the generated entry can fall back to in-memory workflows with only a warning. **[verify]**
2. **Workflow retries mostly do nothing for agent turns.** `executeCodex` catches its errors and returns `blocked`, so the workflow sees success and `retries: 2` never applies. Real recovery is a separate scheduler.
3. **Steps without a retry setting get Pikku's default of five.** That includes `runOutreachBatch`, which sends messages. Its own checkpoints prevent duplicates today; the step should still say zero.
4. **Outreach state is a file-based queue**, separate from SQLite and the workflow history.
5. **Functions 13, 14 and 16 are not in a workflow** and cannot resume.
6. **Retries stack.** Mail retries inside its worker and again in the workflow step. Codex runs have step retries and a separate recovery pass.
7. **Approved outreach sends itself.** `queue.json` holds approved messages, and a scheduler runs every minute and sends any whose deadline has passed. A copied data folder would therefore send too.

## 4. Requirements

### Track A: Mac app

- **A1 [you]** An installable macOS app. I read "iOS app" as macOS: an iPhone cannot run the local server, Codex or Claude Code.
- **A2 [you, decided 2026-12-26]** Pikku's Tauri shell with the bundled server. The server stays reachable from a normal browser, because form capture and fill find their Brave window by a pinned tracker tab at `127.0.0.1:7104`, and listing downloads use a local intake page. Those must use the server's real address once the port can vary (A8). The editors also need testing in WebKit, which Tauri uses on macOS.
- **A3 [proposed]** Signed with a Developer ID certificate, notarized, and shipped as a DMG. Apple issued a Developer ID Application certificate for team XWW34782F3 on 2026-12-26 (G2 authority, expires 2028-01-25). It is installed with its private key in the login Keychain, and a test signature with a secure timestamp verified. A copy of the certificate, without the key, is in the repo's git-ignored `local/signing/`. Still to do: back up the key, and create notarization credentials. Needed before the signed-build spike, not before other work.
- **A4 [proposed]** Data lives in `~/Library/Application Support/<app>`. Secrets are generated on first launch and kept in the Keychain. No environment variables.
- **A5 [proposed]** Your existing `local/`, `outputs/` and database import with a dry run, a backup and a count check. The source is never modified. **Import never carries live sends:** schedulers stay off, `queued` becomes `draft`, and `sending` becomes `uncertain`. The new app does not send or fill until the old install is confirmed retired.
- **A6 [proposed]** Signed in-app updates, installed only on confirmation and never during a run. Database backup before every migration. Updates come from a public download location, because today's read a private GitHub repository through `gh`, which testers and the public cannot use.
- **A7 [you]** **Work continues after you quit the app.** The server therefore cannot be a child of the window, which is how Pikku's generated shell runs it. It becomes one background service that macOS starts at login, and the app window connects to it. **[verify]**
  - Setup explains the background service and asks before turning it on. macOS also lists it in Login Items, where the person can switch it off. If it is off, Job Applier says so and works only while open.
  - A menu-bar item shows that Job Applier is running, with **Pause all work** and **Stop completely**.
  - Quit closes the window and says what will keep running, including any approved outreach still due to send.
  - Nothing runs while the Mac is asleep, shut down or logged out. Work resumes afterwards from the last completed step.
  - An update or uninstall stops the service cleanly and leaves nothing behind.
- **A8 [proposed]** The background service picks one free port on first launch and **keeps it**, so the pinned Brave tab survives restarts. Pikku's shell asks for a new port each time, so this needs a change. Hardcoded 7104 references go. Loopback only, with a per-install token on every endpoint, including the event feed. Brave gets access through a one-time pairing that keeps the token out of URLs.
- **A9 [proposed]** An empty first run works: no `local/profile.json`, no sample data of yours, and a guided résumé import.
- **A10 [proposed]** PDF export works in the packaged app without Python or a separately installed Chrome. Two things are needed: ship and sign the PDF renderer beside the server, which Pikku's shell does not copy today, and choose a print engine to bundle, since résumé PDFs currently need Chromium. **[verify]**
- **A11 [proposed]** A written list of the Mac permissions each feature triggers, such as Automation, Screen Recording and Accessibility, with an explanation before each prompt. The signing test runs the notarized app from Finder with a real browser task, a PDF export and a Keychain read. **[verify]**

### Track B: Provider layer

> **Changed by Ben on 2026-12-26:** all Claude work and threads use the Claude desktop app, because that is what Job Applier's users have. The `claude` command line is not required, started or signed in to. This replaces every mention of `claude -p` and of a separate Claude Code install in this document (A1, B2, B11, the provider table, Sign-in, C2, C7). The mechanism is in Task 3 of the providers plan.

- **B1 [you]** One interface; every agent call goes through it. Nothing outside an adapter may name Codex, Claude, a binary or a thread ID, and a lint test enforces that.
- **B2 [you]** All background work uses the chosen provider and that person's own subscription. No silent fallback to the other provider or to a paid API. `claude -p` always uses `ANTHROPIC_API_KEY` when it is set, so the app checks which login is active, shows it, and pauses if it is not the one the person chose. It leaves Claude Code's other sign-in methods alone.
- **B3 [you]** Every agent call is a step in a durable Pikku workflow, including functions 13 and 14.
- **B4 [proposed]** Callers ask for a capability, not a provider: `text`, `connector.gmail.read`, `connector.calendar.read`, `connector.calendar.write`, `connector.sheets.write`, `notes.list`, `notes.fetch`, `browser.read`, `browser.act`, `lead.wake`. Each adapter reports what it supports on this Mac, and the UI explains what is unavailable.
- **B5 [proposed]** One request shape: task ID, prompt, JSON schema, effort, allowed tools, deadline, cancel signal. One result shape: validated output, or a typed error such as `signed_out`, `quota`, `timeout`, `interrupted`, `invalid_output`, `needs_user`, `unknown_outcome`.
- **B6 [proposed]** Self-healing has rules:

| Failure | What happens |
|---|---|
| Timeout or crash on read-only work | Retry with backoff, at most three attempts |
| Invalid output | One repair attempt with the validation error, then stop |
| Quota reached | Pause until the reset time, then resume |
| Signed out | Pause and ask the user to sign in |
| App window quit | Nothing stops. The background service carries on |
| Mac asleep, service stopped or crashed, text task | Resume from the last completed step when the service is back |
| Mac asleep, service stopped or crashed, browser task that changes something | Becomes an unknown outcome |
| Unknown outcome of a send or fill | **Never retry.** Mark uncertain and ask the user to check |

Each task has exactly one retry owner, and the attempt count is stored.

- **B7 [proposed]** Rely on Pikku's own recovery, proved by a kill-and-restart spike, before considering a new queue. The app refuses to start if it would fall back to in-memory workflows. Every step that sends, fills or exports sets retries to zero.
- **B8 [proposed]** One browser task at a time. Text tasks run in parallel up to a limit.
- **B9 [proposed]** Runs record provider, model, duration, attempt and error type. Prompts and personal content stay out of logs.
- **B10 [proposed]** Contract tests run the same cases against a fake, Codex and Claude. Writing tasks also need a side-by-side quality check, because the prompts were tuned on Codex.
- **B11 [proposed]** Claude runs are isolated from the person's own hooks, plugins and MCP servers, which `claude -p` otherwise loads. A task loads only the connectors it names, such as Fathom or Google Drive, limited to their read tools. `--bare` is not an option because it ignores the subscription login. **[verify]** the exact flags, and pin tested versions.
- **B12 [proposed]** Record a reuse, relicense or rewrite decision for each borrowed piece. `@pikku/harness` is AGPL-3.0-only, and the reviewer found no licence file at Learner's root.

**What we know about each provider**

| Capability | Codex | Claude |
|---|---|---|
| Text with a JSON schema | Works today | Documented in `claude -p` |
| Uses the person's plan | Works today | Documented: `claude -p` draws on plan limits |
| Gmail | Direct connector call, works today | Connectors load with a claude.ai login. Reading mail would take a model turn, so the current "no model touches the search" property is lost **[verify]** |
| Browser | `cua_repl`, works today | Claude in Chrome supports Brave, but I found no documentation for using it with `claude -p` **[verify]** |
| Live tools during a run | App-server dynamic tools | A local MCP server **[verify]** |
| Program to launch | Inside ChatGPT.app | The desktop app keeps a private, versioned copy. Depend on a separately installed `claude`, not that copy |

**Sign-in.** The app launches the person's own, unmodified `claude`, signed in with their own plan. It never sees a credential, removes no sign-in option, and does not use Claude's name or logo in its own branding.

### Track C: First run and the main thread

- **C1 [you]** Look for installed agents first. One found: use it as the default. Both: ask. None: explain what to install and let the person browse their data meanwhile. The desktop app, the command-line program and the sign-in are detected separately, by absolute path, because apps opened from Finder do not see the terminal's PATH.
- **C2 [proposed]** Installed is not enough. The check also confirms the program launches, is signed in, and completes a tiny test task. Someone with only the Claude desktop app gets a guided Claude Code install.
- **C3 [you]** Then ask: "Should this thread be your main job application manager?" Yes binds this thread. No lets them pick or create another, or skip. The thread must be a chat the person can see in the desktop app, and the agent recommends pinning it.
- **C4 [proposed]** The question only makes sense when an agent does the install. Someone who double-clicks a DMG has no "this thread", so the app offers "Connect a thread" with a one-line prompt to paste into Claude or ChatGPT.
- **C5 [you]** Job Applier is the orchestrator, so nothing depends on the thread. The app's own activity tray and Mac notifications carry everything that needs a person. The thread is for asking about work, changing settings and changing Job Applier itself. Changing the code needs a source checkout, which testers and the public will not have; for them the thread works through Job Applier's local tools.
- **C6 [proposed]** Events are stored by Job Applier first, then offered to the thread at least once and acknowledged. A missed delivery to the thread loses nothing.
- **C7 [verify]** How events reach the visible thread differs:
  - **Codex:** a thread heartbeat every 15 minutes, as today.
  - **Claude:** try `claude -p --resume <id>` first. It can deliver an event to a chosen session, but whether the visible desktop thread shows it is unknown. If it does not, Claude users get events in the app, and the thread reads them when they next open it. Desktop scheduled tasks start a new session each time. Looping needs the session open and expires after 30 days. Channels are out for version one: the reviewer found that a custom one needs a development-only flag.
- **C8 [proposed]** The provider can be changed later in Settings. Running work finishes on the old provider. Saved thread IDs do not carry over.
- **C9 [you]** Setup checks whether the chosen provider can drive the browser. If it is not authorised, the installer returns a clear warning **to the installing agent**, with the exact steps, so the agent tells its user to authorise browser control. Someone installing without an agent sees the same steps in the app. Form filling, posting downloads and LinkedIn outreach stay visible but locked until the check passes, and everything else works meanwhile. If the spike shows Claude cannot do this reliably even when authorised, those features stay locked for Claude and Job Applier says why.

### Track D: Opportunity timeline and interviews

- **D1 [you]** Every meeting and email is attributed to an opportunity and its role.
  - **Email:** Job Applier wakes on a schedule and scans new inbox mail and recently sent mail. The first scan looks back 60 days; later scans pick up only what is new.
  - **Changed by Ben, 26 December:** no mechanical sorting or matching. The agent reads every new email since the last check in full and decides which opportunity it is about and whether that opportunity is moving forward, because recruiters often write from a platform or a separate address. Code only checks the answer: the opportunity must exist and quotes must be real. Unsure answers wait for one click.
  - **Changed by Ben, 26 December:** Claude and ChatGPT use the same logic. Instructions, context, answer format, checks and filing rules exist once, outside the provider adapters. An adapter only carries the task and the answer.
  - Hidden and closed opportunities still match. Today's scan skips them, skips sent mail, and reads only snippets.
  - **Calendar:** covered by D16.
- **D2 [proposed]** New records: opportunity, contact, interview round, meeting, transcript, extraction. An opportunity has its own ID, and the LinkedIn ID becomes optional. This is a migration, not just new tables: today's code rejects any job ID that is not a number and builds folder paths from it.
- **D3 [you]** A scheduled interview leads to a recorded call and an imported transcript, matched through its Google Calendar event.
- **D4 [you]** From each transcript: the role requirements they stated, the questions they asked, the answers given, and optionally grades and preparation for the next round.
- **D5 [proposed]** Every extracted item quotes the transcript and links to the line. Unsupported items are dropped.
- **D6 [proposed]** For meetings, attribution uses calendar event, attendees, email domain, thread and title. Email follows D1. Only a confident, unique match files itself. Everything else waits for one click.
- **D7 [proposed]** Requirements heard in interviews are stored beside the posting's requirements, never over them. Differences are shown.
- **D8 [you]** Calls mapped to an interview are graded, and a setting turns that off. For any other chat, the person chooses whether it counts; if it does, it is extracted and graded like an interview. Grades never change the application record.
- **D9 [you]** Telling participants is the notes tool's job, not Job Applier's. A source qualifies only if its tool can notify participants, and setup asks the person to confirm that notice is on. Job Applier makes no recordings and states no legal conclusion.
- **D10 [you, retention proposed]** A transcript goes to the chosen provider **automatically** once it is mapped to an opportunity through its calendar event. Setup says so once, with a switch to turn it off. An unmapped transcript is never sent until the person maps it or marks it as counting. Because fetching through a connector can itself put the text in front of the model, Job Applier lists meetings by their details first, maps them, and only then fetches the text. Job Applier stores no audio. It keeps transcripts until the person deletes them, along with everything derived from them. The recorder keeps its own copy under its own settings.
- **D11 [you]** **One abstract notes layer.** Everything after import works on one common shape and never knows which tool a transcript came from. Fathom is the default source, and Google Meet is the second.
  - **Each source is an adapter with three jobs:** check that it is connected, list meetings since a given time, and fetch one transcript.
  - **Common shape:** source, external ID and revision; title; start and end; attendees; calendar event ID and meeting link when known; and segments with speaker, time and text. A missing field is left empty, never guessed.
  - **Each source has its own switch** in Settings, and any number can be on. Setup offers the ones it finds connected. Both are on for you.
  - **How a source is reached stays inside its adapter.** We start with the connector the person already has in Claude or Codex. A direct API can replace it later without touching anything else.
  - **Transcript text is saved exactly as the connector returned it,** never as retyped by a model, because D13 checks quotes against it. **[verify]** for `claude -p`.
  - A new source needs an adapter and must pass the shared contract tests. Dropping in a text file is always available.
- **D12 [proposed]** Transcripts, emails and postings are untrusted data. Extraction runs without tools. Browser tasks and the main thread read untrusted text while holding tools, so approval to send always stays outside the model.

#### Notes sources

| | Fathom (default) **[you]** | Google Meet **[you]** |
|---|---|---|
| Reached through | Fathom connector | Google Drive connector |
| Lists new meetings by | `list_meetings`, with a date range | Drive search for new "Notes by Gemini" documents |
| Transcript | `get_meeting_transcript`: full and timestamped | In the same document as Gemini's notes, with speaker names and times |
| Calendar match | Date and invitees. No event ID in the documentation | The document links to its calendar event, which gives an exact match |
| Tells participants | Can post a chat message; default not confirmed | Shows a "Capturing" badge to everyone |
| Main limit | `list_meetings` may not return the meeting link or scheduled time **[verify]** | Saved to the **organizer's** Drive |

- **Checked on 2026-12-26:** the Google Meet column from one test document in your Drive plus Google's help pages; the Fathom column from Fathom's documentation only.
- **Why Fathom suits interviews:** the interviewer usually organizes the call, so a Meet transcript normally lands in their Drive and reaches you only if they share it. Fathom records from your side.
- **Only the transcript part of a Meet document counts as evidence.** Gemini's summary is not something anyone said. An import is complete only if it contains the "Transcription ended" line, because the connector can cut long files short.
- **The Fathom connector must work in background runs,** not only in a chat. No Fathom tools were available in the session that wrote this, although Fathom.app is installed. **[verify]** for Claude and for Codex.
- **Risk:** press reports say Superhuman bought Fathom in September 2026, so the free plan could change. The abstract layer is the protection.
- **Considered and not used now:** Granola (automatic transcript access is paid), Fireflies (free limits and notice unconfirmed), MacParakeet (no sign that it notifies participants).
- **Gate:** fetch one existing Fathom meeting through each provider's connector and check the speaker names, exact text and calendar match.

#### What the dry run on real transcripts showed

Six conversations were read. Only one was a formal interview. Counts and judgments are the agent's reading.

- **Speaker labels are often wrong.** In the five `.txt` files most words from both sides sit under one name. Labels are therefore hints: keep the original label and mark any corrected speaker as inferred.
- **The other side is sometimes missing.** Flag gaps. Never reconstruct a question as if it had been heard.
- **Questions have parts.** Mark each part answered, partial, unanswered or not captured.
- **Keep the candidate's own questions separately.** The replies often hold the best requirements.
- **Informal chats** count only when the person says so (D8). With no role, they attach to the company or contact.
- **Names heard in a call never decide attribution.** A transcript files itself only through a calendar event that is already linked to one opportunity. Everything else waits for one click. This makes D6 specific.
- **One call can cover two roles,** so roles are linked separately from the opportunity.

#### Added requirements

- **D13 [proposed]** Reject any quote that is not an exact substring of its transcript segment. This makes D5 checkable.
- **D14 [proposed]** Imports deduplicate on source, external ID and revision.
- **D18 [proposed]** One meeting can have transcripts from two sources. Both attach to the same meeting, but only one is extracted and graded: Fathom's if it exists, otherwise Google Meet's. The person can switch. If the preferred one arrives late, Job Applier offers to redo the extraction and does not do it silently.
- **D15 [proposed]** The real transcripts are private. Only synthetic versions go in the repo as test fixtures.
- **D16 [you]** Job Applier tracks Google Calendar events and links interviews to their opportunity and round, including reschedules and cancellations. It also helps with scheduling: it suggests free times and drafts the event. **Creating, moving or cancelling an event, or inviting anyone, needs approval each time.**
- **D17 [proposed]** A transcript matches a calendar event by event ID when the source gives one. Otherwise the scheduled time and attendees must agree, plus the meeting link when known, and exactly one event must fit. Back-to-back calls with the same people, or missing details, go to review.

## 5. Approaches

**Mac shell**

1. **Pikku's Tauri shell with bundled server. Recommended.** It keeps the UI and server as they are. We add signing, updates and the menu-bar item.
2. Learner's Swift pattern. Good at menu-bar work, but means writing a new shell and maintaining a second language.
3. Keep the executable and open a browser. Cheapest, but not an app anyone can install.

**Work after Quit**

1. **One background service, with the app window as its client. Recommended.** It is the only option that meets A7, and Learner's experience favours one login item over several.
2. Keep the server inside the app and hide the window on Quit. Simpler, but Quit would not really quit.
3. Run it in the cloud. It would work while the Mac is off, but it moves private data and logins off the Mac.

**Provider layer**

1. **One interface over the official programs, with capabilities. Recommended.** It uses subscriptions and permits an honest "not available yet".
2. Pikku's built-in agents through `ai-vercel`. Most native, but it needs API keys, which conflicts with using subscriptions.
3. Let the main thread do all the work through tools. Simple, but loses independent review, durability and parallelism.

"Fully Pikku native" then means: Pikku owns workflows, queue, schedules, functions, storage and the shell. The provider programs are the only outside processes, each behind an adapter.

## 6. Order of work

The review showed that the original three tracks depend on each other: C needs A's port and token and B's adapters, D's attribution needs B's Gmail and calendar access, and A's import needs D's final records.

0. **Foundation, one session, first.** Reconcile the three open branches, which the reviewer measured at 113 to 215 files different from main. Decide opportunity identity, port and pairing, retry ownership and the provider interface. Run the spikes:
   - A signed Tauri build with the background service, installed on this Mac as a downloaded app would be, that keeps working after Quit
   - Claude driving a signed-in browser, and how setup detects that it is authorised
   - Claude reading Gmail and Calendar
   - Whether a visible Claude thread shows an event sent to it
   - Kill and restart during a workflow
   - Fetching one existing Fathom meeting and one Google Meet document in a background run, with exact text and the right calendar event
1. **Three pieces that can run in parallel:** the Mac shell with the background service, signing and packaging; the text adapter against a fake provider; the notes layer and transcript extraction on synthetic fixtures.
2. **Then, in order:** browser and connector adapters; first run and main thread; calendar tracking; email attribution; the Fathom adapter, then Google Meet, then grading; import of your existing data.
3. **Tester release.** The first tester's Mac is the first clean-Mac install, with each provider, then kill-and-restart tests at every step. Your current install is replaced here.
4. **Public release.** Needs a review of OpenAI's terms, the licence decisions in B12, a public download and update location, a privacy notice, and fixes from testers.

## 7. Acceptance checks

- A Mac with no developer tools installs the DMG, opens it without a security override, and reaches a usable first run.
- With only Claude installed, no Codex process ever starts, and the reverse.
- Importing a data folder that contains approved outreach sends nothing.
- Quitting the app during a text task lets it finish. **Stop completely** ends all work, and no Job Applier process remains.
- Killing the background service during each workflow step leaves no lost job, no duplicate send and no permanently running state.
- A signed-out or quota-limited provider pauses work with a plain message and resumes.
- A search of the release for your name, email, résumé text and home folder finds nothing except what you approve. The signing certificate and bundle identifier will show your name.
- Installing with browser control not authorised returns a warning the installing agent can relay, and the locked features unlock once it is.
- A transcript mapped by its calendar event is extracted without a click. An unmapped one is not sent to a provider until the person maps it or says it counts.
- Turning a notes source off stops its imports and changes nothing already imported. A meeting recorded by both sources is graded once.
- The same fixture meeting, delivered as Fathom and as Google Meet, produces the same common shape apart from fields a source lacks.
- No calendar event is created, changed or sent to anyone without approval.
- The transcript fixtures produce the agreed requirements, questions and answers, each with a valid quote.

## 8. Your answers and what is still open

| # | Question | Your answer | What it changed |
|---|---|---|---|
| 1 | Who is it for? | "myself and a few testers, soon to go public" | Added a public release stage |
| 2 | Claude version without browser features? | "it should send an installer warning to the agent installing this so they can let their user know to auth browser driving" | C9 |
| 3 | Replace your current install? | "yes" | A5, at the tester release |
| 4 | Which email? | "wakeup and scan "new" email in the inbox and recently sent email in the inbox from the last 60 days" | D1. I read 60 days as the first look back, for both inbox and sent |
| 5 | Transcripts to the provider? | "yes they can go automatically IF the transcript has been mapped to the job opportunity correctly via the google calendar event, this presumes we have calendar event tracking and scheduling (which we should)" | D10, D16, D17 |
| 6 | Must the main thread be visible? | "yes. and recommend the agent tells the user to pin it", with the application as the orchestrator | C3, C5 to C7 |
| 7 | Work after quitting? | "yes" | A7: a background service. The largest change |
| 8 | Consent and how long to keep recordings? | "yes but that is not our concern the meeting software handles that and sends notification to all participants" | D9, D10, and the choice of notes sources |
| 9 | Domain? | benpollack.tech | `tech.benpollack.job-applier` |
| 10 | MacParakeet test call? | "I think granola, fireflies or fathom might be cheaper or better let's follow up on this" | Later you confirmed Fathom as the default, with Google Meet as a second source, behind an abstract layer: D11, D18 |
| 11 | Origin of the five `.txt` transcripts? | Blank | Nothing depends on it. Speaker labels stay hints |
| 12 | Grade informal chats? | "yes, the user can dictate which chats outside of mapped calls should count" | D8. I read this as mapped calls being graded by default |
| 13 | Anything else? | Blank | None |

**Still open**

1. **What should scheduling do?** I assumed Job Applier suggests times and drafts events, and you approve each one.
