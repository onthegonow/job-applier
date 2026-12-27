#!/usr/bin/env bash
# Sends the four files in deploy/server to the server and runs setup.sh there as root.
# The owner runs this, with their own login: `ssh hz` by default, or the name given.
#
#   apps/updates/deploy/install-server.sh [ssh-name]
#
# With DEPLOY_PUBLIC_KEY set it also (re)places the key that CI deploys with. With
# ALLOW_DEPLOY_LOGIN=yes it also lets the deploy user log in over SSH (see setup.sh).
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
target=${1:-hz}
key=${DEPLOY_PUBLIC_KEY:-}
login=${ALLOW_DEPLOY_LOGIN:-}
[[ $login == yes || -z $login ]] || { echo 'ALLOW_DEPLOY_LOGIN is yes or nothing.' >&2; exit 1; }
[[ $key != *"'"* ]] || { echo 'That is not a public key.' >&2; exit 1; }

COPYFILE_DISABLE=1 tar --no-xattrs -czf - -C "$here/server" . | ssh "$target" "
  set -eu
  work=\$(mktemp -d)
  trap 'rm -rf \"\$work\"' EXIT
  tar -xzf - -C \"\$work\"
  DEPLOY_PUBLIC_KEY='$key' ALLOW_DEPLOY_LOGIN='$login' sh \"\$work/setup.sh\"
"
