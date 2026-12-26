# Job Applier: automatic updates

Updated 26 December 2026 with your answers. Nothing has been built, installed or published yet. Tags: **[confirmed]** read in source or official docs today; **[verify]** needs a spike.

## Recommendation

Use **Tauri's updater plugin, replacing the whole app in one swap**, driven from the Rust shell. The background service's program lives inside the `.app`, so window and service update together and can never be on different versions. Downloads are **private and invite-only**. **GitHub Actions compiles; this Mac signs.** Updates **only move forward**: a broken release is fixed by the next one, and there is no "go back".

## Your decisions

| # | Your answer | What we build |
|---|---|---|
| 1, 2 | "can we make this private / invite only?" | Yes. A small gate at an address on your domain checks each person's invite code before it hands over any file |
| 3 | "will github actions save compute?" | Yes. Compiling is the heavy part, so it moves to GitHub. Signing is light and stays here, so your certificate and updater key never leave this Mac |
| 4 | "my password manager is fine" | Second copy of the updater key goes there; you save it yourself |
| 5 | "nah this whole software is 'use at your own risk'" | No forced or "required" updates. A use-at-your-own-risk notice at first run |
| 6 | "no. everything must move on a go-forward basis" and a bug-report skill | No downgrade or restore button. Skill described below |
| 7 | "no need for v1 but def something to build towards" | Prompts stay in their own files with a version number, so they can be delivered separately later |
| 8 | "what is 'fast'??" | It was my name for early test builds: you get each version first, and other people get it once you're happy with it. Now called **Early** and **Everyone**. The invite code decides which one a person gets, so there is no setting to show |

**Bug reports go to** `jobapplier@benpollack.tech`, kept in one setting so it can follow the app name if that changes.

**Still needed from you, not blocking:** that mailbox or alias, working before U10 ships, and a Cloudflare account when U9 is reached.

## How one update works

1. **Find.** The shell asks the invite gate on launch, every 6 hours, and on "Check now". The window, menu-bar item and pinned browser tab show "Version X available". Only the app window can install.
2. **Confirm.** You click Install. Nothing downloads before that.
3. **Drain.** The shell asks the service to pause new work (the Mac plan's stored Pause) and report what is mid-step. If anything is, it shows "Installing when the current step finishes" and waits up to 10 minutes, then asks again.
4. **Download and verify.** The updater downloads the archive and checks its signature against the public key inside the app. Verification cannot be switched off **[confirmed]**.
5. **Stop the service** and wait for its port to be free. If the service is already down, steps 3 and 5 are skipped.
6. **Swap.** The updater exchanges the old `.app` for the new one atomically and restores the old one if the move fails **[confirmed in plugin source]**.
7. **Start the service.** Before serving, it checks for pending migrations; if any, it makes a safety copy, then migrates.
8. **Check.** The shell waits for the service on the same saved port reporting the new version, lifts the pause, and restarts the window. The browser tab shows "Reload".

Steps 7 and 8 live in the service's start-up, not the updater, so dragging a new copy over the old one is protected the same way.

## Running work and approved messages

- A step in progress is never killed for an update. The install waits for it.
- An approved message that is queued stays queued through the update and sends once afterwards.
- A send already in flight finishes first. If the Mac dies mid-send, the Mac plan's Task 4 rule applies: it becomes `uncertain`, never re-sent silently.
- Scheduled work due during the update runs after restart.

## Database: forward only

- Migration uses Pikku's `db migrate` **[confirmed in the installed generator]**. Pikku refuses a migration marked destructive unless given `--allow-destructive`; the app never passes it.
- Forward-only still means **your existing data always carries into the new version**. It is old app versions that are not supported, not old data.
- If a migration fails, the database is left as it was, the service stays stopped, and the window shows Retry, Check for update and Report a bug.
- **The window must be able to find and install an update while the service is down.** Otherwise a bad release could never be fixed.
- Before migrating, the service makes a copy with Pikku's `backup <path>` command and keeps the last two. It is a safety copy for repairing data by hand. The app has no button that restores it.

## The two signing identities

| | Updater key | Apple Developer ID certificate |
|---|---|---|
| Proves | The update came from you | macOS trusts the app |
| Checked by | The installed app | Gatekeeper and notarization |
| Kept | Keychain on this Mac, password-protected; second copy in your password manager | Login Keychain (done); backup still owed (spec A3) |
| If lost | No update reaches installed copies; everyone reinstalls by hand **[confirmed]** | Revoke, issue another, carry on |
| If stolen | With access to the invite gate, someone could push a fake update | Revoke through Apple |

The key can be rotated only while you still hold the old one. Notarization credentials are a third, replaceable item: the Keychain profile `job-applier-notary` from the Mac plan.

## Private downloads

- A Cloudflare Worker in front of a private R2 bucket, at an address on your domain. The free plan covers 100,000 requests a day, 10 GB stored and no charge for downloads **[confirmed 26 December 2026]**.
- Each person gets their own invite code. The gate stores only a hash of it, with the channel (Early or Everyone) and whether it is active.
- The first install uses the person's invite link. On first run they enter the code; the app keeps it in the Keychain and sends it as an `Authorization` header. The updater uses the same header for the check and the download **[confirmed]**.
- The gate answers `204` when there is nothing newer, or `200` with version, notes, URL and signature **[confirmed format]**.
- Turning a code off stops that person's downloads and updates. It does not disable a copy they already have, and an invited person could still pass the installer file to someone else.
- `bun run invite:add <name> --early`, `invite:list` and `invite:off <name>` manage codes. Names stay in a private file on this Mac.
- Versions are plain `x.y.z` from `package.json`, always increasing. Everyone may skip numbers.

## Release steps

1. **GitHub Actions**, in the existing private source repository, started by hand for one commit: run the checks, build the server and shell, and upload the unsigned app with its commit and checksum.
2. **`bun run release:mac <run>` on this Mac:** download that run's app, check the commit and checksum, sign every nested program, notarize, staple, make the update archive **from the stapled app**, sign it with the updater key, and publish it to Early.
3. **`bun run release:promote <version>`** offers the same file to Everyone. No rebuild.

**What changes without a release:** nothing in version one, since altering a file inside a signed app breaks its seal **[confirmed]**. Day-to-day iteration uses dev mode and a local package, which need neither GitHub nor notarization.

## Bug reports by the agent

A skill the operating agent can use, delivered with Providers Task 7:

- The agent collects the app version, macOS version, provider, the failing step, its error code and what the user was trying to do.
- It never includes résumés, letters, transcripts, emails, contacts, employers, file paths with a name in them, or raw logs. A test feeds it all of these and checks that none gets through.
- The user sees the exact email and its recipient, and nothing is sent until they say yes. It goes from their own email account. Without a mail connector it opens a filled-in draft instead.
- One report per error and version, so a repeating fault does not fill your inbox.

## Failure cases

| Case | Behaviour |
|---|---|
| Download interrupted | Nothing installed. Retry starts over; the plugin has no resume and holds the file in memory **[confirmed]** |
| Wrong signature | Refused, old version untouched, plain message |
| Opened from the DMG, a read-only or relocated path | Updates and the background service are off; "Move to Applications" is shown |
| Folder owned by another account | macOS asks for an administrator password **[confirmed]**; you type it |
| Service will not stop | After 30 seconds the update is abandoned, the pause lifted. Never force-killed mid-send |
| Port still held | Wait for the old service; if another program holds it, say so and do not move |
| New service fails its check | Offer Retry, Check for update and Report a bug |
| Invite code missing, wrong or turned off | "This invite no longer works", the app keeps running on its current version |
| Disk too full to back up | Stop before the swap |
| Offline | Quiet "could not check" |
| Power loss mid-update | Next start repeats backup-then-migrate safely |

## Testing on this Mac

A separate **UpdateTest** build: identifier `tech.benpollack.job-applier.updatetest`, its own name, data folder, service label, a throwaway updater key and a fixed test port. It never tries 7104. A local static server on loopback plays the download host, using Tauri's insecure-transport switch in the test config only. A script builds two versions with a synthetic database and one extra migration, installs the first in a temporary folder, and drives every row above, with a fake provider recording sends. It records the live tracker's process and database timestamp before and after, and fails if either changed. Window-owned mode is tested unattended; the background-service path needs your yes once.

## Cost

- **Hosting:** free at this size, on the Cloudflare limits above. The domain and Apple membership are existing fees.
- **GitHub:** private repositories get $12 of usage a month on Free and $18 on Pro. A Mac runner costs $0.062 a minute, so that is about 190 or 290 Mac minutes **[calculated from GitHub's billing page, 26 December 2026]**. With no payment method, builds stop at the limit instead of charging you.
- Build time and app size are unknown until Mac Task 1, so I can't yet say how many releases that covers.

## Approaches considered

1. **Tauri updater, whole-app swap. Recommended.** One signature check, one version, least code.
2. **Sparkle.** Mature and offers smaller downloads, but needs a Swift bridge and a second toolchain.
3. **Small shell plus separately updated server.** Fastest downloads, but breaks the signed bundle, the login item's in-bundle program, and risks version skew.

## Decisions you can strike

- Rust owns updating; the web UI only shows state and one Install button.
- Download starts only after Install is clicked.
- Every published build is notarized, including Early, because Everyone gets the same file.
- Today's `gh`-based check and "open releases page" sheet are removed; a manual download link stays as fallback.
- No usage reporting: you will not see who has updated.
- Pikku has no updater plugin in its supported list **[confirmed]**, so ours is added in `lib.rs` and outside Pikku's markers in `Cargo.toml`, both of which Pikku leaves alone.

## Tasks, in order

| # | Task | Files | Proof | Needs from Mac plan |
|---|---|---|---|---|
| U0 | Compile in GitHub Actions, unsigned | `.github/workflows/build-mac.yml` | The downloaded app matches the commit and checksum and opens after local signing; record minutes used | Task 1; your yes to push |
| U1 | One version everywhere | `scripts/package-*`, `tauri.conf.json` | Test: bundle version = `package.json` = server `version` | Task 1 |
| U2 | Safety copy, then migrate at service start | `src-tauri/src/service.rs`, `lifecycle.ts` | Test: failed migration leaves data identical and the window can still install the next version | Tasks 1, 3 |
| U3 | Drain and resume functions | new `functions/app/update-*.function.ts` | Test: in-flight send blocks; queued message sends exactly once after | Tasks 2, 4 |
| U4 | Spike: swap a running, registered app | none kept | Service returns on the same port, login item still on, Keychain read without a prompt | Tasks 2, 5; your yes |
| U5 | Updater in the shell | `src-tauri/src/update.rs`, `lib.rs`, `Cargo.toml`, `capabilities/update.json` | Rust tests: invite header, location guard, step order, install with the service down | U2 to U4 |
| U6 | Update screen | `AppUpdates.tsx`, `updates.ts`, `updates.function.ts`, `storage.ts`, `en.json` | Controls test; screenshot of each state | U5 |
| U7 | Invite gate, invite commands, release and promote scripts | `release/gate/`, `scripts/{release-mac,release-promote,invite}.ts`, `docs/mac-release.md` | Local gate tests: no code, wrong code, off code, Early, Everyone; dry run with a throwaway key | Task 5 |
| U8 | End-to-end failure matrix | `scripts/update-e2e.test.ts` | Every failure row passes; live tracker untouched | U5 to U7 |
| U9 | Real key, real gate, first Early release, first promotion | none | An installed copy updates from one release to the next | Your steps: Cloudflare, updater key, notarization |
| U10 | Bug-report skill | the app's agent skill files, `functions/app/bug-report.function.ts` | Privacy test above; nothing sent without a yes | Providers Task 7; the mailbox receiving mail |

## What the Mac work should know now

1. Keep the service program inside the `.app`, launched by a path relative to the bundle.
2. Pikku's server does not migrate when it serves, and looks for migrations beside the executable. Ship them under `Contents/Resources` and set `PIKKU_MIGRATIONS_DIR`; Task 1 needs this for first run anyway.
3. Pikku writes `0.1.0` into `tauri.conf.json` once and never updates it.
4. Task 2's "first launch tries 7104" must not apply to test builds.
5. Refuse to register the service when running from a DMG or relocated path.
6. In Task 5, build the update archive after stapling.
7. Give the server an endpoint returning its version, and reuse Pause as the drain.

## Not confirmed

- Whether macOS keeps the login item enabled, and Keychain access silent, after the bundle is swapped (U4).
- How to stop an `SMAppService` agent cleanly without it restarting (U4).
- Whether Tauri's own build-time notarization orders stapling before the update archive; the plan avoids relying on it.
- Pikku's public site has no native-app page; I relied on the installed generator (0.12.40) and its bundled reference.
- App size, build time and GitHub minutes per build (U0).
- That an app compiled unsigned on GitHub signs and notarizes cleanly here (U0).

## Sources

- Tauri updater: https://v2.tauri.app/plugin/updater/
- Updater source (macOS install): https://github.com/tauri-apps/plugins-workspace/blob/v2/plugins/updater/src/updater.rs
- Tauri macOS signing: https://v2.tauri.app/distribute/sign/macos/
- Apple notarization workflow: https://developer.apple.com/documentation/security/customizing-the-notarization-workflow
- Apple SMAppService: https://developer.apple.com/documentation/servicemanagement/smappservice
- Pikku docs: https://pikku.dev/docs
- GitHub Actions billing: https://docs.github.com/en/billing/concepts/product-billing/github-actions
- Cloudflare: https://developers.cloudflare.com/r2/pricing/ and https://developers.cloudflare.com/workers/platform/pricing/
