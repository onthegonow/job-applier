#!/bin/sh
# Makes the server ready for Job Applier's update server. Run as root, from a folder holding
# this file's neighbours (install-server.sh sends them). Safe to run again: it only adds what
# is missing and replaces its own four files. It touches nothing of any other site.
#
#   setup.sh                      everything below
#   DEPLOY_PUBLIC_KEY='ssh-ed25519 …' setup.sh    also lets that key deploy, and nothing else
#   ALLOW_DEPLOY_LOGIN=yes setup.sh             also lets the user log in over SSH at all
#
# The last one is the owner's decision: this server's sshd names who may log in (AllowUsers),
# and the deploy user is not let in until it is added there.
#
# It adds: the user job-applier-updates, the folder /srv/job-applier-updates, the service
# job-applier-updates and the nginx site updates-benpollack-tech. docs/update-server.md lists
# them with how to undo each.
set -eu
umask 022

name=job-applier-updates
home=/srv/$name
host=updates.benpollack.tech
port=3510
site=updates-benpollack-tech
here=$(cd "$(dirname "$0")" && pwd)
say() { printf '%s\n' "$*"; }

[ "$(id -u)" = 0 ] || { say 'Run this as root.'; exit 1; }

# 1. The user. It has a shell only because sshd needs one to run the one command its key may.
if ! id "$name" >/dev/null 2>&1; then
  useradd --system --user-group --home-dir "$home" --no-create-home --shell /bin/sh "$name"
  passwd --lock "$name" >/dev/null
  say "Added the user $name."
fi

# 2. The folder. Only `releases` and `data` are the user's own.
install -d -o root -g "$name" -m 0750 "$home" "$home/bin" "$home/.ssh"
install -d -o "$name" -g "$name" -m 0750 "$home/releases"
install -d -o "$name" -g "$name" -m 0700 "$home/data"
install -o root -g root -m 0755 "$here/receive.sh" "$home/bin/receive"

# 3. The settings and the two secrets, made here once and never shown.
env=$home/updates.env
if [ ! -f "$env" ]; then
  ( umask 077
    { say "PORT=$port"
      say "PIKKU_DATA_DIR=$home/data"
      say "UPDATES_ORIGIN=https://$host"
      say "UPDATES_OWNER_TOKEN=$(openssl rand -hex 32)"
      say "PIKKU_CONTENT_SIGNING_KEY=$(openssl rand -base64 32)"
    } >"$env.new" )
  chown root:"$name" "$env.new"
  chmod 0640 "$env.new"
  mv "$env.new" "$env"
  say "Made $env with a new owner token and signing key."
fi

# 4. The deploy key: this one command, no shell, no forwarding. The user cannot change the file.
keys=$home/.ssh/authorized_keys
[ -f "$keys" ] || install -o root -g "$name" -m 0640 /dev/null "$keys"
if [ -n "${DEPLOY_PUBLIC_KEY:-}" ]; then
  printf 'restrict,command="%s/bin/receive" %s\n' "$home" "$DEPLOY_PUBLIC_KEY" >"$keys"
  say 'Set the deploy key.'
fi

# 4b. Only when asked: one new sshd file that adds the deploy user to those who may log in.
# AllowUsers lines add up, so nobody who could log in before is shut out.
login=/etc/ssh/sshd_config.d/20-$name.conf
if [ "${ALLOW_DEPLOY_LOGIN:-}" = yes ] && [ ! -f "$login" ]; then
  printf '# Job Applier update server: the one command of its deploy key. See docs/update-server.md.\nAllowUsers %s\n' "$name" >"$login"
  if sshd -t; then
    systemctl reload ssh
    say "sshd now lets $name log in, with its one command."
  else
    rm -f "$login"
    say 'sshd refused the new file, so it was removed. Nothing was reloaded.'
    exit 1
  fi
fi
if sshd -T 2>/dev/null | grep -q '^allowusers ' && ! sshd -T 2>/dev/null | grep -qx "allowusers $name"; then
  say "sshd does not let $name log in yet, so GitHub cannot deploy. To allow it: ALLOW_DEPLOY_LOGIN=yes"
fi

# 5. The service. Until the first deploy there is nothing to run, and systemd keeps trying.
install -o root -g root -m 0644 "$here/$name.service" "/etc/systemd/system/$name.service"
systemctl daemon-reload
systemctl enable "$name.service" >/dev/null 2>&1
if [ -e "$home/releases/current" ]; then systemctl restart "$name.service"; else systemctl start --no-block "$name.service"; fi

# 6. The certificate, by the same method as the other sites, once the name points here.
live=/etc/letsencrypt/live/$host
if [ ! -f "$live/fullchain.pem" ]; then
  # What the name resolves to must be one of this machine's own addresses.
  resolved=$(getent ahosts "$host" | awk '{print $1}' | sort -u)
  mine=$(hostname -I)
  pointed=no
  for address in $resolved; do
    case " $mine " in *" $address "*) pointed=yes ;; *) pointed=no; break ;; esac
  done
  if [ "$pointed" = yes ]; then
    certbot certonly --non-interactive --webroot --webroot-path /var/www/acme \
      --key-type ecdsa --domain "$host"
  else
    say "No certificate yet: $host does not point at this server."
  fi
fi

# 7. The nginx site: one new file, checked before nginx is asked to read it again.
available=/etc/nginx/sites-available/$site
enabled=/etc/nginx/sites-enabled/$site
before=$(mktemp)
[ -f "$available" ] && cp "$available" "$before" || : >"$before"
if [ -f "$live/fullchain.pem" ]; then
  install -o root -g root -m 0644 "$here/$host.nginx" "$available"
else
  sed '/^# TLS-BEGIN$/,/^# TLS-END$/d' "$here/$host.nginx" >"$available"
  chmod 0644 "$available"
fi
ln -sfn "$available" "$enabled"
if nginx -t >/dev/null 2>&1; then
  systemctl reload nginx
  say "nginx serves $host$([ -f "$live/fullchain.pem" ] || printf ' on port 80 only, until the certificate exists')."
else
  # Put back what was there, so the other sites are never left with a broken configuration.
  if [ -s "$before" ]; then cp "$before" "$available"; else rm -f "$available" "$enabled"; fi
  rm -f "$before"
  say 'nginx refused the new site, so it was left out. Nothing was reloaded.'
  nginx -t
  exit 1
fi
rm -f "$before"
say 'Ready.'
