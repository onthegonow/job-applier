#!/bin/sh
# Runs one of this folder's programs. An app opened from the Dock may lack the shell's PATH.
# Job Applier fills in its own program and data folder when it installs the plugin.
app=''
root=''
[ -z "$root" ] || export JOB_APPLIER_ROOT="$root"
PATH="$PATH:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin"
program="$(dirname "$0")/$1.mjs"
if [ -x "$app" ]; then
  export BUN_BE_BUN=1
  exec "$app" --no-install --no-env-file "$program"
fi
for runtime in bun node; do
  if command -v "$runtime" >/dev/null 2>&1; then
    exec "$runtime" "$program"
  fi
done
echo 'Job Applier needs Bun or Node.js on this Mac.' >&2
exit 1
