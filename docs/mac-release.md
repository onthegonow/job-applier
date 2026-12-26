# Mac release

How to turn this repository into a DMG that someone else can download, drag to Applications and open.

## Supported Macs

Apple silicon with macOS 14 or later. The two programs and the two native libraries inside are arm64 only. The window needs macOS 14 as built, the server's Bun runtime needs 13, and the vector library that Pikku adds to SQLite needs 14. `bun test scripts/mac-app.test.ts` reads both facts from the finished app.

An Intel version needs a Bun, SQLite and vector library built for x64. It does not exist yet.

## Before the first build

- Xcode command line tools and Rust in `~/.cargo`.
- A `Developer ID Application` certificate for team `XWW34782F3` in the login keychain. The first signing may ask to use the key: click **Always Allow**.

## Build and sign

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
4. `scripts/check-mac-privacy.mjs` fails if the app holds the builder's name, account, email address, home folder or project folder. The certificate name and the bundle identifier are allowed.
5. `hdiutil` makes the DMG with an Applications shortcut, and the DMG is signed.

`bun run package:dmg --no-build` repeats steps 3 to 5. `bun run package:mac` builds an unsigned app for use on this Mac.

The server has one entitlement, `com.apple.security.cs.allow-jit`. Without it the server stops with "bun:ffi requires the JIT". It does not need permission to load other people's libraries, because its own are signed by the same team. The window has no entitlement.

## Check it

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

## Notarize

Until Apple has notarized the DMG, a Mac that downloads it refuses to open the app. The account owner does this once, with an [app-specific password](https://support.apple.com/102654) that nobody else sees:

```sh
xcrun notarytool store-credentials job-applier-notary --team-id XWW34782F3
```

Then, for each release:

```sh
bun run notarize:mac
```

This uploads the DMG to Apple, waits for the answer and attaches it to the DMG. Without the profile it stops and says so. If Apple refuses, `xcrun notarytool log <submission id> --keychain-profile job-applier-notary` gives the reasons.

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

The app adds no login item, uses no Keychain and listens only on `127.0.0.1`.

Bringing a browser tab forward sends Apple Events. A signed app needs the `com.apple.security.automation.apple-events` entitlement and an `NSAppleEventsUsageDescription` text for that, and has neither. The button then reports that it could not find the tab. Add both together, and test it by accepting the prompt.
