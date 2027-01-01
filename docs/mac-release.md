# Mac release

There are two ways to make the app:

- **A DMG built on this Mac**, to give to someone directly. See [Build a DMG here](#build-a-dmg-here).
- **A release through the update server**, which installed copies then update from. GitHub compiles it and this Mac signs it. The server itself is described in [The update server](update-server.md). See [Release through the update server](#release-through-the-update-server).

Both sign with `scripts/sign-mac.mjs`, which signs the server first and then the app, with the hardened runtime, and starts the signed server on an empty database.

They differ in one right. `package:dmg` signs the server's two native libraries before compiling them in, so its server only needs `allow-jit` (`scripts/mac-server.entitlements`). GitHub has no certificate, so the libraries in its build are not signed by our team. That server also needs `disable-library-validation` (`release/server.entitlements`), and does not start without it.

## Supported Macs

Apple silicon with macOS 14 or later. The two programs and the two native libraries inside are arm64 only. The window needs macOS 14 as built, the server's Bun runtime needs 13, and the vector library that Pikku adds to SQLite needs 14. `bun test scripts/mac-app.test.ts` reads both facts from the finished app.

An Intel version needs a Bun, SQLite and vector library built for x64. It does not exist yet.

## Build a DMG here

### Before the first build

- Xcode command line tools and Rust in `~/.cargo`.
- A `Developer ID Application` certificate for team `XWW34782F3` in the login keychain. The first signing may ask to use the key: click **Always Allow**.

### Build and sign

```sh
bun install --frozen-lockfile
bunx --bun pikku bootstrap
bun run package:dmg
```

The result is `.deploy/mac/Job-Applier-<version>-arm64.dmg`. The version comes from the root `package.json`. Nothing is sent to Apple except the request for a signing timestamp.

`package:dmg` runs these steps and stops at the first that fails:

1. `scripts/mac-sqlite.mjs` compiles SQLite from the source in the locked `better-sqlite3` development dependency. Pikku would otherwise copy the build Mac's Homebrew library, which only supports the macOS version that Mac runs.
2. `scripts/package-mac.mjs --signed` builds the app. It signs the server's two native libraries before Bun compiles them in, and removes build paths from the server and from Rust.
3. `scripts/sign-mac.mjs app` signs the server, then the app around it, with the hardened runtime and a timestamp. It then starts the signed server on an empty database.
4. `scripts/check-mac-privacy.mjs` fails if the app holds the builder's name, account, email address, home folder or project folder. The certificate name, the bundle identifier and the public addresses in `release/settings.json` are allowed.
5. `hdiutil` makes the DMG with an Applications shortcut, and the DMG is signed.

`bun run package:dmg --no-build` repeats steps 3 to 5. `bun run package:mac` builds an unsigned app for use on this Mac.

The server has one entitlement, `com.apple.security.cs.allow-jit`. Without it the server stops with "bun:ffi requires the JIT". It does not need permission to load other people's libraries, because its own are signed by the same team. The window has no entitlement.

### Check it

```sh
bun test scripts/mac-app.test.ts
JOB_APPLIER_SERVER="apps/app/src-tauri/target/release/bundle/macos/Job Applier.app/Contents/MacOS/pikku-server" bun run test:mac-pdf
```

To open a build without touching real data or the copy of Job Applier you are using, give it an empty home folder and a port. Naming a setting in the environment also makes it a separate app, so it does not hand over to the one already open. `JOB_APPLIER_TEST_WINDOW` places its window without taking the focus.

```sh
home=$(mktemp -d)
env -i PATH=/usr/bin:/bin HOME="$home" CFFIXED_USER_HOME="$home" TMPDIR="$TMPDIR" \
  JOB_APPLIER_PORT=47000 JOB_APPLIER_TEST_WINDOW=-1700,100 \
  "Job Applier.app/Contents/MacOS/job-applier"
```

`HOME` moves the app's data and `CFFIXED_USER_HOME` moves the window's cookies and cache.

### Notarize

Until Apple has notarized the DMG, a Mac that downloads it refuses to open the app. The account owner does this once, with an [app-specific password](https://support.apple.com/102654) that nobody else sees:

```sh
xcrun notarytool store-credentials job-applier-notary --team-id XWW34782F3
```

Then, for each release:

```sh
bun run notarize:mac
```

This uploads the DMG to Apple, waits for the answer and attaches it to the DMG. Without the profile it stops and says so. If Apple refuses, `xcrun notarytool log <submission id> --keychain-profile job-applier-notary` gives the reasons.

## Dev and the release

One Mac can have two apps, and both are called Job Applier:

| | Dev | Release |
|---|---|---|
| Start it with | `bun run dev:live` | The app, `Job Applier` |
| Address | `127.0.0.1:7204`, and 7205 for its API | `127.0.0.1` on a free port |
| Server log | In the terminal | `server.log` in the data folder |
| Identifier | `tech.benpollack.jobapplier.dev`, for the optional window | `tech.benpollack.job-applier` |

Both use `~/Library/Application Support/Job Applier/Data`. Only one server at a time can hold that folder: a second one says so and does not start.

`bun run dev:app` builds **Job Applier Dev**, a window for the running `dev:live`. It holds no server, is signed but not notarized, and never updates itself. See [Run locally](../README.md#in-the-mac-window).

There is no separate app for trying a release. `release:mac` opens the finished app in an empty home folder before it can be published, and [Check it](#check-it) says how to do the same by hand.

The assistants' plugin finds the data folder by itself. A copy such as `dev:copy` names its own in `JOB_APPLIER_ROOT`, and the plugin's answers to the main thread then say that they come from a separate copy.

### After a change to the plugin's version

An open chat needs nothing. When it starts, the app writes the plugin's code to `local/assistant-plugin/live` in its data folder and names it in `assistant-access.json`. The plugin's tools and its waiter load it from there at the next call, in ChatGPT and in Claude. If a tool's input changed and the assistant does not read its tools again, that call tells the person to start a new chat. A chat whose plugin is older than 0.6.11 cannot do this and has to be replaced once.

The installed copies still matter for the skills, agents, hooks and guard. They reach new chats only. A Claude chat on this Mac can load them from two places:

1. The local copy, which the app installs. Open dev's setup screen and connect Claude and ChatGPT again.
2. The copy saved to the owner's claude.ai account (My Uploads). New Claude desktop chats load this one. Save the staged folder `~/Library/Application Support/Job Applier/Data/local/assistant-plugin/claude/job-applier` to the account again, from a Claude chat. The Claude app then takes 10 to 25 minutes to pick it up. Until it has, a new chat has the older skills, agents and hooks, with the app's own tools.

## Release through the update server

GitHub compiles the app without signing it. This Mac signs it, because the keys are here. When GitHub has no free Mac, this Mac compiles it too. The app is built once: the files that were tested are the files that are published. Versions only move forward: a bad release is fixed by the next one.

### Set up once

Do these in order. Only the first half of step 3 has been done: the update server runs, without its name or certificate yet.

#### 1. Allow the signed server to run, and Apple to check it

1. The Developer ID certificate is in your login Keychain. Check that this prints one “Developer ID Application” line:

   ```bash
   security find-identity -v -p codesigning
   ```

2. Save your notarization sign-in as `job-applier-notary`. The command asks for an app-specific password:

   ```bash
   xcrun notarytool store-credentials job-applier-notary
   ```

#### 2. Make the updater key

This key proves to installed apps that an update is yours. **If you lose it, no installed copy can update again and everyone reinstalls by hand.** Make it once.

1. Choose a long password in your password manager. Then make the key in a temporary file. The command asks for the password:

   ```bash
   bunx tauri signer generate -w ~/job-applier-updater.key
   ```

2. Put the key in the Keychain:

   ```bash
   security add-generic-password -s job-applier-updater-key -a updater -w "$(cat ~/job-applier-updater.key)"
   ```

   Then its password. This command asks for it:

   ```bash
   security add-generic-password -s job-applier-updater-password -a updater -w
   ```

3. Save the key and the password in your password manager too.
4. Check the Keychain copy. This must print `same`:

   ```bash
   [ "$(security find-generic-password -s job-applier-updater-key -w)" = "$(cat ~/job-applier-updater.key)" ] && echo same
   ```

5. Copy the text of `~/job-applier-updater.key.pub` over `REPLACE_WITH_THE_UPDATER_PUBLIC_KEY` in `apps/app/src-tauri/tauri.macos.conf.json`. The public key is not a secret. Commit it.
6. Delete both files:

   ```bash
   rm ~/job-applier-updater.key ~/job-applier-updater.key.pub
   ```

Until step 5 is done, the app says “This build cannot update itself yet” and never asks the update server.

#### 3. Finish the update server

The update server is `apps/updates` in this repository. It runs on your own server as `updates.benpollack.tech` and GitHub deploys it on each push to `main`. It is already running there, and the owner token is in your login Keychain. [The update server](update-server.md) says what it is, what was added to the server and how to undo it.

Installed copies only ever ask the address they were built with. To use another, change `release/settings.json`, the endpoint in `tauri.macos.conf.json`, and the name in `apps/updates/deploy/server`, **before the first release**.

1. At Porkbun, add an `A` record for `updates` in `benpollack.tech`, with the answer `46.224.196.252`.
2. When `dig +short updates.benpollack.tech` prints that address, get the certificate and turn on HTTPS:

   ```bash
   apps/updates/deploy/install-server.sh
   ```

#### 4. Make the bug-report address work

The app sends reports to the update server, which keeps them and mails them to the address in `release/settings.json`. Two things are the owner's, before you share the download page:

1. The address must receive mail. On 27 December 2026 `benpollack.tech` had no MX record, so mail to it is not delivered. Turn on mail forwarding for it at Porkbun, then send yourself a message there.
2. The server needs a mail account to send with: one line in its `updates.env`. See [Bug reports](update-server.md#bug-reports).

#### 5. Put the build workflow on `main`

GitHub only shows **Run workflow** for a file that is on the default branch, which is `main`. Merge `.github/workflows/build-mac.yml` there first. Run it on `main` too: a commit that was never pushed to `main` has no CI and Checks, and the build refuses it.

### Each release

1. Raise `version` in `package.json` and merge it. It is the only place a version is written.
2. In a checkout of that commit, with no changes, make the release. It must be on `main`.
   - On GitHub, open Actions, **Build Mac app**, **Run workflow** on `main`. It first confirms that CI and Checks passed for that commit, waits up to five minutes for one that still runs, and otherwise stops before it takes a Mac. It repeats none of their tests: it builds the app, tests the built app and packs it with its checksum. When it has finished, give the run's number from its address:

     ```bash
     bun run release:mac 123456789
     ```

   - When GitHub has no Mac free, build it here. Nothing else changes:

     ```bash
     bun run release:mac --local
     ```

   This publishes nothing. It names a folder in `.deploy/mac` with the update, the disk image and their checksums, and says who built them. While it runs, `bun run verify` and the scenarios of every checkout on this Mac wait before their next heavy step.
3. Open the disk image and try the app, if you want to.
4. Publish exactly those files. Write what changed in a text file first:

   ```bash
   bun run release:publish .deploy/mac/<version>-<commit> --notes notes.txt
   ```

5. Update your own copy through the app, not by hand.

The script offers the version to Early. That is what every installed copy gets and what the download page, `https://updates.benpollack.tech/download`, serves. `bun run release:promote` currently changes nothing people see.

If step 4 stops half-way, run it again. Nothing is offered until both files have arrived whole. The update server refuses to replace a version that was offered: raise the number.

To try this without Apple, the update server or your updater key, add `--dry-run` and the same folder to both commands. The app is then signed with no certificate, and can never be published.

#### What `release:mac` checks

It stops at the first thing that is not so:

1. The checkout has no changes and its commit is on `origin/main`, and the version can still be released.
2. CI and Checks passed on GitHub for exactly this commit. It waits up to five minutes for one that still runs. The run of a pull request does not count.
3. The tests that need a Mac pass here: the shell's, the unit tests that name `darwin`, and the background browser on a real Chrome. A skipped test counts as failed. A pass is kept by commit in `~/Library/Caches/job-applier-build/mac-tests-passed`.
4. The unsigned app is from this commit and matches its checksum, and holds no personal details.
5. Apple accepts it.
6. The finished files work. The app in the disk image and the one in the update are the same, macOS sees them as notarized, and `scripts/mac-app.test.ts` passes. The app is then opened with a new home folder and a free port, must answer with empty data, and must leave nothing running. Its window opens at `-1700,100`; `JOB_APPLIER_TEST_WINDOW=x,y` puts it elsewhere. Your installed app and its data are not touched, and it may stay open.

`release:publish` refuses a file that is not the one tested in step 6.

#### A build made here

`--local` runs the commands of the GitHub workflow in a new checkout in `~/Library/Caches/job-applier-build/mac`, which is removed afterwards. The build gets none of the shell's settings or keys. Three things differ from GitHub:

- The privacy check looks for more: also your name, account and email address, which GitHub's Mac does not know.
- It uses the Xcode and Rust of this Mac. The app still runs on macOS 14 or later, which is checked, but a newer Xcode can give the window the look of a newer macOS.
- The packages it builds with run under your account, as in every `bun install` here. GitHub's Mac has nothing of yours to read.

### The first release

After the five set-up steps:

1. Release a version and download it from `https://updates.benpollack.tech/download`. Drag it to Applications and open it. macOS must not warn you.
2. Open **App updates** and choose **Check now**. It must say you are up to date.
3. Release the next version. In the app, choose **Check now**, wait for the download, then choose **Quit and install**. The app must come back with the new version and all your data.

### When something goes wrong

| What you see | What to do |
|---|---|
| Apple did not accept it | Run the `notarytool log` command the script prints |
| “The signed server does not run” | The hardened runtime blocked it. See `release/server.entitlements` |
| “signed with another key” | The Keychain key is not the one in that commit. Find the right key |
| A test that needs a Mac failed | Read it. If only Chrome stalled because the Mac was busy, run the command again |
| A bad version is out | Fix it, raise the version, release again. The app can update even when its server does not start |
| The updater key may be stolen | Make a new key and release with it, using `--replace-key`. Then have everyone install by hand from `https://updates.benpollack.tech/download`: their old copies trust the stolen key |
| The updater key is lost | Make a new one and release with it, using `--replace-key`. Have everyone install by hand from `https://updates.benpollack.tech/download`: old copies cannot install it |

#### Changing the updater key

An installed copy trusts the key it was built with, so the change takes one release:

1. Make a new key as in set-up step 2, but keep the old one in the Keychain and only commit the new public key.
2. Release that version. It is signed with the old key and carries the new one. The script checks it against the key of the version people have now.
3. Wait until everyone has it. A copy that skips this version can only be updated by hand. No script checks this or can see who has installed it.
4. Replace the old key and password in the Keychain with the new ones.

### Safety copies

Before a new version changes the database, the app saves a copy in `backups` in its data folder and keeps the last two. The app has no button that restores one. Use it only to repair data by hand, with the app closed.

If the data has a migration that the app does not have, a newer version has used it, for example Dev. The app then leaves the database as it is, starts no server and says so. So a release has to contain every migration that the real data has. While `dev:live` runs, this names the ones that `origin/main` lacks and ends with “checked”. It only reads:

```bash
git fetch origin
data="$HOME/Library/Application Support/Job Applier/Data/pikku.db"
names=$(sqlite3 -readonly "$data" 'SELECT name FROM sql_migrations') && echo "$names" | while read -r name; do
  git cat-file -e "origin/main:db/sqlite/$name" 2>/dev/null || echo "missing: $name"
done && echo checked
```

## What a new person sees

macOS asks once whether to open an app downloaded from the internet. The app then makes `~/Library/Application Support/Job Applier/Data` and opens an empty tracker with a **Get started** panel. It needs no Bun, Node or browser. The panel lists what is still missing and where each file goes: a scoring profile, a main résumé, a letter profile and the ChatGPT app. The résumé and cover letter screens say the same when opened too early. There is no résumé import yet, so those files are made by hand or by an assistant.

If the data folder cannot be written, the app says so and does not start. A `launch.json` beside `Data` still points the app at another folder.

## macOS permissions

| Feature                                       | What macOS asks                                                                 |
| --------------------------------------------- | ------------------------------------------------------------------------------- |
| Opening the tracker, saving, editing          | Nothing                                                                         |
| Printing résumés and letters to PDF           | Nothing. It uses the system's own `osascript`, WebKit and PDFKit                |
| Downloading a file from the window            | May ask for access to the Downloads folder                                      |
| Bringing an application's browser tab forward | Would need Automation access to the browser. Not available in this build, below |
| Work done by the ChatGPT app                  | Asked by that app, under its own name                                           |

The app adds no login item and listens only on `127.0.0.1`.

Bringing a browser tab forward sends Apple Events. A signed app needs the `com.apple.security.automation.apple-events` entitlement and an `NSAppleEventsUsageDescription` text for that, and has neither. The button then reports that it could not find the tab. Add both together, and test it by accepting the prompt.
