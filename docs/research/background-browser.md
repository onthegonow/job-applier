# Background browser for Job Applier: what is possible

Research only, 27 December 2026. No product code was changed.

Every claim is marked:

- **[doc]** documented publicly, with the URL. Sources are listed in [Sources](#sources) as S1, S2 and so on.
- **[code]** read from this repository, with the path.
- **[inference]** my own conclusion. Treat it as unproven until tested.

Two limits of this study. It was written in the cloud, so nothing was checked on the Mac. The repository's packages were not installed there, so the Pikku skills in `node_modules/@pikku/skills` could not be read; the Pikku notes in section 7 are inference and the builder must read those skills first.

## 1. The two answers

**(a) Can the person's signed-in LinkedIn session be carried into a standalone browser? Possible with limits.** The dependable way is not to carry it at all: the person signs in once inside the dedicated browser, which then keeps its own session in its own profile [doc S14]. LinkedIn documents a sign-in from a new browser as a normal event that may bring an emailed code or a security email [doc S33, S34]. A supported import also exists in one place: the Claude desktop app's built-in browser imports sign-ins per site from Chrome, Edge, Brave, Chromium or Firefox on macOS [doc S1]. ChatGPT's desktop app only mentions "profile-import features available on your device" without saying what they import [doc S9]. Copying cookies out of the everyday browser is technically possible but I rule it out: LinkedIn's User Agreement names "copying cookies" and its help page warns against tools that "pass session tokens outside of standard authorization processes" [doc S29, S30].

**(b) Can the agents operate that standalone browser for LinkedIn and application forms, with no mess and no stolen focus, on the person's own IP? Possible with limits.** For employer application forms: yes. A browser that Job Applier starts on the Mac with its own profile can read pages, fill fields, attach PDFs and save downloads without a file dialog and without using the person's browser [doc S19, S20], and both assistants can reach it through tools the app supplies [code `packages/functions/src/providers/task-steps.ts`]. Two things must be proven on the Mac: that the window never comes to the front (section 8), and that both assistants handle the extra tool calls well. For LinkedIn the technical answer is the same, but the rule problem does not go away: LinkedIn prohibits bots, automated activity and "AI agents that … automate activity" unless LinkedIn has approved the tool, and says tools that act "automatically or via your interaction with the tool" are covered [doc S29, S30]. That applies to what Job Applier does today in the everyday browser just as much. A dedicated browser makes the work tidier and gives the person a separate session they can end; it does not make the work permitted, and it must not be built to hide that it is automated.

**On the owner's suspicion.** Both desktop apps do contain a local browser with its own sign-ins [doc S1, S9]. They cannot be the shared answer: ChatGPT's "can't automate file uploads" [doc S9], so it cannot attach a résumé; nothing documents a way to reach it from the app-server that Job Applier drives [doc S11]; and nothing documents whether a Claude plugin's worker agent can use Claude's pane [doc S1, S7]. They are two different products with two different tool sets, which is the one-off code the owner does not want.

## 2. Today's browser work

### 2.1 How a browser task travels

- A workflow starts a task with a capability of `browser.read` or `browser.act`. The provider layer starts, checks and collects it [code `packages/functions/src/providers/contract.ts`].
- One browser task runs at a time: `browserSeats = 1`, and work a person waits on (`browser.act`) goes first [code `contract.ts`, `providers/task-queue.ts`].
- **Claude:** the task waits in a queue. The `browser-worker` agent claims it and may use only eleven `mcp__claude-in-chrome__*` tools plus the plugin's own task tools; `guard.sh` and `guard.mjs` block everything else [code `integrations/claude-desktop/agents/browser-worker.md`, `scripts/guard.mjs`]. Its rules say it works "in the person's own browser through the Claude in Chrome extension" [code `providers/adapters/claude-desktop.ts`].
- **ChatGPT:** the task is one turn on the Codex app-server. The only server left on is `cua_repl` (computer use). The rules tell it to find Brave through the extension, or "native Brave Browser" through accessibility, and to keep one dedicated Brave window marked by a pinned Job Applier tracker tab [code `providers/adapters/codex-browser.ts`].
- While it works, a worker may ask the app questions through **step tools**: `approved_form_answers` and `report_form_field` for forms, `outreach_checkpoint` for messages. Claude calls them through the plugin's `task_step` tool; Codex gets them as tools of its turn. The answers come from the app's saved records [code `providers/task-steps.ts`, `job-applier/form-steps.ts`, `job-applier/outreach-steps.ts`, `providers/adapters/claude-desktop.ts`, `providers/adapters/codex-browser.ts`].
- A worker that cannot go on answers `blocked` with `browser`, `workspace`, `tab`, `review` or `fileAccess` [code `contract.ts`].

### 2.2 Every browser function, and the acceptance list

Each row is a function that exists today. The last column is what a background browser must still do; together they are the acceptance criteria. "Both" means the same result on Claude and on ChatGPT.

| #   | Function                                                          | Where                                                                                              | Site, signed in?                                      | Reads or acts                                                              | Tool today: Claude / ChatGPT                                    | Must still hold in the background browser                                                                                                                                                                                                                                                                               |
| --- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Job search: run each saved LinkedIn search, open postings         | Main thread, not a provider task [code `SKILL.md`, `job-applier/job-search.ts`]                    | LinkedIn, signed in                                   | Reads                                                                      | Main thread's own browser tools / Codex computer use with Brave | Runs as a provider task, not in the main thread. Right account checked. Stops on sign-in or challenge.                                                                                                                                                                                                                  |
| 2   | Posting capture during search: full "About the job" HTML and text | [code `SKILL.md`, `job-applier/browser-capture.js`]                                                | LinkedIn, signed in                                   | Reads, expands the description                                             | Same as row 1                                                   | Complete expanded HTML, visible text, header, title and canonical URL are saved.                                                                                                                                                                                                                                        |
| 3   | Listing download for a starred job (`download`)                   | `dispatchCodex` workflow [code `job-applier/download.ts`, `job-applier/codex-actions.ts`]          | Public LinkedIn job URL; local intake page            | Reads LinkedIn; types into and clicks "Save locally" on the app's own page | Claude in Chrome / `cua_repl`                                   | Job ID, title and employer checked. Capture reaches the app. Answer `{"saved":true}`. An interrupted task reuses what was received.                                                                                                                                                                                     |
| 4   | Application form capture (`capture`)                              | `dispatchCodex` [code `job-applier/codex-actions.ts`]                                              | Employer site, signed out                             | Reads; may follow the listing's apply link                                 | Same                                                            | Employer and role checked. Every field listed in order with kind, required, options. No values read. Stops on sign-in, closed posting or doubt.                                                                                                                                                                         |
| 5   | Form fill (`fill`)                                                | `dispatchCodex` [code `job-applier/codex-actions.ts`, `job-applier/form-steps.ts`]                 | Employer site                                         | Acts                                                                       | Same, plus step tools                                           | One field per call. Only approved answers. Approved PDF uploads with filename check and wait for processing; never attached twice. The one approved privacy tick. Never advances or submits. Never reloads a part-filled form. Progress and issues reported per field. Form stays open for the person. Begun once only. |
| 6   | Hiring contact and draft (`lead`)                                 | `dispatchCodex` [code `job-applier/codex-actions.ts`]                                              | LinkedIn, signed in                                   | Reads                                                                      | Same                                                            | Returns name, profile URL, draft. Never sends or connects.                                                                                                                                                                                                                                                              |
| 7   | Outreach search: 2 to 5 current employees                         | `linkedinOutreach` workflow [code `job-applier/outreach-run.ts`, `job-applier/outreach-search.ts`] | LinkedIn, signed in, people search or Sales Navigator | Reads                                                                      | Same                                                            | Own profile link identified. Identity, employer, role, relationship verified. No contact made.                                                                                                                                                                                                                          |
| 8   | Portraits of contacts                                             | [code `providers/adapters/codex-browser.ts`, `providers/adapters/claude-desktop.ts`]               | LinkedIn                                              | Reads, saves an image                                                      | Claude leaves photos out / ChatGPT uses `pageAssets`            | Both save the portrait file. This is a gap today on Claude.                                                                                                                                                                                                                                                             |
| 9   | Reply monitor, every six hours                                    | `linkedinOutreach` [code `job-applier/outreach-run.ts`]                                            | LinkedIn, signed in: sent invitations and messages    | Reads                                                                      | Same as row 7                                                   | Replies and acceptances found. Original text kept. Nothing withdrawn.                                                                                                                                                                                                                                                   |
| 10  | Approved message send                                             | `linkedinOutreach` [code `job-applier/outreach-run.ts`, `job-applier/outreach-steps.ts`]           | LinkedIn, signed in                                   | Acts                                                                       | Same, plus `outreach_checkpoint`                                | Account, recipient, live degree checked. Invitation with note, or first-degree chat, as approved. Text pasted exactly, read back in full, verified by the app. One send only after `sendAllowed:true`. Never retried. Unclear result ends as uncertain. Daily caps hold.                                                |
| 11  | Bring an application tab to the front when the person clicks      | [code `job-applier/focus-application.ts`]                                                          | The browser that holds the form                       | Window only                                                                | AppleScript on the everyday browser                             | The click opens the form in the background browser's window, in front, ready to review and submit.                                                                                                                                                                                                                      |
| 12  | One dedicated window for all applications                         | [code `providers/adapters/codex-browser.ts`]                                                       | Brave, marked by the pinned tracker tab               | Window only                                                                | Not on Claude (tab group) / ChatGPT                             | Becomes the background browser itself. No pinned marker needed.                                                                                                                                                                                                                                                         |
| 13  | Stop reasons shown to the person                                  | [code `contract.ts`, `apps/app/src-tauri/src/notify.rs`]                                           | Any                                                   | n/a                                                                        | Both                                                            | `review`, `tab` and `browser` still reach the same notices. `fileAccess` (the extension's file permission) should no longer occur.                                                                                                                                                                                      |

Not browser work, so out of scope: company research is a plain fetch that "never forward[s] a browser session" [code `job-applier/company-research.ts`]; PDFs are made by macOS WebKit "so the app carries no browser and no extra program to sign" [code `job-applier/mac-pdf.ts`]; mail, calendar and sheets go through connectors [code `contract.ts`].

Row 1 matters most for the owner's goal. Job search is done by the main thread with whatever browser it has, outside the provider contract [code `SKILL.md`, `job-applier/onboarding-guide.ts`]. Moving the workers alone would leave the search in the everyday browser.

## 3. The candidates

### 3.1 Claude desktop: built-in browser pane

- Exists in tasks (Cowork) and Code sessions, in beta, on macOS [doc S1, S3].
- Local: "Pages load directly from the user's device" [doc S3]. A separate cloud browser "runs on Anthropic's servers" and fails the same-IP rule [doc S8].
- Sign-ins persist in tasks: "your logins stay saved across sessions" [doc S1]. Code sessions clear them on quit unless "Keep cookies" is set [doc S3].
- Import: per site, from Chrome, Edge, Brave, Chromium or Firefox; not Safari [doc S1].
- Uploads on Mac, asking before each one, in gradual rollout [doc S2]. Downloads: not found in the documentation.
- Focus: "you can follow along in the side panel or move on to something else" [doc S1]. Whether it ever takes keyboard focus is not documented.
- Whether a plugin's worker agent may use its tools is not documented [doc S1, S7].
- CAPTCHAs: Claude "is designed to ask you before it tries a CAPTCHA" [doc S1]. Job Applier's own rule is stricter: never.

### 3.2 Claude in Chrome (today's tool on Claude)

- Works in the person's real browser and "shares your browser's login state" [doc S5]. That is the mess this study is meant to remove.
- "Browser actions run in a visible Chrome window in real time" [doc S5]. It "keeps working even when you switch tabs" [doc S4].
- Brave is listed only for Claude Code [doc S5]; the support page says other Chromium browsers are "not supported" [doc S4]. Job Applier depends on Brave working [code `providers/adapters/claude-desktop.ts`].
- Anthropic suggests "a separate browser profile without access to sensitive accounts" as safety advice but documents no way to aim the extension at a profile [doc S6].

### 3.3 Claude computer use

Ruled out for forms: browsers are "view only" for computer use [doc S7, S8].

### 3.4 ChatGPT desktop app and Codex

The Codex documentation now lives under the ChatGPT desktop app [doc S9].

- **Built-in browser.** Local [doc S12]. "uses a browser profile that is separate from your regular browser … You can sign in directly" [doc S9]. Persistence is implied (you can "clear cookies and logged-in status") [doc S10]. **"ChatGPT can't automate file uploads in the built-in browser"** [doc S9]. Not available outside the desktop app, and the app-server protocol lists no browser methods [doc S9, S11].
- **Browser extension** (Chrome, Edge, Brave, Opera, Vivaldi). Acts "on sites where you're already signed in, such as LinkedIn" in the person's own browser; uploads need "Allow access to file URLs" [doc S13]. Same mess as today.
- **Computer use.** On macOS it can run "a scoped task in the background while you keep working elsewhere", but it shares the browser it drives: "To keep using your browser while ChatGPT works, ask ChatGPT to use a different browser" [doc S14b]. This is what `cua_repl` is today [code `providers/adapters/codex-browser.ts`].
- **Cloud browser.** "runs on a separate computer in the cloud" with its own cookies [doc S9]. Fails the same-IP rule. Agent mode and the Atlas browser are retired [doc S15, S16].
- **Local MCP servers.** Supported through `[mcp_servers.<name>]`, shared by the desktop app and Codex; OpenAI lists Playwright's server as an example [doc S17].

### 3.5 A dedicated browser the app owns

- A Chromium-family browser started with its own `--user-data-dir` keeps "cookies and local storage" between runs [doc S18]. Chrome 136 and later allow remote debugging only with a non-default data directory, which is exactly this case [doc S21].
- Playwright can use installed Chrome through `channel: 'chrome'`. Brave works only through an executable path, "at your own risk" [doc S18].
- Uploads and downloads need no file dialog: `DOM.setFileInputFiles`, `Page.setInterceptFileChooserDialog`, `Browser.setDownloadBehavior` [doc S19]; Playwright's `setInputFiles` [doc S20].
- Only one process may use a profile at a time [doc S18].
- Focus. A headed window is brought forward when a new page opens unless the caller asks otherwise: with `background` true or `focus` false "the browser window's focus remains unchanged" (experimental) [doc S19]. Playwright has no such option and declined one in June 2026 [doc S22]. macOS can start an app without bringing it forward (`open -g`) or hidden (`open -j`) [doc S23]. Windows can be minimized over the protocol [doc S19].
- Headless. New headless "creates, but doesn't display, any platform windows" [doc S24], but Chromium's source adds "Headless" to the browser's name in its user agent [doc S25]. See section 4.3.
- A ready-made MCP server exists (`@playwright/mcp`) with a persistent profile, headless switch, origin lists and a file upload tool [doc S26]. Chrome's own DevTools MCP can attach to a running Chrome after a consent dialog [doc S27].

### 3.6 A hidden web view inside the Tauri app

- Tauri uses WKWebView on macOS; a window can start hidden; a separate data store needs macOS 14 [doc S28, S28b].
- Hidden views are throttled and may be unloaded [doc S28c].
- There is no DevTools protocol and "macOS has no WKWebView driver tool" [doc S28d]. Only injected scripts remain.
- "By default on macOS, file uploads are disabled" unless the app shows the open panel; I found no way to set a file field from code [doc S28e].
- Google refuses sign-in in embedded web views [doc S28f], which matters for employer sites that offer "Sign in with Google".
- Ruled out [inference]: it cannot attach a résumé in the background and has no proper automation interface.

## 4. Session transfer and LinkedIn risk

### 4.1 The three ways, in order

1. **Sign in once in the dedicated browser. Recommended.** LinkedIn expects it: "we'll send a security email every time you attempt to access your account from a new device or browser" [doc S34]; a sign-in from an unfamiliar device may ask for an app prompt, an emailed code or a CAPTCHA [doc S33]. The new session appears under the person's active sessions "with information including location, IP Address, and device type", and they can end it there [doc S35]. The person does all of this by hand, in a visible window. Same Mac, same network, so the same IP address [inference].
2. **A supported import.** Only Claude's built-in browser documents one [doc S1]. It is still a copy of the session cookies as far as LinkedIn is concerned [inference], and it exists on one assistant only. Not needed if 1 works.
3. **Copying cookies from the everyday browser's profile. Ruled out.**
   - What it takes: the cookie database is encrypted with a key held in the login Keychain under "Chrome Safe Storage" (Brave has its own item) [doc S36, S37]. Another program that asks for that key triggers a macOS Keychain prompt naming the browser's storage; the exact wording could not be confirmed from a primary source [inference]. Safari's cookies sit behind Full Disk Access [inference].
   - Downsides: the person is asked to hand a second program the key to every cookie they have, not just LinkedIn's. Chrome is rolling out device-bound sessions, announced for macOS, which are designed to make copied cookies useless [doc S38]. Two browsers would share one session, so ending one ends both [inference].
   - LinkedIn names it: no "copying cookies" [doc S29]; beware tools that "pass session tokens outside of standard authorization processes" [doc S30].

### 4.2 What LinkedIn prohibits

From the User Agreement effective 3 November 2025 [doc S29]:

- "Use bots or other unauthorized automated methods to access the Services, add or download contacts, send or redirect messages".
- "Develop, support or use software, devices, scripts, robots or any other means or processes (such as crawlers, browser plugins and add-ons or any other technology) to scrape or copy the Services".
- "Override any security feature or bypass or circumvent any access controls or use limits".
- "You will not share your account with anyone else".
- No clause allows an assistant acting for the member. The only opening is "unless otherwise explicitly permitted by LinkedIn in a separate writing".

From LinkedIn Help [doc S30, S31, S32]:

- "we don't permit the use of unauthorized third party software, including 'crawlers', bots, browser plug-ins/extensions, or AI agents that copy data, modify the appearance of, or automate activity on LinkedIn's website."
- Prohibited tools include those "Performing actions on LinkedIn automatically or via your interaction with the tool." A person's yes before each send is therefore not an exemption.
- Consequence: "a degraded user experience, restricted functionality, or account restriction". "Automated inauthentic activity … can result in temporary or permanent restriction of your account."
- Known triggers LinkedIn itself names: an unfamiliar device or location, "suspicious web activity", "an excessive number of invitations" with suspected automation, and "systematically viewing pages" [doc S33, S39, S40].
- There is no official route for a personal tool: the Messages API is "restricted to approved partners" and no public job search API was found [doc S41].

### 4.3 Honest reading

- **Every option, including today's, uses LinkedIn in a way its rules prohibit** [inference from S29, S30]. The background browser does not change that. The owner should decide with that in view (section 11, question 1).
- **Least added risk: option 1** [inference]. It uses LinkedIn's own sign-in, creates a session the person can see and end, and adds no rule broken beyond the automation itself.
- **Headless is ruled out for LinkedIn** [inference]. Headless Chrome announces itself in its user agent [doc S25]. Using it honestly invites a refusal or a challenge; changing the user agent to hide it would be evading a bot check, which this study may not design. Use a real window that stays out of the way instead.
- **No masking, ever.** The browser is started with the automation library's ordinary settings. Nothing is changed to look less automated. If LinkedIn refuses or challenges that browser, the worker stops and the person is told. If it refuses every time, the background browser is not usable for LinkedIn and the choice is between today's method and no LinkedIn automation. This can only be learned on the Mac (section 8).
- What already lowers risk and must stay: one task at a time, the daily caps of 20 invitations and 20 messages [code `job-applier/outreach.ts`], a person's yes before every send, and stopping at any challenge.

## 5. Comparison

"Own Mac and IP" means the pages load from the person's computer.

| Candidate                          | Exists                             | No focus taken                                         | Keeps sign-ins            | How a sign-in gets in                      | One path for both assistants                                     | Own Mac and IP                    | Uploads / downloads                                           | Verdict             |
| ---------------------------------- | ---------------------------------- | ------------------------------------------------------ | ------------------------- | ------------------------------------------ | ---------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------- | ------------------- |
| Claude built-in browser            | Yes, beta [doc S1]                 | Not documented                                         | Yes in tasks [doc S1]     | Sign in there, or per-site import [doc S1] | No. Claude only; worker access not documented                    | Yes [doc S3]                      | Uploads yes, ask each time [doc S2]; downloads not documented | Not the shared path |
| Claude in Chrome                   | Yes [doc S4]                       | Visible window in the person's browser [doc S5]        | Uses the person's own     | Already there                              | No                                                               | Yes                               | Yes [doc S5]                                                  | Today's mess        |
| Claude computer use                | Yes [doc S8]                       | Background on macOS 15+ [doc S8]                       | n/a                       | n/a                                        | No                                                               | Yes                               | Browsers are view only [doc S7]                               | Ruled out           |
| ChatGPT built-in browser           | Yes [doc S9]                       | Not documented                                         | Implied [doc S10]         | Sign in there; import vague [doc S9]       | No. Not reachable from the app-server [doc S11]                  | Yes [doc S12]                     | **No automated uploads** [doc S9]                             | Ruled out for forms |
| ChatGPT extension                  | Yes [doc S13]                      | Not documented; person's browser                       | Uses the person's own     | Already there                              | No                                                               | Yes                               | Yes, with a browser setting [doc S13]                         | Today's mess        |
| ChatGPT computer use               | Yes [doc S14b]                     | Background on macOS, but shares the browser [doc S14b] | Uses the person's own     | Already there                              | No                                                               | Yes                               | Through file pickers [code `codex-browser.ts`]                | Today's method      |
| ChatGPT cloud browser              | Yes [doc S9]                       | Yes                                                    | Yes                       | Sign in remotely                           | No                                                               | **No**, OpenAI's servers [doc S9] | n/a                                                           | Ruled out           |
| **Dedicated browser the app owns** | Yes, standard parts [doc S18, S19] | Likely, to verify [doc S19, S23]                       | Yes [doc S18]             | Sign in there once                         | **Yes**, through the app's own step tools [code `task-steps.ts`] | Yes [inference]                   | Both, no dialog [doc S19, S20]                                | **Recommended**     |
| Tauri hidden web view              | Yes [doc S28]                      | Yes, but throttled [doc S28c]                          | Yes, macOS 14+ [doc S28b] | Sign in there                              | Yes                                                              | Yes                               | No uploads without a dialog [doc S28e]                        | Ruled out           |

## 6. Recommended design

**One browser that Job Applier starts and owns, reached by both assistants only through tools the app itself answers.**

1. **The browser.** An installed Chromium-family browser (Chrome first; Brave if the Mac test passes), started by the app with a data folder inside Job Applier's own data folder. It is a real window that is started without coming forward and kept minimized or hidden, not headless. Nothing is bundled.
2. **The tools.** A third step handler, `browser`, beside `form` and `outreach` [code `providers/task-steps.ts`]. It offers a small fixed set: open an address, read the page as text and structure, read one field, set one field, click one named control, attach one file, save one image or download. The app answers each call by driving the browser itself. The worker never holds a browser tool of its own.
3. **Why this is one path.** Step tools already reach both assistants: Claude through `task_step`, Codex as tools of the turn [code `providers/adapters/claude-desktop.ts`, `providers/adapters/codex-browser.ts`]. The prompt and the tools are the same text for both. The Claude worker loses its eleven Chrome tools and the Codex turn loses `cua_repl`; each adapter gets smaller, and no adapter knows which browser is in use.
4. **Rules move from prompts into code.** Today "never submit", "only the supplied file", "only this address" are instructions to a model [code `job-applier/codex-actions.ts`, `job-applier/outreach-run.ts`]. With app-answered tools the app can refuse, for a task that acts: an address outside the task's sites, a file other than the approved PDF, a click on a control it recognises as submit or send without `sendAllowed:true`, a second attachment. Pages written by strangers then have far less to work with [inference].
5. **Sign-in.** A setup step opens the dedicated window in front and the person signs in to LinkedIn. Later, a sign-in page, a code request or a CAPTCHA makes the tool answer `stop`; the worker ends with `blocked: review`, as now [code `contract.ts`].
6. **Watching and taking over.** The existing "An application form needs your attention" and "An application form is complete. Review and submit." notices [code `apps/app/src-tauri/src/notify.rs`] open the dedicated window on that tab. The person reviews and submits there themselves. While the window is in front the app answers `stop` to any worker call, so person and agent never type at once.

**Reasons.**

- It is the only candidate that passes every criterion in section 5 for both assistants.
- It needs no feature that either vendor might change: the built-in panes are in beta, and their rules differ.
- It removes today's weak points: the `fileAccess` failure, the missing portraits on Claude, the pinned-tab marker, file pickers on ChatGPT [code `providers/adapters/codex-browser.ts`, `providers/adapters/claude-desktop.ts`].
- It ships nothing new to sign.

**Why not simply install Playwright's MCP server for both assistants.** It would work [doc S17, S26], and is quicker to try. But it hands the worker a wide tool set, including running scripts on a page, and the limits would have to be enforced twice, once in Claude's guard and once in Codex's thread settings. Codex browser turns also switch off every MCP server but one by name [code `providers/adapters/codex-servers.ts`], and a Claude plugin server with an unset option is ignored in Cowork [doc S42]. Keep it as the fallback if step tools prove too slow.

**Risks.**

- LinkedIn may challenge or refuse the dedicated browser, or restrict the account, as it may today (section 4).
- Many small tool calls per task. On Claude each is a `task_step` round trip; long forms may be slower than now [inference].
- The window may come forward despite the settings; only a Mac test tells (section 8).
- A second copy of the browser shows a second Dock icon while it runs [inference].
- Employer sites that offer only "Sign in with Google" need the person to sign in to Google in the dedicated browser too [inference].
- The automation library must run inside the app's compiled Bun server; not yet proven [inference].
- Terms of the assistants themselves, which exist today and are not changed by this design: OpenAI says app-server sign-in "has never been permitted for commercial or hosted services" [doc S11]; Anthropic's consumer terms restrict automated access to its services and make the user responsible for agents' actions on other sites [doc S43, S6].

## 7. Fit with the app

- **Provider contract.** No new capability. `browser.read` and `browser.act` stay; `TaskRequest.steps` carries the browser tools [code `contract.ts`]. A read task gets the reading tools only. The stop reasons stay, with `fileAccess` retired later.
- **Pikku** [inference; read `pikku-workflow`, `pikku-services` and `pikku-content` first]. The browser is a shared service, like the database. A workflow step still only starts a task and later collects it, with `retries: 0` on anything that acts. Waiting for the person to sign in or to review is a workflow wait, not a held step. Each browser effect gets a stable key from the task and field. Downloads and portraits go through the `content` service with the key on the row. A crash of the browser mid-task is treated like a crash mid-step today: the fill is begun once and ends for review. No timers or private queues are added.
- **One at a time.** `browserSeats` stays 1 [code `contract.ts`]. One profile allows one browser process [doc S18], which matches. The two-worker test becomes easier to write later, since tabs no longer compete for a visible window, but LinkedIn work should stay single even then [inference].
- **Daily caps.** Unchanged. They are counted from the app's records and enforced by `outreach_checkpoint` before any send [code `job-applier/outreach.ts`, `job-applier/outreach-steps.ts`].
- **Job search.** Becomes a `browser.read` task in a workflow instead of main-thread work, so it obeys the seat, the pause and the same tools [code `SKILL.md`].
- **What ships.**
  - Using an installed browser: no added download size beyond the library's code, no new nested programs to sign, and the browser updates itself [inference]. This keeps the stance in `mac-pdf.ts` that the app "carries no browser and no extra program to sign" [code].
  - Bundling instead: Chrome for Testing is about 202 MB zipped for Apple silicon, the headless shell about 106 MB [doc S44]; it has no auto-update, so browser security fixes would ride on Job Applier releases [doc S45]; and every nested helper must be signed inside-out with the hardened runtime before notarization [doc S46], on top of today's signing of the server [code `docs/mac-release.md`].
  - If no Chromium-family browser is installed, setup asks the person to install Chrome [inference].

## 8. To verify on the Mac

Steps for the owner's local agent. Use a throwaway data folder and, for LinkedIn, the owner's decision from section 11 first. Change no browser settings to pass a step; report the result as it is.

1. **Start without focus.** Start installed Chrome with a new data folder and remote debugging, not headless, from a background process, while typing in another app. Record whether the typing app loses focus and whether a window appears. Repeat with `open -g -j`. Repeat with Brave.
2. **New tab without focus.** Open a tab with `Target.createTarget` using `background: true`, then again with `focus: false`. Record whether the window comes forward. Repeat with the window minimized and with it hidden.
3. **Work while hidden.** With the window minimized, load a long page, read it and fill a text field on a local test form. Record whether it completes and how long it takes compared with a visible window.
4. **Attach and download.** On a local test form, attach a PDF with `DOM.setFileInputFiles` and save a download with `Browser.setDownloadBehavior`. Confirm no dialog appeared and nothing came forward.
5. **Keep the sign-in.** Sign in by hand to a harmless site, quit the browser, start it again on the same folder. Confirm the sign-in is kept and no Keychain prompt appeared.
6. **Take over.** Bring the window forward with `Page.bringToFront` and app activation, type by hand, minimize again. Confirm the page state is kept.
7. **Library inside the server.** Connect from the app's compiled Bun server with the chosen library. Record any failure.
8. **Both assistants, step tools.** With a stand-in `browser` step handler, have the Claude worker and a Codex turn each read a local page and fill three fields through step calls only. Record time per field and any refusal.
9. **Second copy of the browser.** Note what the Dock, the app switcher and "Open at Login" show while the dedicated copy runs beside the everyday one.
10. **LinkedIn, by hand first.** Sign in to LinkedIn by hand in the dedicated browser. Record what LinkedIn asked for and what the active sessions page shows. Then, with the automation attached and nothing masked, open one job posting. If LinkedIn shows a challenge or a refusal, stop and record it. Do not retry in another way.
11. **Claude pane, for the record.** In a Cowork task, check whether the `browser-worker` agent can see any built-in browser tool. This settles the undocumented point in 3.1.

## 9. Build plan

Small pieces, each mergeable alone. Old paths stay until the last piece.

1. **Mac checks.** Run section 8 and record the results in this folder. No product code.
2. **Browser service, off by default.** Finds an installed browser, starts it on the app's own data folder without focus, stops it, reports its state. Tested by killing the process.
3. **Sign-in step.** Setup and Settings open the dedicated window for the person to sign in and show whether LinkedIn is signed in there.
4. **Reading tools.** The `browser` step handler with open, read page and read field. Reading tasks may open any address (owner's decision, below).
5. **Move the read tasks one at a time**, each behind a setting, each with the section 2.2 row as its test, on both assistants: form capture (row 4), listing download (3), hiring contact (6), outreach search and reply monitor (7, 9), portraits (8).
6. **Acting tools.** Set one field, click one control, attach one approved file, with the app's refusals.
7. **Move form fill** (row 5), then the take-over click and notices (rows 11, 13).
8. **Move approved sends** (row 10) last, with the checkpoint unchanged.
9. **Move job search** into a workflow task (rows 1, 2).
   - Before or with this piece: let postings be saved from any source (see "Decided by the owner"), by removing the LinkedIn-only checks.
10. **Remove the old paths.** Chrome tools from the Claude worker and its guard, `cua_repl` and the pinned-tab rules from the Codex turn, `fileAccess`. Lower the baselines the removal allows.

## 10. What this study did not settle

- Whether the window can be kept from ever coming forward on current macOS (section 8, steps 1 to 3).
- Whether LinkedIn serves a browser that is honestly automated (step 10).
- Whether step calls are fast enough on both assistants (step 8).
- The exact Keychain prompt wording for cookie copying; not pursued, because that option is ruled out.
- Several quotes from support.claude.com, anthropic.com and openai.com policy pages were read through a summarising fetch. Check the wording on the page before quoting them elsewhere.

## 11. Decisions for the owner

1. **LinkedIn prohibits this kind of automation whichever browser is used. Continue with LinkedIn automation?** Recommended: decide this first and knowingly. If yes, keep reads modest, keep the caps and the yes-before-send, and stop at the first restriction notice. If no, the background browser is still worth building for application forms alone.
2. **Sign in once in the dedicated browser, rather than import or copy the session?** Recommended: yes. Never copy cookies.
3. **A real hidden window rather than headless?** Recommended: yes, for LinkedIn and for forms, so nothing is disguised and the person can take over the same page.
4. **Use an installed browser rather than bundle one?** Recommended: yes. Chrome first, since Playwright supports it by name; Brave if the Mac test passes.
5. **App-answered step tools rather than a general browser MCP server?** Recommended: yes. Keep the MCP server as the fallback if step calls are too slow.
6. **If LinkedIn refuses the dedicated browser, fall back to today's method for LinkedIn only?** Recommended: yes, and say so in the app. Never mask the browser to get past it.
7. **Move job search out of the main thread into a workflow task?** Recommended: yes; otherwise the search stays in the everyday browser.
8. **Keep one browser task at a time?** Recommended: yes, until the two-worker test passes, and for LinkedIn after that too.
9. **Is Job Applier commercial?** OpenAI's statement on app-server sign-in [doc S11] applies today already. Recommended: raise it with OpenAI before wider release.

### Decided by the owner after reading

- **Reading tasks may navigate freely**, across any job board or site they need, with no list of allowed sites. Tasks that act (form fill, approved sends) stay bound to the approved page, because "nothing is sent or submitted without the person's yes" is a product rule, not a security setting.
- What this relies on: the assistants' own resistance to instructions hidden in pages. The site checks that the desktop apps apply to their own browsers do not cover this one, because the browser is Job Applier's and the assistant only sees tool calls. Anthropic describes its checks for its built-in browser and Claude in Chrome [doc S1, S6]; OpenAI says its browser site policies "do not apply" outside its own browser path [doc S12]. That they do not extend to a browser the app drives is inference.
- **Postings may come from any source the agent finds**: any job board, an employer's own careers page, or anywhere else. The background browser needs nothing extra for this. The app does, because a posting is tied to LinkedIn in these places today:
  - A captured posting's address must match LinkedIn's job URL, and its ID is the number in that address [code `packages/functions/src/job-applier/scout.schemas.ts`, `job-applier/scout.ts`].
  - A capture is refused unless its text starts with LinkedIn's "About the job" heading [code `job-applier/scout.ts`].
  - Stored job IDs must be numeric, "Use the numeric LinkedIn job ID" [code `job-applier/storage.ts`].
  - A job with no address is given a LinkedIn one built from its ID, and a listing download builds its address the same way [code `job-applier/tracker.ts`, `job-applier/download.ts`].
  - The saved page is headed "LinkedIn Jobs", and the download prompt and the search skill name LinkedIn only [code `job-applier/scout.ts`, `job-applier/download.ts`, `SKILL.md`].
  - The tracker table is described as "One editable record per LinkedIn job" [code `db/sqlite/0013-job-applier-tracker.sql`].
- **The only test for a captured listing is its shape and content** (owner's decision): it has an address, a title, an employer and a description. Where it came from is not checked. Leads may come from Google, job boards, employer sites or anywhere else.
- What that change needs [inference]: remove the LinkedIn address and "About the job" checks listed above, and let a posting's ID be something other than a LinkedIn number, with existing LinkedIn IDs kept as they are. Nothing else is added. Outreach stays on LinkedIn, since it is LinkedIn messaging.

## Sources

Anthropic

- S1 https://claude.com/docs/cowork/built-in-browser
- S2 https://support.claude.com/en/articles/16607400-use-the-built-in-browser-in-claude-cowork
- S3 https://claude.com/docs/third-party/claude-desktop/browser
- S4 https://support.claude.com/en/articles/12012173-get-started-with-claude-in-chrome
- S5 https://code.claude.com/docs/en/chrome
- S6 https://support.claude.com/en/articles/12902428-use-claude-in-chrome-safely
- S7 https://code.claude.com/docs/en/desktop
- S8 https://support.claude.com/en/articles/14128542-let-claude-use-your-computer-in-cowork and, for the cloud browser, https://support.claude.com/en/articles/18442783
- S42 https://claude.com/docs/plugins/platform-support
- S43 https://www.anthropic.com/legal/consumer-terms and https://www.anthropic.com/legal/aup

OpenAI

- S9 https://learn.chatgpt.com/docs/browser.md
- S10 https://help.openai.com/en/articles/20001277-using-the-built-in-browser-in-the-chatgpt-desktop-app
- S11 https://learn.chatgpt.com/docs/app-server.md
- S12 https://learn.chatgpt.com/docs/enterprise/chatgpt-work-local-security.md
- S13 https://learn.chatgpt.com/docs/chrome-extension.md
- S14b https://learn.chatgpt.com/docs/computer-use.md
- S15 https://help.openai.com/en/articles/11752874-chatgpt-agent
- S16 https://help.openai.com/en/articles/12628199-chatgpt-atlas-browser
- S17 https://learn.chatgpt.com/docs/extend/mcp.md

Browser automation

- S14, S18 https://playwright.dev/docs/api/class-browsertype
- S19 https://chromedevtools.github.io/devtools-protocol/tot/Target/ , https://chromedevtools.github.io/devtools-protocol/tot/DOM/ , https://chromedevtools.github.io/devtools-protocol/tot/Page/ , https://chromedevtools.github.io/devtools-protocol/tot/Browser/
- S20 https://playwright.dev/docs/input and https://playwright.dev/docs/downloads
- S21 https://developer.chrome.com/blog/remote-debugging-port
- S22 https://github.com/microsoft/playwright/pull/41282 and https://github.com/microsoft/playwright/issues/4822
- S23 https://keith.github.io/xcode-man-pages/open.1.html (a mirror of the macOS manual page)
- S24 https://developer.chrome.com/docs/chromium/headless and https://developer.chrome.com/blog/chrome-headless-shell
- S25 https://chromium.googlesource.com/chromium/src/+/main/components/embedder_support/user_agent_utils.cc
- S26 https://github.com/microsoft/playwright-mcp/blob/main/README.md
- S27 https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/main/docs/configuration.md and https://developer.chrome.com/blog/chrome-devtools-mcp-debug-your-browser-session
- S36 https://chromium.googlesource.com/chromium/src/+/main/components/os_crypt/common/keychain_password_mac.mm
- S37 https://security.googleblog.com/2024/07/improving-security-of-chrome-cookies-on.html
- S38 https://security.googleblog.com/2026/04/protecting-cookies-with-device-bound.html
- S44 https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json
- S45 https://developer.chrome.com/blog/chrome-for-testing
- S46 https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution and https://developer.apple.com/documentation/xcode/creating-distribution-signed-code-for-the-mac

Tauri and WebKit

- S28 https://v2.tauri.app/reference/webview-versions/
- S28b https://docs.rs/tauri/latest/tauri/webview/struct.WebviewWindowBuilder.html
- S28c https://v2.tauri.app/reference/javascript/api/namespacewebview/
- S28d https://v2.tauri.app/develop/tests/webdriver/
- S28e https://developer.apple.com/documentation/webkit/wkuidelegate/webview(_:runopenpanelwith:initiatedbyframe:completionhandler:)
- S28f https://developers.google.com/identity/protocols/oauth2/policies

LinkedIn

- S29 https://www.linkedin.com/legal/user-agreement
- S30 https://www.linkedin.com/help/linkedin/answer/a1341387
- S31 https://www.linkedin.com/help/linkedin/answer/a1340567
- S32 https://www.linkedin.com/help/linkedin/answer/a1340522
- S33 https://www.linkedin.com/help/linkedin/answer/a1339220
- S34 https://www.linkedin.com/help/linkedin/answer/a1375117
- S35 https://www.linkedin.com/help/linkedin/answer/a1342354
- S39 https://www.linkedin.com/help/linkedin/answer/a551012
- S40 https://www.linkedin.com/help/linkedin/answer/a1339215
- S41 https://learn.microsoft.com/en-us/linkedin/shared/integrations/communications/messages and https://learn.microsoft.com/en-us/linkedin/shared/authentication/getting-access
