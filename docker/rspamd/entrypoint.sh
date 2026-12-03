#!/bin/sh
set -e

# rspamd reads the RSPAMD_* variables through its own config templating (`env.NAME` in local.d), so the image renders
# no file. The controller, rspamd's learn API and web UI, never runs without a password, even inside the Docker network.
if [ -z "${RSPAMD_PASSWORD:-}" ]; then
    echo "ERROR: RSPAMD_PASSWORD is empty. ./eigen setup or ./eigen update writes it to .env.production." >&2
    exit 1
fi

exec "$@"
