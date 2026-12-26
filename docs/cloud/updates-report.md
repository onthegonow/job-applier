# Automatic updates: report

Branch `claude/awesome-turing-l6xry8`, from `feat/apply-app` at `4878a22`. Nothing here has run on a Mac.

## What was built

| Task | Result |
|---|---|
| U0 | `.github/workflows/build-mac.yml`, “Build Mac app”. Started by hand only. Compiles the unsigned app and uploads a ZIP with a manifest (commit, version, checksum). Never started. The other workflows are unchanged |
| U1 | `package.json` holds the only version. Tests compare the Tauri config, the server's `version` and, in a built app, the bundle's |
| U2 | `src-tauri/src/prepare.rs`: the shell saves a copy, then migrates, before each server start that needs it. Keeps two copies. The plan named `lifecycle.ts`; the server cannot do this because it opens the database first |
| U3 | `functions/app/{pause,updates}.function.ts`, `job-applier/pause.ts`, `middleware/pause.middleware.ts` |
| U4 | `scripts/update-trial.ts`. Not run |
| U5 | `src-tauri/src/{update,host,location,invite,window,server}.rs`, `capabilities/update.json` |
| U6 | `AppUpdates.tsx` and `UpdatePanel.tsx`, and a page inside the app (`src/recovery`) that needs no server |
| U7 | `release/gate`, `scripts/{release-mac,release-promote,invite}.ts`, `docs/mac-release.md` |
| U8 | `scripts/update-e2e.test.ts` |
| U9 | Steps only, in `docs/mac-release.md` |
| U10 | `job-applier/report-bug/SKILL.md` and `functions/app/bug-report.function.ts`. They make a draft. Sending is left out |

The old `gh` check, its function, its test and `latestRelease()` are gone.

### How an update runs now

1. The shell asks for a newer version on launch, every six hours and on **Check now**.
2. **Install and restart** holds back new work and waits for running steps and unsaved edits, for up to 10 minutes.
3. It downloads and checks the signature. Then it waits again, because work may have started if the hold lapsed.
4. It asks the server to end with SIGTERM and waits 30 seconds. It never kills it. If the server stays, the update is given up, and the server starts again once it has ended.
5. It swaps the whole app and opens it again. If the swap fails, the old server starts again.
6. The new app saves a copy of the database, migrates it and starts the server.

`Host` in `src-tauri/src/host.rs` is the seam for the background service: `hold`, `release`, `stop`, `start`.

## Left out

| Left out | Why |
|---|---|
| Background service, menu-bar item, first-run notice | Belongs to the Mac work |
| Pause button | The Mac work owns that screen. `/editor/pause` and `/editor/pause/set` are ready for it |
| Sending bug reports | Needs a mailbox and a mail connector |
| **Reload** in a browser tab after an update | The app picks a new port at each start, so an old tab cannot find it. It needs the fixed port from the Mac work |
| Going back a version | You ruled it out |

## Decisions I made

- **Pause has two parts.** Yours is a stored row. The update's is a Pikku lease of five minutes that the shell renews, so an app that dies cannot leave work paused for good.
- **Pikku's feature flags were not used for Pause.** On this host they let work through when they cannot be read, and a held step uses up its only attempt.
- **Paused steps are held before they start,** so a step with `retries: 0` keeps its attempt. Undo steps are not held.
- **A task already offered to an assistant can time out during a long pause.** It then follows its normal timeout.
- **The address `updates.benpollack.tech` is my choice.** Change it before the first release. Installed copies only ask the address they were built with.
- **The gate has one extra address, `/v1/invite`.** Tauri reports a refused code and “no update” in the same way, and people need to know which it is.
- **Downloads must come from the gate's own address, and redirects are not followed.** So the invite code goes nowhere else.
- **“Download by hand” opens a page whose address holds the code,** so it is in that browser's history.
- **A release is checked with the key that the current version's copies trust.** That makes changing the key possible later.
- **On a normal Quit the server is still killed after 3 seconds,** as before. Only updates never force it.

## Mac test steps, in order

You do not need to quit your tracker. No test uses port 7104.

1. Install the tools:

   ```bash
   bun install --frozen-lockfile && bunx --bun pikku bootstrap && bunx --bun pikku db codegen && bun run build
   ```

2. Test the shell:

   ```bash
   (cd apps/app/src-tauri && cargo test --lib)
   ```

3. Run the whole update test. The first build takes a while. It prints a folder that later runs can reuse:

   ```bash
   bun run test:update
   ```

   All 16 tests must pass, except the one that is for Linux only. **This is the most important step:** it is the first real swap, restart and migration.
4. Build the app the usual way and check it. Set `JOB_APPLIER_APP` to its path:

   ```bash
   bun run package:mac
   ```

   ```bash
   JOB_APPLIER_APP="<path to the app>" bun test scripts/mac-app.test.ts
   ```

5. Open that build with temporary data (`JOB_APPLIER_ROOT` and `PIKKU_DATA_DIR`). **App updates** must say that this build cannot update itself yet.
6. Put a text file in place of the temporary `pikku.db` and open it again. The window must offer **Try again**, **Check now** and **Report a bug**. **Report a bug** must open a draft in Mail and send nothing.
7. Choose **Check for updates** in the menu-bar icon while the app works. A small update window must open. Then open the app with `JOB_APPLIER_PREVIEW=1`. It must say that updates are off in a preview.
8. Run the U4 trial when you are ready to allow a login item. It adds and removes its own small app. Copy its answers here:

   ```bash
   bun scripts/update-trial.ts --yes-register "Developer ID Application"
   ```

9. Follow `docs/mac-release.md` for U9. Before the real release, run its `--dry-run`. That is the first time the signed server runs under Apple's hardened runtime. A dry run signs without your certificate, so the real release is the final proof.

## Not verified

- The swap, the restart and the new version's first migration in one go. Linux tests stop at the swap.
- Anything only a Mac has: Keychain, Applications check, disk images, administrator prompt, menu item, Mail draft, WKWebView.
- That a GitHub-built server runs with the two entitlements in `release/server.entitlements`. A local build with libraries that the team did not sign ran with them, and did not run without the second. One lets it load libraries that you did not sign. Making a PDF is not part of the script's check, so make one by hand.
- The separate update window from the menu bar.
- `codesign`, `notarytool`, stapling, the disk image and `release-mac.ts` beyond its unit-tested parts.
- The gate on Cloudflare itself. Its code ran in Bun with a folder as the bucket.
- The GitHub workflow: its minutes, app size and whether the unsigned app signs cleanly.
- The “port held by another program” message, beyond a unit test.
- `docs/mac-release.md` commands.

## Commands and results

Run on Linux with Bun 1.5.0, on a clean checkout of `c6a5c64` unless noted. Two small commits followed: formatting of one file, and `tryServer` without a timer. The affected checks were run again on those.

| Command | Result |
|---|---|
| `bun install --frozen-lockfile` | Pass |
| `bunx --bun pikku bootstrap` | Pass. Fails on Bun 1.4.5, also on the base commit |
| `bun run build` | Pass |
| `bunx --bun pikku db codegen`, `bunx --bun pikku all` | Pass, and no tracked file changed |
| `bunx tsc --noEmit` | Pass |
| `bun run lint` | Pass, with warnings |
| `bun run format:check` | Failed on `pause.function.ts`. Formatted, then passed |
| `(cd apps/app && bun run tsc && bun run lint)` | Pass, with the controls audit |
| `(cd apps/app && bun run build:recovery)` | Pass |
| `pikku i18n list` | Pass, no missing translations |
| `pikku validate` | **Fails: 15 errors.** The base commit fails too. One error comes from this branch: `pause.middleware.ts` imports `WorkflowSuspendedException` from `@pikku/core/workflow`, because `#pikku` does not export it. This branch also adds warnings, mostly English text in a bug report that is meant to stay English |
| `bun test ./test/app` in `packages/functions` | 19 pass |
| Release, version, Pikku-native, provider-boundary and Mac-app tests in `scripts` | 18 pass, 9 skipped because they need a built Mac app |
| `cargo test --lib` | 34 pass |
| `cargo check --tests --target aarch64-apple-darwin` | Pass. This checks types and does not link or run |
| Type check of `scripts/release*`, `release` and the update tests | Pass, with a temporary config, because no `tsconfig.json` covers them |
| `pikku deploy plan`, `hide-build-paths`, `pikku deploy apply` | Pass, with `HOME` set to the checkout's parent |
| `tryServer` on that server | Pass: version, migrate, copy, start |
| The page inside the app, drawn in Chromium in 8 states | No errors. Keyboard focus, invite entry and the email draft checked |
| `scripts/update-e2e.test.ts` | 12 pass, 4 skipped because they need macOS. Both versions were built fresh |

`bun run test:update` on Linux ran under `xvfb-run` and `dbus-run-session`. These passed there, against a real server, the real gate code and the real window program:

- A broken download, a wrong key, a wrong signed version and another download address each install nothing. Work goes on and each message is sent once.
- An invite that is off, no network, a preview copy and unsaved changes.
- A database that cannot be opened: the window still finds the update.
- A server that does not stop is not forced, and starts again after it ends.
- The app and the server killed during the wait: the next message is sent once after restart.
- A swap that fails: the old server comes back.

The live-tracker check found nothing on port 7104 here, so it has only been tried with no tracker running.

## Review

One fresh reviewer had the plan, NOTES.md and the diff, and not my reasoning. It found 12 problems. All were real.

| # | Finding | What was done |
|---|---|---|
| 1 | The signed server could not load its SQLite, vector and PDF libraries, and the release script would not have noticed | Added `disable-library-validation` to the server's entitlements only. The script now migrates, copies and starts the signed server before notarizing. Test added. **The entitlement itself needs a Mac** |
| 2 | Wrong settings blocked every update as “disk too full” | Fixed, with a test |
| 3a | A server that runs but cannot answer the update blocks it | **Left.** If the server cannot say whether a message is being sent, going on could cut it off. After 10 minutes the app offers **Download by hand** |
| 3b | A release with broken pages hid the Install button | The menu-bar item now opens the update screen in its own window, without the server. Not run on a Mac |
| 4 | Work held at the moment Pause was lifted could wait until a restart | Fixed, with a test: every schedule looks again |
| 5 | GitHub shows **Run workflow** only for files on `main` | Added to the guide and the merge notes |
| 6 | Repeated failures could delete the only untouched safety copy | Old copies now go only after a migration succeeds. Test added |
| 7 | The U4 trial did not swap as the updater does | It now uses the same atomic exchange and deletes the old app |
| 8 | Promoting past a key change could strand everyone | `release:promote` refuses. Test added |
| 9 | The stolen-key steps contradicted themselves | Rewritten, with a `--replace-key` option for a lost or stolen key |
| 10 | Pause does not cover what a person starts by hand, such as a sheet sync | Left as is, and the wording now says so |
| 11 | Text typed in one Forms field was not seen as unsaved | One line in `Forms.tsx`. No test |
| 12 | A browser tab does not offer **Reload** after an update | Left out, and listed above |

**A failed migration can leave earlier ones applied.** When a release has two and the second fails, the first stays. No data is lost, and trying again continues from there. The plan's “left as it was” holds for one migration.

## Merge notes

Files on the avoid list:

| File | Change |
|---|---|
| `apps/app/messages/en.json` | Two hunks: eight old `update__` keys removed, one block added at the end |
| `packages/functions/src/job-applier/storage.ts` | One hunk: `latestRelease()` removed |
| `apps/app/src/pages/Forms.tsx` | One line: `usePendingEdit` in `CatalogQuestion` |
| `package.json` | One hunk: six script lines after `package:mac` |
| `.oxlintrc.json` | One hunk: the command-line exception now also covers the release and update scripts |

Other shared files, small hunks:

- `wirings/editor.http.ts`: the old update route removed. New routes are in `wirings/app.http.ts`.
- `functions/assistant/tasks.function.ts`: list, claim and wait give nothing while paused.
- `job-applier/SKILL.md`: one section at the end.
- `src-tauri/src/{server,window,lib,menu,settings}.rs`: larger changes. Expect conflicts if the Mac work changes them too.

**`build-mac.yml` must also reach `main`,** or GitHub shows no **Run workflow** button.

`0033-updates.sql` is the only migration. After merging, run `pikku db codegen` and `pikku all`.

**For the preview branch's source scan.** These files start processes or use the network:

| File | What it does |
|---|---|
| `src-tauri/src/update.rs` | Asks the update server and downloads. Off in a preview |
| `src-tauri/src/host.rs`, `window.rs` | Call the app's own server on this computer |
| `src-tauri/src/prepare.rs`, `server.rs` | Start the app's own server program |
| `scripts/release/{bucket,build}.ts`, `scripts/{release-mac,release-promote,invite}.ts` | Run `gh`, `wrangler`, `codesign` and `notarytool`, by hand only |
| `scripts/update-e2e.test.ts`, `scripts/update-e2e/build.ts`, `scripts/update-trial.ts`, `scripts/mac-app.test.ts` | Tests, by hand only |
| `release/gate/worker.ts` | Runs on Cloudflare, not in the app |

**Pause and the preview:** both stop schedules. The pause middleware is global and does nothing unless paused, so the order of the two does not matter.
