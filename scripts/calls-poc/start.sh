#!/bin/sh
# Starts the calls proof of concept on http://localhost:3010 and leaves it running: LiveKit and Caddy in Docker, the API
# on port 8610 of this Mac. Its data, secrets and logs are in .calls-poc/ of this worktree, never in data/. Give it
# --build after a change to an app, to build every app again; --build meet docs builds only those. Stop with stop.sh.
# With LAN_IP=<this Mac's address> others on the network reach it too, at https://<address>:3443. It is https with a
# certificate of Caddy's own, since a browser gives a plain http page no microphone.
set -eu

cd "$(dirname "$0")/../.."
ROOT=$(pwd)
STATE="$ROOT/.calls-poc"
mkdir -p "$STATE/logs" "$STATE/caddy" "$STATE/livekit" "$STATE/stack/data"

if [ ! -f "$STATE/secret" ]; then
    (umask 077 && openssl rand -hex 32 > "$STATE/secret")
fi
SECRET=$(cat "$STATE/secret")
LAN_IP=${LAN_IP:-}
export CALLS_BIND="${LAN_IP:-127.0.0.1}"
PUBLIC_URL=http://localhost:3010
[ -z "$LAN_IP" ] || PUBLIC_URL="https://$LAN_IP:3443"

build() {
    printf '%s\n' "$@" | xargs -P 3 -I{} sh -c \
        'cd apps/{} && bun run build > "'"$STATE"'/logs/build-{}.log" 2>&1 && echo "built {}" || { echo "build of {} failed, see .calls-poc/logs/build-{}.log"; exit 1; }'
}

if [ "${1:-}" = "--build" ]; then
    shift
    [ $# -gt 0 ] || set -- $(ls apps | grep -v '^api$')
    build "$@"
elif [ ! -f dist/meet/index.html ]; then
    build $(ls apps | grep -v '^api$')
fi

# The shipped Caddy site, with only the two addresses it proxies to changed.
sed -e 's/eigen-api:8000/host.docker.internal:8610/' docker/caddy/site.Caddyfile > "$STATE/caddy/site.Caddyfile"
cp docker/caddy/autoconfig.xml "$STATE/caddy/"
cat > "$STATE/caddy/Caddyfile" <<CADDY
{
    auto_https disable_redirects
    admin off
    default_sni $CALLS_BIND
}
import site.Caddyfile
:3010 {
    import site
}
CADDY
if [ -n "$LAN_IP" ]; then
    cat >> "$STATE/caddy/Caddyfile" <<CADDY
$PUBLIC_URL {
    tls {
        issuer internal {
            lifetime 6d
        }
    }
    import site
}
CADDY
fi

# node_ip is where browsers send the media: this Mac only, or its address on the network with LAN_IP.
cat > "$STATE/livekit/livekit.yaml" <<YAML
port: 7880
rtc:
  tcp_port: 7881
  udp_port: 7882
  use_external_ip: false
  node_ip: $CALLS_BIND
turn:
  enabled: true
  domain: $CALLS_BIND
  udp_port: 3478
room:
  auto_create: false
  empty_timeout: 60
  departure_timeout: 60
  max_participants: 25
token_revocation:
  enabled: true
keys:
  eigen: $SECRET
YAML

docker compose -f scripts/calls-poc/compose.yml up -d --quiet-pull

if [ -f "$STATE/api.pid" ] && kill -0 "$(cat "$STATE/api.pid")" 2>/dev/null; then
    kill "$(cat "$STATE/api.pid")"
    while kill -0 "$(cat "$STATE/api.pid")" 2>/dev/null; do sleep 0.2; done
fi

cd apps/api
# A session of its own, so the API outlives the terminal that started it.
EIGEN_API_PORT=8610 \
EIGEN_DATA_ROOT="$STATE/stack/data" \
API_URL=$PUBLIC_URL \
DOMAIN="${PUBLIC_URL#*://}" \
VITE_API_HOST=/eigen \
MAIL_DOMAIN=eigen.localhost \
MAIL_ENABLED=1 \
LIVEKIT_URL=http://127.0.0.1:7880 \
LIVEKIT_API_KEY=eigen \
LIVEKIT_API_SECRET="$SECRET" \
nohup perl -e 'use POSIX; POSIX::setsid(); exec @ARGV' bun src/index.ts > "$STATE/logs/api.log" 2>&1 < /dev/null &
echo $! > "$STATE/api.pid"
cd "$ROOT"

i=0
until curl -sf -m 2 http://localhost:3010/eigen/health > /dev/null 2>&1; do
    i=$((i + 1))
    [ $i -lt 120 ] || { echo "The API did not answer, see .calls-poc/logs/api.log"; exit 1; }
    sleep 0.5
done
curl -s -m 5 http://localhost:3010/eigen/setup/status | grep -q '"setupRequired":true' && bun scripts/calls-poc/seed.ts
echo "Eigen with calls runs at $PUBLIC_URL"
