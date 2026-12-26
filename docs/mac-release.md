# Releasing the Mac app

GitHub compiles the app without signing it. This Mac signs it, because the keys are here. Versions only move forward: a bad release is fixed by the next one.

## Set up once

Do these in order. Nothing here has been done yet.

### 1. Allow the signed server to run, and Apple to check it

1. The Developer ID certificate is in your login Keychain. Check that this prints one “Developer ID Application” line:

   ```bash
   security find-identity -v -p codesigning
   ```

2. Save your notarization sign-in as `job-applier-notary`. The command asks for an app-specific password:

   ```bash
   xcrun notarytool store-credentials job-applier-notary
   ```

### 2. Make the updater key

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

### 3. Open the invite gate

The gate is a small Cloudflare Worker in front of a private bucket. The address is `updates.benpollack.tech`. To use another, change `release/settings.json`, `release/gate/wrangler.jsonc` and the endpoint in `tauri.macos.conf.json` together, **before the first release**: installed copies only ever ask the address they were built with.

1. Sign in:

   ```bash
   bunx wrangler@4.177.0 login
   ```

2. Make the bucket. Leave its public access off:

   ```bash
   bunx wrangler@4.177.0 r2 bucket create job-applier-releases
   ```

3. Deploy the gate:

   ```bash
   bunx wrangler@4.177.0 deploy --config release/gate/wrangler.jsonc
   ```

4. Check that it refuses. This must print `401`:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' https://updates.benpollack.tech/v1/invite
   ```

5. Make your own invite, on Early:

   ```bash
   bun run invite:add "Your name" --early
   ```

   It shows an install link and a code, once. Names stay in `~/Library/Application Support/Job Applier Releases/invites.json` on this Mac.

### 4. Make the bug-report address work

Reports go to the address in `release/settings.json`. Send yourself a message there before you invite anyone.

### 5. Put the build workflow on `main`

GitHub only shows **Run workflow** for a file that is on the default branch, which is `main`. Merge `.github/workflows/build-mac.yml` there first. The run itself can then use any branch.

## Each release

1. Raise `version` in `package.json` and commit it. It is the only place a version is written.
2. On GitHub, open Actions, **Build Mac app**, **Run workflow**, and choose the branch. Note the run's number from its address.
3. Sign it, have Apple check it, and offer it to Early. Write what changed in a text file first:

   ```bash
   bun run release:mac 123456789 --notes notes.txt
   ```

4. Use it yourself. Install it through the app, not by hand.
5. Offer the same files to everyone:

   ```bash
   bun run release:promote 1.2.3
   ```

If step 3 stops half-way, run it again. Nothing is offered until everything is uploaded. A version that was offered is never replaced: raise the number.

To try step 3 without Apple, Cloudflare or your updater key, add `--dry-run` and a folder:

```bash
bun run release:mac 123456789 --dry-run /tmp/job-applier-dry-run
```

## Invites

```bash
bun run invite:list
```

```bash
bun run invite:off "Their name"
```

Turning a code off stops that person's downloads and updates. A copy they already have keeps working. A lost code cannot be shown again: turn it off and add a new one.

## The first release and the first promotion

After the five set-up steps:

1. Release a version and install it from your own invite link. Drag it to Applications and open it. macOS must not warn you.
2. Enter your code under **App updates**. It must say you are up to date.
3. Release the next version. In the app, choose **Check now**, then **Install and restart**. The app must come back with the new version and all your data.
4. Make a second invite without `--early`. Its link must say that there is no release yet.
5. Promote the version. The link must now download it.

## When something goes wrong

| What you see | What to do |
|---|---|
| Apple did not accept it | Run the `notarytool log` command the script prints |
| “The signed server does not run” | The hardened runtime blocked it. See `release/server.entitlements` |
| “signed with another key” | The Keychain key is not the one in that commit. Do not publish. Find the right key |
| A bad version is out | Fix it, raise the version, release again. The app can update even when its server does not start |
| The updater key may be stolen | Turn off every invite, so nobody is offered anything. Make a new key, then release and promote with `--replace-key`. Then give everyone a new invite and have them install by hand: their old copies trust the stolen key |
| The updater key is lost | Make a new one, then release and promote with `--replace-key`. Send everyone their install link again: old copies cannot install it |

### Changing the updater key

An installed copy trusts the key it was built with, so the change takes one release:

1. Make a new key as in set-up step 2, but keep the old one in the Keychain and only commit the new public key.
2. Release and promote that version. It is signed with the old key and carries the new one. The script checks it against the key of the version people have now.
3. Wait until everyone has it. A copy that skips this version can only be updated by hand. The promote command refuses to go further before this version has gone to everyone, but it cannot see who has installed it.
4. Replace the old key and password in the Keychain with the new ones.

## Safety copies

Before a new version changes the database, the app saves a copy in `backups` in its data folder and keeps the last two. The app has no button that restores one. Use it only to repair data by hand, with the app closed.
