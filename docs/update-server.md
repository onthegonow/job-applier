# The update server

Installed copies of Job Applier ask `https://updates.benpollack.tech` for updates. That address is a small Pikku server in this repository, `apps/updates`, which runs on the owner's own server. It costs nothing: no hosting, storage or other service is bought or borrowed. It is not part of the Mac app. People who install Job Applier get only the updater inside the app.

The rules it keeps are in [the decision](../knowledge/decisions/updates.md): updates only move forward, nothing is given without an invite, each invite decides Early or Everyone, downloads are private, and only the owner's Mac signs.

## What it does

| Who asks | Address | Answer |
| --- | --- | --- |
| Anyone | `GET /health` | `{"ok":true}` when the server runs and reads its database |
| The app, with its invite code | `GET /v1/invite` | 204 when the code is on, 401 when not |
| The app, with its invite code | `GET /v1/updates/{target}/{arch}/{current_version}` | 204, or the newer version its invite offers with a signed download link |
| A person's browser | `GET /install/{code}` | Sends them to the disk image their invite offers |
| The release scripts, with the owner token | `/v1/owner/…` | Store a version's two files, offer it on a channel, turn an invite on or off |

Release files are kept by Pikku's `content` service on the server's disk and are private. A download link is signed, works for one file, and expires: after 7 days for an update and after 5 minutes for a disk image. Turning an invite off stops new links at once. A link the app already holds keeps working until it expires, for the version that person had been offered.

The server holds no names. An invite is stored as the hash of its code, a channel, and on or off. Names stay in `~/Library/Application Support/Job Applier Releases/invites.json` on the owner's Mac.

## The two secrets

| Secret | Where it is |
| --- | --- |
| Owner token | `/srv/job-applier-updates/updates.env` on the server, and the item `job-applier-updates-owner` in the owner's login Keychain |
| Content signing key | `/srv/job-applier-updates/updates.env` only. It signs download and upload links |

Both were made on the server by `setup.sh` and have never been shown or committed. The release scripts read the owner token from the Keychain, or from `JOB_APPLIER_UPDATES_TOKEN` when that is set.

To put the token in the Keychain of another Mac, without showing it:

```bash
security add-generic-password -U -s job-applier-updates-owner -a owner -w "$(ssh hz 'sed -n s/^UPDATES_OWNER_TOKEN=//p /srv/job-applier-updates/updates.env')"
```

To replace a token that may have leaked, delete its line from `updates.env`, add a new one with `openssl rand -hex 32`, run `systemctl restart job-applier-updates`, and run the command above again.

## Work on it

```bash
cd apps/updates
bunx --bun pikku all --tsc-summary     # generate and type-check
bun run test:updates                   # its tests: no network, under a second
bun deploy/build.ts --host             # one program for this computer, in .deploy/updates
```

Tables are declared in `apps/updates/db/tables.ts`. After a change run `bunx --bun pikku db generate` and commit the new file in `db/sqlite`. The server applies migrations each time it starts.

## How it gets to the server

Everything on the server comes from `apps/updates/deploy`:

| File | What it is |
| --- | --- |
| `build.ts` | Builds the server as one Linux program, with its migrations |
| `deploy.sh` | Builds, then hands the build to the server. GitHub runs it; so can the owner |
| `install-server.sh` | Sends the four files below to the server and runs `setup.sh` as root |
| `server/setup.sh` | Adds the user, the folder, the service and the nginx site. Safe to run again |
| `server/receive.sh` | The one command the deploy key may run: take a build, switch to it, go back if it does not answer |
| `server/job-applier-updates.service` | The systemd unit |
| `server/updates.benpollack.tech.nginx` | The nginx site |

`.github/workflows/update-server.yml` runs on each push to `main` that touches `apps/updates`. It tests, builds, runs `deploy.sh` and asks the health route. Its two secrets are `UPDATES_DEPLOY_KEY` and `UPDATES_DEPLOY_KNOWN_HOSTS`. The key logs in as the unprivileged user and is limited in `authorized_keys` to `receive.sh`, with no shell and no forwarding. GitHub never has root or the owner's key.

To deploy by hand, with your own login:

```bash
apps/updates/deploy/deploy.sh --as-owner
```

A deploy keeps the three newest builds and makes a copy of the database in `data/backups` first, keeping five.

## What was added to the server

Made on 27 December 2026 by `install-server.sh`. Nothing of any other site was changed, and nginx was reloaded, not restarted.

| What | Where |
| --- | --- |
| User and group | `job-applier-updates`, a system user with a locked password. Its shell is `/bin/sh` only so that sshd can run its one command |
| Folder | `/srv/job-applier-updates`: `bin/receive`, `releases/` with `current` pointing at the running build, `data/` with the database `pikku.db` and the release files in `content/`, `updates.env`, `.ssh/authorized_keys` |
| Service | `/etc/systemd/system/job-applier-updates.service`, enabled, listening on `127.0.0.1:3510` |
| nginx site | `/etc/nginx/sites-available/updates-benpollack-tech`, linked in `sites-enabled` |
| sshd file | `/etc/ssh/sshd_config.d/20-job-applier-updates.conf`, one line: `AllowUsers job-applier-updates`. The server names who may log in, and had only `root`. The owner approved adding the deploy user. `10-prod.conf` is unchanged, root logs in as before, and ssh was reloaded, not restarted |

Not added yet, and left to the owner:

| What | Why |
| --- | --- |
| The DNS record | It is made at Porkbun |
| The certificate, and the HTTPS part of the nginx site | They need the DNS record. Until then nginx answers this name on port 80 only: the health route, and a redirect for everything else |

### Finish the setup

1. At Porkbun, add this record to `benpollack.tech`:

   | Type | Host | Answer |
   | --- | --- | --- |
   | A | `updates` | `46.224.196.252` |

2. When `dig +short updates.benpollack.tech` prints that address, run this. It asks Let's Encrypt for the certificate the same way the other sites do, and turns on HTTPS for the site:

   ```bash
   apps/updates/deploy/install-server.sh
   ```

3. Check it. The first must print `{"ok":true}` and the second `401`:

   ```bash
   curl -s https://updates.benpollack.tech/health
   curl -s -o /dev/null -w '%{http_code}\n' https://updates.benpollack.tech/v1/invite
   ```

The certificate renews with the others, through certbot's own timer.

### Undo it

Run as root on the server. The first block removes the service, the site and the sshd file, which leaves SSH as it was: only `root` may log in. The second removes all release files, invites and both secrets.

```bash
systemctl disable --now job-applier-updates
rm /etc/systemd/system/job-applier-updates.service && systemctl daemon-reload
rm /etc/nginx/sites-enabled/updates-benpollack-tech /etc/nginx/sites-available/updates-benpollack-tech
nginx -t && systemctl reload nginx
rm -f /etc/ssh/sshd_config.d/20-job-applier-updates.conf && sshd -t && systemctl reload ssh
certbot delete --cert-name updates.benpollack.tech
```

```bash
userdel job-applier-updates
rm -rf /srv/job-applier-updates
```

Then, on the Mac and on GitHub:

```bash
security delete-generic-password -s job-applier-updates-owner
gh secret delete UPDATES_DEPLOY_KEY -R onthegonow/opportunity-scout
gh secret delete UPDATES_DEPLOY_KNOWN_HOSTS -R onthegonow/opportunity-scout
```

### Replace the deploy key

```bash
ssh-keygen -q -t ed25519 -N '' -C 'job-applier-updates deploy' -f /tmp/updates-deploy
DEPLOY_PUBLIC_KEY="$(cat /tmp/updates-deploy.pub)" apps/updates/deploy/install-server.sh
gh secret set UPDATES_DEPLOY_KEY -R onthegonow/opportunity-scout < /tmp/updates-deploy
rm /tmp/updates-deploy /tmp/updates-deploy.pub
```

## When something goes wrong

| What you see | What to do |
| --- | --- |
| The release script says the owner token is not in the Keychain | Run the Keychain command under [The two secrets](#the-two-secrets) |
| The release script says the update server refused | The reason follows it. A version that was offered is never replaced: raise the version |
| GitHub's deploy stops at “Permission denied” | sshd does not let the deploy user in, or the key was replaced. On a new server run `ALLOW_DEPLOY_LOGIN=yes apps/updates/deploy/install-server.sh`; for the key see [Replace the deploy key](#replace-the-deploy-key) |
| GitHub's deploy says the new build did not answer | The earlier build is running again. On the server: `journalctl -u job-applier-updates -n 50` |
| The health route does not answer | `systemctl status job-applier-updates`, then the same log |
