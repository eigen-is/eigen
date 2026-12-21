#!/bin/sh
# Stops the calls proof of concept that start.sh started. Its data stays in .calls-poc/, so start.sh goes on with it.
set -eu

cd "$(dirname "$0")/../.."
if [ -f .calls-poc/api.pid ]; then
    kill "$(cat .calls-poc/api.pid)" 2>/dev/null || true
    rm .calls-poc/api.pid
fi
docker compose -f scripts/calls-poc/compose.yml down
