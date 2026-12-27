#!/bin/sh
# The only thing the deploy key can do: `deploy <commit>`, with a built server on standard
# input (a gzipped tar holding `updates` and `db/`). It runs as job-applier-updates, puts the
# build beside the earlier ones, points `current` at it and asks the running server to end.
# systemd starts the new one. If that does not answer, the earlier build is put back.
# Installed root-owned by setup.sh, so a deploy cannot change it.
set -eu
umask 027

home=/srv/job-applier-updates
unit=job-applier-updates.service
releases=$home/releases
say() { printf '%s\n' "$*" >&2; }

commit=$(expr "${SSH_ORIGINAL_COMMAND:-}" : 'deploy \([0-9a-f]\{7,40\}\)$') || {
  say 'This key only deploys: deploy <commit>'
  exit 2
}
port=$(sed -n 's/^PORT=//p' "$home/updates.env")

new=$releases/$(date -u +%Y%m%dT%H%M%SZ)-$commit
mkdir "$new"
discard() { rm -rf "$new"; }
trap discard EXIT
tar -xzf - -C "$new" --no-same-owner --no-same-permissions
[ -f "$new/updates" ] && [ -d "$new/db/sqlite" ] || { say 'The build is not an update server.'; exit 1; }
chmod 0750 "$new/updates"
"$new/updates" version >/dev/null || { say 'The build does not run on this server.'; exit 1; }

previous=$(readlink "$releases/current" 2>/dev/null || true)
# A safety copy of the database, made by the build that knows it, before a new one migrates it.
if [ -n "$previous" ] && [ -f "$home/data/pikku.db" ]; then
  mkdir -p "$home/data/backups"
  ( set -a; . "$home/updates.env"; set +a
    "$previous/updates" backup "$home/data/backups/$(date -u +%Y%m%dT%H%M%SZ).db" >/dev/null )
  ls -1t "$home/data/backups"/*.db | tail -n +6 | xargs -r rm -f
fi

point() { ln -sfn "$1" "$releases/current.next" && mv -T "$releases/current.next" "$releases/current"; }
pid() { systemctl show --property MainPID --value "$unit"; }
# True once systemd runs the build in $1 and it answers.
serving() {
  tries=0
  while [ "$tries" -lt 45 ]; do
    now=$(pid)
    if [ "$now" != 0 ] && [ "$(readlink "/proc/$now/exe" 2>/dev/null)" = "$1/updates" ] &&
      curl --silent --fail --max-time 3 "http://127.0.0.1:$port/health" >/dev/null; then
      return 0
    fi
    tries=$((tries + 1))
    sleep 1
  done
  return 1
}
# Asks the running server to end. It finishes what it is doing; systemd then starts `current`.
restart() {
  running=$(pid)
  [ "$running" = 0 ] || kill -TERM "$running" 2>/dev/null || true
}

point "$new"
restart
if serving "$new"; then
  trap - EXIT
  # Keep this build and the two before it.
  ls -1d "$releases"/2* | sort -r | tail -n +4 | xargs -r rm -rf
  say "Deployed $commit. The update server answers on 127.0.0.1:$port."
  exit 0
fi
say "The new build did not answer. Last lines of its log are in: journalctl -u $unit"
if [ -n "$previous" ]; then
  point "$previous"
  restart
  serving "$previous" && say 'The earlier build is running again.'
else
  rm -f "$releases/current"
fi
exit 1
