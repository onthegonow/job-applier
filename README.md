# Job Applier

A local Pikku app for finding jobs, reviewing US and EU résumé drafts, composing cited cover letters and preparing applications. Codex operates the browser and the connected Google Sheet on demand. No background agent submits jobs.

[Frontend rules and agent instructions](AGENTS.md#frontend-rules)

On a new copy the app and its assistant ask for a main résumé and for the role types and locations to search. [Setup](INBOX-WORKFLOW.md#set-up-a-new-person) says how. See [first-run Lead thread setup](INBOX-WORKFLOW.md#designate-the-job-applier-lead) to connect recruiting and workflow alerts. For a standalone install use `bun lead.mjs` with the server’s JOB_APPLIER_ROOT and JOB_APPLIER_API.

## Run locally

Use Bun 1.5 or later and a current Node 24 installation. The existing private checkout contains the configured workspace. A code-only checkout needs the private inputs described in [the plan](PLAN.md) to display real jobs or résumés.

### Work on the app with hot reload

After `bun install --frozen-lockfile`, two commands run the app with hot reload beside any other copy. They need no `.env` or database setup, never use ports 7104 and 3000, and print the address when the app is ready. The address is also in `.pikku-runtime/dev-live.url` or `dev-copy.url` while the server runs. Each checkout runs one dev server at a time, so give every branch its own worktree.

```sh
bun run dev:copy   # a private preview copy: sending, form filling and syncing are off
bun run dev:copy --onboarding   # a new person's empty app, for testing setup with a throwaway chat
bun run dev:live   # the installed app's own data: everything is on
bun run dev:deploy   # loads the branch of this worktree into the running dev:live, on the newest main
```

- `dev:copy` picks free ports. It makes its copy once, with `preview:data`, from the installed app's data and keeps it in `~/Library/Caches/job-applier-dev/<worktree>`. Add `--fresh` to copy again, or `--from <folder>` to copy another data folder or checkout.
- `dev:copy --onboarding` copies nothing. It starts setup from the beginning in an empty folder of its own, and prints the command that starts a Claude chat whose plugin talks to that folder's app only. It is not a preview, because a preview refuses the plugin: whatever you connect or approve in that chat is real. The installed app, its main thread and the installed plugin stay as they are. The details are also in `.pikku-runtime/dev-onboarding.json` while it runs. Afterwards end the chat, stop the server and run `bun run dev:copy --onboarding --done`, which removes the folder and the chat's place as main thread.
- `dev:live` opens the data in `~/Library/Application Support/Job Applier/Data`, on port 7204 when it is free. Quit the installed app first: only one server can hold the data, and the second one refuses to start. Before the first start of each day, and before a migration, it saves a copy of `pikku.db` in the data folder's `backups`. To copy the database yourself, use `sqlite3 pikku.db "vacuum into 'copy.db'"`: the newest changes can still be in `pikku.db-wal` beside it, so the file alone may miss them. Pending migrations are then applied, which leaves the installed app older than its data until you update it. `--data <folder>` uses another folder of the same shape.
- `dev:deploy` moves the checkout that runs `dev:live` to the newest `main`: `../ja-live`, or `--checkout <path>`. It refuses a checkout that is on a branch, has local changes or has commits of its own. The pages stay up: a change to functions, `pikku.config.json` or migrations restarts only the API server. A migration is applied while that is stopped, after the usual safety copy. If it fails, the API server stays stopped and `dev:deploy` names the safety copy. Only new dependencies restart everything, and `dev:live` then stops before the files change. If the new code does not start, the older code comes back, unless a migration was applied: older code cannot run on that data.
- After a change to functions, open pages load again in full once the new API answers, because they keep answers of the old one. A page with unsaved changes does so when they are saved.
- `dev:live` looks at `main` every 30 seconds and brings new commits in by itself, through the same `dev:deploy`. It waits while a page has unsaved changes, and before an API restart until no step runs. It never applies a migration or installs dependencies by itself: it prints one line, and that commit and all after it wait for `bun run dev:deploy`. A commit that does not start is taken back and not tried again. `dev:copy` does none of this.
- In the worktree of a branch, `dev:deploy` also loads what is committed on that branch. Several branches can be loaded at once, on top of the newest `main`, and each leaves by itself once `main` has its content, also after a rebase. When two conflict, nothing changes and it names them. `--unload <branch>` takes one out. Before the app moves, the type check runs on the combined code, in 4 to 7 seconds. Doubled names, broken imports and syntax errors are refused with the file and the reason, and a branch that still has older copies of commits on `main` is told to rebase. This holds for new commits of `main` too. Afterwards the API itself says which commit it started on. An applied migration can be neither changed nor taken out.

| You change                                                                  | What happens                                                                                           |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Pages, components, styles, translations                                     | The browser updates at once (Vite)                                                                     |
| The inside of a function, or a helper                                       | The API server restarts by itself, in about 4 seconds                                                  |
| A new function, route, schema, workflow or email                            | Pikku generates, then the server restarts, in about 20 seconds                                         |
| A migration in `db/sqlite`                                                  | `dev:copy` applies it and restarts the API server. `dev:live` waits for `dev:deploy` or its next start |
| `apps/app/vite.config.ts`                                                   | Vite restarts itself, in about 2 seconds                                                               |
| `pikku.config.json`                                                         | `dev:deploy` restarts the API server. After an edit by hand, save a function too                       |
| Dependencies, in `package.json` or `bun.lock`                               | `dev:deploy` restarts everything. After an edit by hand, stop the command and run it again             |
| `scripts` or the description in a `package.json`, `scripts/preview-data.ts` | Nothing                                                                                                |
| `scripts/dev-data.ts`                                                       | The running command keeps its old code until its next start                                            |

A restart cuts off background work that is running, as quitting the app does. A question to the assistant goes on by itself about a minute later, and a run that was cut off too often is started again within another minute. A message, a form or anything else with an outside effect is never repeated: it ends as uncertain.

#### In the Mac window

`bun run dev:app` builds **Job Applier Dev**, a separate Mac app that shows the running `dev:live` in the real window, with the menu-bar icon, notifications, links and downloads. It prints where the app is; drag it to Applications. Page and server edits show in it without building it again. Only a change in `apps/app/src-tauri` or the recovery page needs a new build.

- It has no server and opens no data folder. Quitting it leaves `dev:live` running.
- Without `dev:live` it says so, and opens the page by itself once the server answers. All of this happens in the same window, which never moves or comes to the front for it.
- A page that shows nothing for 8 seconds while the server answers is loaded again. A page that shows something is never reloaded by the window. **View > Reload** (Cmd-R) does it by hand.
- It opens where it was: position, size and display are kept across a quit and a new build. If that display is gone, it opens on the main one.
- Job Applier RC shows the same pages on its own server and data while `dev:live` runs. See [Mac release](docs/mac-release.md#see-page-changes-in-the-release-candidate-at-once).
- It looks at port 7204. If `dev:live` had to take another port, start the app with `JOB_APPLIER_PORT` set to that one. The window is then titled “Test copy, port … (not your data)”.

### Onboarding simulation

Run this after a change to onboarding, in place of setting up a new person by hand. Invented people answer what the app's own guide asks, and a scripted assistant makes the calls that the plugin makes.

```sh
bun --no-env-file test --preload ./packages/functions/test/lib/fixtures/unit-setup.ts ./packages/functions/test/job-applier/onboarding-sim.test.ts   # everyone with both assistants, in 2 seconds
bun run onboarding:sim   # everyone against a real, empty app, with a transcript, in about a minute each
bun run onboarding:sim --persona nurse --assistant codex
bun run onboarding:sim --persona nurse --app http://127.0.0.1:7304/api   # a release candidate that is running and empty
```

- The run follows the guide that `readOnboarding` returns. A changed order needs nothing. A new question, a new tool or a missing answer stops the run and is quoted. Then add the topic in `packages/functions/test/lib/onboarding-driver.ts` and an answer for each person. A new question is found by the word “ask” or “offer”, or a question mark.
- It checks what happens, not how a real model words it. Both answers that need a model, the reading of the résumé and the search ideas, are scripted.
- The command starts `dev:copy --onboarding` with a temporary home folder and removes both afterwards. Stop any dev server of this checkout first. That app sees only Claude, so `--assistant codex` chooses a ChatGPT main thread there while Claude's tasks are the ones answered. The test covers ChatGPT as the assistant that answers.
- `--app` takes a release candidate or a running `dev:copy --onboarding`, and leaves the app set up. It refuses the real data, ports 7204 and 7205, and an app where setup was started or finished or a main thread was chosen. To empty a release candidate again, see [Mac releases](docs/mac-release.md).
- To add a person, put their résumé in `packages/functions/test/lib/fixtures/onboarding` as a `.md` file and add an entry to `personas.ts` there: files, answers, what a model would read in the résumé, and what should be saved. Everything must be invented: no real name, employer, address or link.

### Set up a checkout with its own data

```sh
bun install --frozen-lockfile
# Once per installation, store a private signing key in the ignored environment file.
(umask 077; grep -qs "^PIKKU_CONTENT_SIGNING_KEY=" .env || printf "\nPIKKU_CONTENT_SIGNING_KEY=%s\n" "$(openssl rand -base64 32)" >> .env)
bunx --bun pikku bootstrap
bunx --bun pikku all
bunx --bun pikku db generate
bunx --bun pikku db migrate
bun run dev
```

Open [the editor](http://127.0.0.1:7104/app). Keep the UI and backend on loopback. Vite proxies /api to the local Pikku API on port 3000. Use the [discovery skill](SKILL.md) for discovery. To queue a role, check **Start application** in the tracker, then ask Codex to prepare checked applications using [Job Applier](job-applier/SKILL.md).

- [Local storage and optional sharing](SHEETS.md) explains the five imported grids, SQLite records and private files. Tracker combines imported opportunities with downloaded listings. Star a LinkedIn lead to prioritize it and download its HTML through the browser. Unstar and star again to retry a failed download. **Archive** hides a row and keeps it available for deduplication. Click a title to resume work. Check off résumé, submission form and LinkedIn outreach in any order. Only forms with a cover letter field add a fourth required step.
- **Job boards** displays a directory of job sites that ships with the app. **Columns** controls which fields are visible. Opportunities and job boards each remember their own choices. The source of a job is derived from the download source or listing domain.
- Job Applier archives its background Codex threads when a turn ends, including errors and cancellations. A later action reopens the saved job thread and archives it again afterward.
- **Save and fill out** approves the displayed answers for the current page and queues a local request. Copy that request to Codex to use the signed-in Brave tab. Final submission and sending remain manual. Document autosaves preserve edits. **Check résumé against requirements**, later **Reanalyze**, requests assessment of a specific revision.
- **Human checks.** The form filler starts in Job Applier's own background browser. A check that clears by itself while it waits is fine. The agent never solves a check, clicks in it, ticks an "I am human" box or gets around it, and the browser is not disguised. Only if the check stays, or the site refuses the background browser because of it, the workflow moves the same application to your own browser, such as Brave, and fills it in again from the start with the same approved answers and files. Nothing else moves a form that was begun. If the check stops the form there too, the tab stays open and the app asks you to do the check in it, then to choose **Go on**. It also waits if that browser is not open or not connected. If the form may already have been sent, there is no second try: you check the application first.
- **Role stats** groups saved opportunities by the role types in the saved job search and by market, including the SF Bay Area and London area. Role and location filters apply to the entire dashboard. Pay ranges use the median of each endpoint within the same currency, market, role, pay type and level. The sample size counts postings. An ad with multiple levels only counts once in the pay disclosure rate. Weekly posting dates are estimated from entry date and age at capture, using 30 days per month. Missing ages are excluded. Interviews, offers and rejections count as responses alongside recorded replies.
- In Résumé and Cover letter, a job opens with its saved posting on the left and the document on the right. **Hide job description** closes the posting, and the page remembers the layout you choose for that job. The source link opens the original.
- Drag the grip on a requirement or focus it and use arrow keys, Home or End. Both editors share the saved order for that job. **Outline** in the cover letter editor uses the first two priorities. Save changes for the current job or edit the reusable default.
- **Generate** runs one writer followed by one independent reviewer who edits and cites the result. Résumé suggestions stay in Review changes until you accept them individually. Regenerating suggestions leaves the saved résumé untouched. A finished cover letter goes straight into the editor: as the draft when there is no text yet, otherwise as suggestions on your text. Exporting or submitting a document approves its lines for later applications. Read the [drafting and review guide](PLAN.md#generating-a-résumé-or-cover-letter) for details.
- Requirements open by default in both editors. Choose **B · Left** for a scrolling pane beside the documents or **A · Top** for the full-width table. Both editors share the browser’s saved preference. Desktop starts on the left. Windows narrower than 1024 px use the top layout. Use the far-right chevron to collapse or reopen requirements.
- Select a requirement to see its saved highlights and assessment evidence outside the table. The posting scrolls to the matching wording and the document shows the corresponding passages. Select the same row again or press Escape to close the evidence.
- Click the highlighter beside a requirement, select as many separate passages as needed in the document, then press Escape. Use the × beside a passage to remove it. **Reanalyze** asks Codex to check those passages first on the next run. Highlights are private annotations and stay out of exports.
- Choose **Edit main résumés** to edit **US main** or **EU main**. With an opportunity selected, the first saved change creates a copy labeled by region and company. Job IDs keep different roles separate. Compare the copy against its main using either dropdown. Application PDFs retain their standard regional filenames.
- The A/B editor and cover letter use the same job. The assistant reads a job’s requirements from its saved description once you make a résumé or letter for it, and then checks the résumé against them. **Extract requirements** starts that for any other job. A résumé or letter that you generate waits for them, and says so if it had to use an estimate. Until then both pages show an estimate and say so. A requirement is “Not checked yet” until you have the document checked against it. Scores are review aids. Preview a PDF before approving it.
- Workflows displays identifiers, steps, retry attempts, errors and approval state. Reopen a run by ID after a restart. Checksums bind review to an exact document. A local review never submits an application. Browser entry, submission, and outreach each require instructions from the user.
- Optional direct API settings are in .env.example. They are unnecessary for the Codex connector path. Keep real credentials out of Git. The Vite and CSS parser minimums in package.json also cover transitive dependencies.

Each app table uses TanStack Table for sorting, search and per-column filtering. Open **Forms** to edit question wording and answers, review revision history, and follow the job title back to the saved posting.

## Standalone build

After local setup, build the app and package it. On macOS, PDFs use the WebKit and PDF tools built into the system, so nothing else is needed; `bun run test:mac-pdf` checks both kinds against the built server. On Linux, keep the unpacked `pdf-renderer` directory beside the executable. Résumé printing uses an installed Chromium browser. Set `PRINT_CHROMIUM` to its absolute executable path if automatic detection fails.

```sh
bun run build
bun run package:standalone
```

Extract `.deploy/standalone/root-dist.zip` and run the following from the extracted `root-dist` directory. CI builds for Linux. Build locally for macOS. Set `BETTER_AUTH_SECRET` to a persistent random secret of at least 32 bytes before starting.

```sh
export HOST=127.0.0.1 PORT=7104
export FRONTEND_URL="http://$HOST:$PORT"
export JOB_APPLIER_ROOT="$HOME/.job-applier" PIKKU_DATA_DIR="$HOME/.job-applier/db"
mkdir -p "$JOB_APPLIER_ROOT" "$PIKKU_DATA_DIR"
./root db migrate
./root
```

Open [Job Applier](http://127.0.0.1:7104/app). The executable serves the frontend and API on one port. Stop the dev server first or choose a free port and set `FRONTEND_URL` to match it. The default paths above start with empty data. For existing data, use the directory containing `local/` and `outputs/` as `JOB_APPLIER_ROOT` and the existing Pikku data directory as `PIKKU_DATA_DIR`. The standalone API uses `/editor/tracker` in place of the development proxy’s `/api/editor/tracker`. Better Auth keeps `/api/auth/*` in both modes.

## Mac app

On an Apple silicon Mac with Rust installed in `~/.cargo`, build an unsigned app. For a signed DMG that someone else can install, see [Mac release](docs/mac-release.md).

```sh
bun install --frozen-lockfile
bunx --bun pikku bootstrap
bun run package:mac
open "apps/app/src-tauri/target/release/bundle/macos/Job Applier.app"
```

The app runs its own copy of the server on a free loopback port, applies the database migrations first and keeps its data in `~/Library/Application Support/Job Applier/Data`, which it makes on first launch. Closing the window leaves the menu-bar icon and the server running. Quitting stops both.

To point it at another copy of your data, set any of `JOB_APPLIER_ROOT`, `PIKKU_DATA_DIR`, `PIKKU_DATABASE_FILE`, `JOB_APPLIER_PREVIEW` and `JOB_APPLIER_PORT` in its environment. An app opened from Finder has none of these, so put them in `~/Library/Application Support/Job Applier/launch.json` instead. The environment replaces the whole file when it sets any of them, and starts a separate app even if Job Applier is already open.

```json
{
  "JOB_APPLIER_ROOT": "/Users/you/job-applier-copy",
  "PIKKU_DATA_DIR": "/Users/you/job-applier-copy/db"
}
```

Set both folder keys or neither. With them set, the database (`pikku.db` in the data folder, or `PIKKU_DATABASE_FILE`) must already exist. The app does not start when a named folder or database is missing, or when any of them is inside a checkout or worktree of this repository, following symlinks. Keep the copy outside, without its `.git`. `server.log` in the data folder records what the server printed.

`bun test scripts/mac-app.test.ts` checks a built app. To also launch it with temporary data and no window, build a debug bundle with `(cd apps/app && bunx tauri build --debug --bundles app)` and set `JOB_APPLIER_APP_LAUNCH=1` and `JOB_APPLIER_APP` to its path.

## Releases and updates

The Mac app updates itself. It checks the update server on launch, every six hours and when you choose **Check now**, downloads a new version in the background and checks its signature. Nothing installs or restarts until you choose **Quit and install**. It then lets running steps finish, checks the signature again, swaps the whole app and starts again. Before a new version changes the database, it saves a copy in `backups` in the data folder and keeps the last two. Versions only move forward. **Remind me tomorrow** hides that version for 24 hours. A browser tab shows that a version is available, but only the app can install it. A preview copy and a development run never check. When the server cannot start, the window still offers **Try again**, **Check now** and **Report a bug**.

[Releasing the Mac app](docs/mac-release.md) has the owner's steps. `bun run test:update` updates a separate test app and breaks each step on the way.

The packages below are for running the server without the Mac app. They do not update themselves.

Download the ZIP for your platform and compare its SHA-256 digest with the release’s `SHA256SUMS`. Extract the ZIP into a new directory. Finish editing, stop the old server and back up both data directories. Keep the existing environment settings, including the same `BETTER_AUTH_SECRET`, `JOB_APPLIER_ROOT` and `PIKKU_DATA_DIR`. Run `./root db migrate` followed by `./root` from the new `root-dist` directory. Keep the previous executable and backup until you have verified your data.

To prepare a release, update the version in the root `package.json` and commit it. The **Release** workflow’s manual run takes a matching tag such as `v0.0.1` and tests Linux x64 and macOS Apple Silicon packages without publishing. Pushing a matching stable version tag publishes both tested ZIPs and checksums to GitHub Releases once both builds pass.

## Verify

`bun run verify` is the check before a push. It compares your work with `origin/main`, then generates, builds, type-checks, lints, checks formatting and runs only the tests the change affects. GitHub runs the whole suite.

```sh
bun run verify
bun run test
bunx --bun pikku i18n list
bunx --bun pikku validate
bun audit
```
