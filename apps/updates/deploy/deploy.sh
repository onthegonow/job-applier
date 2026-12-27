#!/usr/bin/env bash
# Builds the update server and puts it on the server. GitHub runs this on every push to
# `main` that touches the server (.github/workflows/update-server.yml).
#
# It logs in as job-applier-updates with a key that can do one thing there: hand over a build
# (deploy/server/receive.sh). It is never root.
#
#   UPDATES_DEPLOY_KEY          the private key, as text (GitHub), or
#   UPDATES_DEPLOY_KEY_FILE     a file holding it
#   UPDATES_DEPLOY_KNOWN_HOSTS  the server's host key, as a known_hosts line
#   UPDATES_DEPLOY_HOST         where to log in. Default: benpollack.tech, the same machine
#
# The owner can also run it by hand with their own login, which needs no deploy key:
#
#   apps/updates/deploy/deploy.sh --as-owner [ssh-name]     (default: hz)
#
# The same build then goes to the same command, run there as job-applier-updates.
set -euo pipefail
app=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
umask 077

(cd "$app" && bun deploy/build.ts)
COPYFILE_DISABLE=1 tar --no-xattrs -czf "$work/build.tar.gz" -C "$app/.deploy/updates" updates db
commit=$(git -C "$app" rev-parse HEAD)

if [[ ${1:-} == --as-owner ]]; then
  ssh "${2:-hz}" "runuser -u job-applier-updates -- env SSH_ORIGINAL_COMMAND='deploy $commit' /srv/job-applier-updates/bin/receive" <"$work/build.tar.gz"
  exit
fi

host=${UPDATES_DEPLOY_HOST:-benpollack.tech}
: "${UPDATES_DEPLOY_KNOWN_HOSTS:?Give the server’s host key}"
if [[ -n ${UPDATES_DEPLOY_KEY:-} ]]; then
  printf '%s\n' "$UPDATES_DEPLOY_KEY" >"$work/key"
else
  cp "${UPDATES_DEPLOY_KEY_FILE:?Give the deploy key}" "$work/key"
fi
printf '%s\n' "$UPDATES_DEPLOY_KNOWN_HOSTS" >"$work/known_hosts"
ssh -i "$work/key" -o IdentitiesOnly=yes -o IdentityAgent=none -o BatchMode=yes \
  -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$work/known_hosts" \
  "job-applier-updates@$host" "deploy $commit" <"$work/build.tar.gz"
