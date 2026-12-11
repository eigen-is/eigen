#!/bin/sh
# Starts Dovecot, Eigen's IMAP server, over the Maildirs in data/. It makes a self-signed certificate when there is
# none, gives the TLS key to group 1000 so the server backup can read it, writes the doveadm API key from the
# environment, waits for the API that checks the sign-ins, and reloads Dovecot whenever a new certificate lands.
set -e

echo "=== Eigen Dovecot Container ==="
echo "Domain: ${DOMAIN}"

# Generate self-signed cert if no cert exists (dev mode)
if [ ! -f /certs/cert.pem ]; then
    echo "No TLS certificate found. Generating self-signed cert for ${DOMAIN:-localhost}..."
    openssl req -x509 -newkey rsa:2048 \
        -keyout /certs/key.pem -out /certs/cert.pem \
        -days 365 -nodes -subj "/CN=${DOMAIN:-localhost}" 2>/dev/null
    echo "Self-signed certificate generated."
fi

# Group 1000 reads the key: the API, uid 1000 through data/, for the server backup. The imap workers run as vmail,
# 1000:1000, and read all of data/ already. Caddy's export-certs.sh and a certbot hook write the key 0600, so this
# runs again on each new certificate.
share_key() {
    chgrp 1000 /certs/key.pem && chmod 0640 /certs/key.pem
}
# A data folder root may not chgrp, as NFS with root_squash: IMAP runs on, and the backup leaves the key out.
share_key || echo "WARNING: group 1000 cannot read the TLS key; the server backup leaves it out."

# dovecot.conf reads doveadm's API key from this file: Dovecot clears its environment, so the setting can't name the
# variable. Without one, a key nobody holds keeps the API shut, the API skips the kick, and this warns at start.
if [ -z "${DOVEADM_API_KEY:-}" ]; then
    echo "WARNING: DOVEADM_API_KEY is empty, so a sign-out leaves open IMAP sessions up. ./eigen setup or ./eigen update writes it." >&2
fi
(umask 077 && printf '%s' "${DOVEADM_API_KEY:-$(openssl rand -hex 32)}" >/etc/dovecot/doveadm-api-key)

# Wait for API to be reachable
echo "Waiting for Eigen API..."
until curl -sf http://eigen-api:8000/health > /dev/null 2>&1; do
    sleep 2
done
echo "API is reachable."

# Dovecot reads its certificate only at start, and Caddy's export-certs.sh swaps in each renewal: reload on a change.
# The loop outlives the exec as a child of dovecot, which as PID 1 takes the stop signal and ends the container.
cp /certs/cert.pem /tmp/loaded-cert.pem
while true; do
    sleep 600
    if ! cmp -s /certs/cert.pem /tmp/loaded-cert.pem; then
        echo "The TLS certificate changed; reloading Dovecot."
        share_key || echo "WARNING: group 1000 cannot read the new TLS key; the server backup leaves it out."
        cp /certs/cert.pem /tmp/loaded-cert.pem && doveadm reload || rm -f /tmp/loaded-cert.pem
    fi
done &

echo "Starting Dovecot..."
exec dovecot -F
