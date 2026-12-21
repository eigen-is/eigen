#!/bin/sh
# Starts the calls proof of concept on http://localhost:3010 and leaves it running: LiveKit and Caddy in Docker, the API
# on port 8610 of this Mac. Its data, secrets and logs are in .calls-poc/ of this worktree, never in data/. Give it
# --build after a change to an app, to build every app again; --build meet docs builds only those. Stop with stop.sh.
set -eu

cd "$(dirname "$0")/../.."
ROOT=$(pwd)
STATE="$ROOT/.calls-poc"
mkdir -p "$STATE/logs" "$STATE/caddy" "$STATE/livekit" "$STATE/stack/data"

if [ ! -f "$STATE/secret" ]; then
    (umask 077 && openssl rand -hex 32 > "$STATE/secret")
fi
SECRET=$(cat "$STATE/secret")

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
    auto_https off
    admin off
}
import site.Caddyfile
:3010 {
    import site
}
CADDY

# node_ip is this Mac itself, so a call works between browsers on this Mac only.
cat > "$STATE/livekit/livekit.yaml" <<YAML
port: 7880
rtc:
  tcp_port: 7881
  udp_port: 7882
  use_external_ip: false
  node_ip: 127.0.0.1
turn:
  enabled: true
  domain: localhost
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

docker compose -f scripts/calls-poc/compose.yml up -d --force-recreate --quiet-pull

if [ -f "$STATE/api.pid" ] && kill -0 "$(cat "$STATE/api.pid")" 2>/dev/null; then
    kill "$(cat "$STATE/api.pid")"
    while kill -0 "$(cat "$STATE/api.pid")" 2>/dev/null; do sleep 0.2; done
fi

cd apps/api
# A session of its own, so the API outlives the terminal that started it.
EIGEN_API_PORT=8610 \
EIGEN_DATA_ROOT="$STATE/stack/data" \
API_URL=http://localhost:3010 \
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
echo "Eigen with calls runs at http://localhost:3010"
