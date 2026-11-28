#!/usr/bin/env bash
# Campfire Server on a rented Linux server (Vultr, Hetzner, DigitalOcean... Ubuntu or Debian).
#
# On the server, as root:
#   curl -fsSL https://raw.githubusercontent.com/ShamanShade/CampFire_Client/main/tools/install_server.sh | bash -s -- --duckdns campfire-gh0st --admin YourName
#
# Options:
#   --duckdns NAME    your DuckDNS name: the server points it at itself and gets a free https certificate
#   --token TOKEN     the DuckDNS token (only needed if you aren't bringing your campfire.db along)
#   --admin NAME      make this account an admin (only needed for a brand-new server)
#   --port PORT       default 55555
#
# Moving from your PC: upload campfire.db (and the campfire_files folder) to the folder you run this
# from (root's home, /root) first; they're moved into place the first time. Stop the old server first.
#
# Run it again any time: it updates the code and keeps your data.
# Everything lives in /opt/campfire (the code) and /var/lib/campfire (campfire.db, uploaded files).
set -euo pipefail

REPO="https://github.com/ShamanShade/CampFire_Client.git"
APP=/opt/campfire/app
DATA=/var/lib/campfire
PORT=55555
DUCK=""
TOKEN=""
ADMIN=""
while [ $# -gt 0 ]; do
  case "$1" in
    --duckdns) DUCK="$2"; shift 2 ;;
    --token) TOKEN="$2"; shift 2 ;;
    --admin) ADMIN="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done
[ "$(id -u)" -eq 0 ] || { echo "Run this as root (or with sudo)." >&2; exit 1; }

echo "==> Installing Python and git"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq python3 python3-cryptography git ca-certificates >/dev/null

echo "==> Getting Campfire"
id campfire >/dev/null 2>&1 || useradd --system --home-dir /opt/campfire --shell /usr/sbin/nologin campfire
mkdir -p /opt/campfire "$DATA"
if [ -d "$APP/.git" ]; then
  sudo -u campfire git -C "$APP" pull --ff-only -q
else
  git clone -q --depth 50 "$REPO" "$APP"
fi
if [ ! -e "$DATA/campfire.db" ] && [ -e "$PWD/campfire.db" ]; then
  echo "==> Bringing in your campfire.db"
  systemctl stop campfire 2>/dev/null || true
  mv "$PWD/campfire.db" "$DATA/campfire.db"
  [ -d "$PWD/campfire_files" ] && mv "$PWD/campfire_files" "$DATA/campfire_files"
fi
chown -R campfire:campfire /opt/campfire "$DATA"

if [ -n "$TOKEN" ]; then           # kept in the database, not in the service file
  echo "==> Saving the DuckDNS token"
  sudo -u campfire python3 -c "import sys; sys.path.insert(0, '$APP'); import server; \
server.Store('$DATA/campfire.db').set_setting('duck_token', sys.argv[1])" "$TOKEN"
fi

echo "==> Setting up the campfire service"
ARGS="--nogui --port $PORT --db $DATA/campfire.db --files $DATA/campfire_files --duckdns-local none"
[ -n "$DUCK" ] && ARGS="$ARGS --duckdns $DUCK"
[ -n "$ADMIN" ] && ARGS="$ARGS --admin $ADMIN"
cat > /etc/systemd/system/campfire.service <<EOF
[Unit]
Description=Campfire chat server
After=network-online.target
Wants=network-online.target

[Service]
User=campfire
WorkingDirectory=$APP
ExecStart=/usr/bin/python3 $APP/server.py $ARGS
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable -q campfire
systemctl restart campfire

if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  echo "==> Opening port $PORT in the firewall"
  ufw allow "$PORT/tcp" >/dev/null
fi

sleep 2
if systemctl is-active -q campfire; then
  echo
  echo "Campfire Server is running on port $PORT."
  echo "  Log:     journalctl -u campfire -f"
  echo "  Restart: systemctl restart campfire"
  echo "  Update:  Admin > Update server... in the app (or run this script again)"
else
  echo "Campfire Server didn't start. See: journalctl -u campfire -n 50" >&2
  exit 1
fi
