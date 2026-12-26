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
7. Open it with `JOB_APPLIER_PREVIEW=1`. It must say that a preview does not update.
8. Run the U4 trial when you are ready to allow a login item. It adds and removes its own small app. Copy its answers here:

   ```bash
   bun scripts/update-trial.ts --yes-register "Developer ID Application"
   ```

9. Follow `docs/mac-release.md` for U9. Before the real release, run its `--dry-run`. That is the first time the signed server runs under Apple's hardened runtime.

## Not verified

- The swap, the restart and the new version's first migration in one go. Linux tests stop at the swap.
- Anything only a Mac has: Keychain, Applications check, disk images, administrator prompt, menu item, Mail draft, WKWebView.
- That the server runs with only the two entitlements in `release/server.entitlements`.
- `codesign`, `notarytool`, stapling, the disk image and `release-mac.ts` beyond its unit-tested parts.
- The gate on Cloudflare itself. Its code ran in Bun with a folder as the bucket.
- The GitHub workflow: its minutes, app size and whether the unsigned app signs cleanly.
- The “port held by another program” message, beyond a unit test.
- `docs/mac-release.md` commands.

## Commands and results

RESULTS

## Review

REVIEW

## Merge notes

Files on the avoid list:

| File | Change |
|---|---|
| `apps/app/messages/en.json` | Two hunks: eight old `update__` keys removed, one block added at the end |
| `packages/functions/src/job-applier/storage.ts` | One hunk: `latestRelease()` removed |
| `package.json` | One hunk: six script lines after `package:mac` |
| `.oxlintrc.json` | One hunk: the command-line exception now also covers the release and update scripts |

Other shared files, small hunks:

- `wirings/editor.http.ts`: the old update route removed. New routes are in `wirings/app.http.ts`.
- `functions/assistant/tasks.function.ts`: list, claim and wait give nothing while paused.
- `job-applier/SKILL.md`: one section at the end.
- `src-tauri/src/{server,window,lib,menu,settings}.rs`: larger changes. Expect conflicts if the Mac work changes them too.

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
