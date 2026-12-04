#!/usr/bin/env bash
# Verifies the outbound mail-relay hardening against a scratch edge,mail,spam install of this working tree: the binding
# of sender to login on the submission ports, the per-IP SASL failure lockout, the queue-backlog alert, DKIM signing
# with the key the server backup reads, a TLS key the server backup reads too, and a port 25 that relays and
# DKIM-signs for the API but not for the Docker gateway. Then the spam filter: rspamd scores port 25 alone, leaves the
# API's mail and the gateway's address alone, owns the X-Eigen-Spam verdict, lets mail through when it is down or hung,
# learns with the API's password into a Valkey that keeps it, and keeps scoring without OpenDKIM. Last, no sender can
# write the Authentication-Results header iMIP trusts, with OpenDKIM running or not.
#
# Usage:
#   ./docker/test-mail-hardening.sh
#   PROBES=2,3,4 ./docker/test-mail-hardening.sh   # subset
#   HARNESS_KEEP=1 ...                             # leave the scratch install up
#
# Needs:  docker, openssl, nc, curl, git. The install is fresh, so the script creates the admin
#         alice@eigen.test through the setup wizard's API and logs in as her.
#
# Probes 8, 13, 16, 17 to 20, 22 and 23 set `defer_transports` and seed queue files, probes 19, 20, 22 and 23 change
# rspamd and Postfix for a moment, and probe 21 restarts Valkey; the scratch stack goes away afterwards.
#
# No message is ever delivered: the submission dialogs stop at RCPT TO, and the messages the other probes queue stay
# parked by `defer_transports`.
#
# Runtime is about 7 minutes: probe 10 paces itself under Postfix's anvil AUTH cap and probe 8 waits
# for the queue monitor's next interval; everything else is quick. A PROBES subset that names any
# login probe also runs probe 1, which is what proves the credentials.

set -euo pipefail

. "$(dirname "$0")/probe-lib.sh"


oneline() { printf '%s' "$1" | tr '\r\n' '  '; }

# Only run the probes named in PROBES (default: all).
should_run() {
    [ -z "${PROBES:-}" ] && return 0
    case ",${PROBES}," in *,"$1",*) return 0 ;; *) return 1 ;; esac
}

# Why a login probe did not run. Deselecting it and having no credentials are different things, and
# reporting the wrong one sends the reader hunting for a broken password that works fine.
skip_login_probe() {
    if should_run "$1"; then
        skip "probe $1 (needs a working login)"
    else
        skip "probe $1 not selected"
    fi
}

# --- SMTP dialog helpers ---------------------------------------------------------------------
# `-quiet` implies `-ign_eof`, so s_client keeps reading until the server closes after QUIT;
# `-crlf` turns the \n in our scripted dialogs into the CRLF the protocol requires.
smtp465() {
    printf '%b' "$1" | openssl s_client -connect "localhost:$PORT_SMTPS" -quiet -crlf 2>/dev/null
}

smtp25() {
    printf '%b' "$1" | nc -w "${2:-10}" localhost "$PORT_SMTP" 2>/dev/null
}

# The same dialog from eigen-api, a bridge-subnet client like the API's own mailer, to postfix:25.
smtp25_from_api() {
    dc exec -T -e DIALOG="$1" eigen-api bun -e '
const socket = require("node:net").connect(25, "postfix");
let reply = "";
socket.on("connect", () => socket.write(process.env.DIALOG.replaceAll("\\n", "\r\n")));
socket.on("data", (chunk) => { reply += chunk; });
socket.on("close", () => process.stdout.write(reply.replaceAll("\r", "")));
setTimeout(() => socket.destroy(), 10000).unref();
' 2>/dev/null || true
}

# A message from $1 to Alice's local mailbox with subject $2, and header line $3 if given, for either sender above.
local_dialog() {
    printf '%s' "EHLO $HELO_NAME\nMAIL FROM:<$1>\nRCPT TO:<$ALICE_EMAIL>\nDATA\n${3:+$3\n}From: $1\nTo: $ALICE_EMAIL\nSubject: $2\n\nprobe\n.\nQUIT\n"
}

# The `eigen` network's gateway as Docker reports it for the postfix container. The network's IPAM config
# names it only when compose set one, which it does not.
bridge_gateway() {
    docker inspect --format '{{range .NetworkSettings.Networks}}{{.Gateway}}{{end}}' \
        "$(dc ps -q postfix | tr -d '\r')" 2>/dev/null || true
}

auth_plain() {
    printf '\000%s\000%s' "$1" "$2" | base64 | tr -d '\n'
}

# The failure limiter is in-memory, so the probes below restart eigen-api to reset it. Wait for it
# to serve again before continuing, or the next dialog fails for the wrong reason.
wait_api() {
    for _ in $(seq 1 30); do
        dc exec -T eigen-api curl -sf http://localhost:8000/health >/dev/null 2>&1 && return 0
        sleep 1
    done
    return 1
}

# Postfix has no healthcheck, so `up --wait` returns while it is still starting and the first
# dialog would land on a closed port. Wait for the real banner instead.
wait_smtps() {
    local banner
    for _ in $(seq 1 60); do
        banner=$(printf 'QUIT\n' | openssl s_client -connect "localhost:$PORT_SMTPS" -quiet -crlf 2>/dev/null | head -1 || true)
        printf '%s' "$banner" | grep -q '^220 ' && return 0
        sleep 1
    done
    return 1
}

HELO_NAME=probe.eigen.local
RCPT_PROBE=rcpt-probe@example.com

# One AUTH per connection, and QUIT only goes out after the reply has had time to arrive. Writing
# the whole dialog in one shot (AUTH then QUIT, no pause) disconnects while the dovecot request is
# still in flight, and postfix abandons it: dovecot logs "auth client disconnected with 1 pending
# requests: EOF" and the attempt never reaches the API; the loss scales with the spray. The generator
# subshell holds the pipe open across the pause; callers count the 535s they actually got, so a lost
# attempt is reported. (A read-driven dialog would need `coproc`, which macOS's bash 3.2 lacks.)
auth_once() {
    local auth="$1"
    {
        printf 'EHLO %s\n' "$HELO_NAME"
        printf 'AUTH PLAIN %s\n' "$auth"
        sleep 2
        printf 'QUIT\n'
    } | openssl s_client -connect "localhost:$PORT_SMTPS" -quiet -crlf 2>/dev/null || true
}

# Postfix caps AUTH commands per client IP per 60s (smtpd_client_auth_rate_limit=20), and every
# connection here comes from the same host address, so the AUTH dialogs below hold themselves to 18
# per window. Measured on the clock, so the dialogs' own duration counts toward the window and only
# the shortfall is slept off.
ANVIL_BUDGET=18
anvil_window_start=$SECONDS
anvil_sent=0

# Make room for N more AUTH commands in the current window, sleeping out its remainder only when
# the budget would otherwise be exceeded. Probe 11 runs right after probe 10 has spent most of a
# window, and a 450 there would look like a limiter failure instead of a pacing one.
anvil_reserve() {
    if [ $((anvil_sent + $1)) -le "$ANVIL_BUDGET" ]; then
        anvil_sent=$((anvil_sent + $1))
        return 0
    fi
    local elapsed=$((SECONDS - anvil_window_start))
    if [ "$elapsed" -lt 62 ]; then
        log "  waiting $((62 - elapsed))s for the anvil window before $1 more AUTH commands..."
        sleep $((62 - elapsed))
    fi
    anvil_window_start=$SECONDS
    anvil_sent="$1"
}

# One authenticated submission dialog, asserting whether the envelope sender is accepted.
# `smtpd_delay_reject = yes` defers sender restrictions to RCPT TO, so the 553 lands on the RCPT
# reply, not the MAIL FROM reply — assert against the whole transcript.
probe_submission() {
    local desc="$1" login="$2" password="$3" sender="$4" expect="$5"
    local auth transcript
    auth=$(auth_plain "$login" "$password")
    transcript=$(smtp465 "EHLO $HELO_NAME\nAUTH PLAIN $auth\nMAIL FROM:<$sender>\nRCPT TO:<$RCPT_PROBE>\nQUIT\n") || true

    if ! printf '%s\n' "$transcript" | grep -q '^235'; then
        fail "$desc — AUTH itself failed (no 235): $(oneline "$transcript")"
        return
    fi
    if [ "$expect" = accept ]; then
        if printf '%s\n' "$transcript" | grep -q '^5'; then
            fail "$desc — expected acceptance, got a 5xx: $(oneline "$transcript")"
        else
            ok "$desc → accepted"
        fi
    elif printf '%s\n' "$transcript" | grep -q '^553'; then
        ok "$desc → 553 rejected"
    else
        fail "$desc — expected 553 sender rejection: $(oneline "$transcript")"
    fi
}

# Fill one address's failure bucket over HTTP and echo the attempt at which the limiter first
# answered 429 (0 = it never did). One unique email per post, so the per-email bucket (cap 10) can
# never be what refuses anything. Runs inside eigen-api because the route is localhost-only.
# `|| true` because `set -o pipefail` would otherwise make a broken `dc exec` abort the whole run
# from inside a $(...) — the caller reads an empty answer as 0 and reports a failed probe instead.
fill_ip_bucket() {
    dc exec -T -e PROBE_IP="$1" eigen-api sh -c '
i=0
while [ $i -lt 70 ]; do
    i=$((i + 1))
    code=$(curl -s -o /dev/null -w "%{http_code}" -X POST -H "Content-Type: application/json" \
        -d "{\"email\":\"ipfill-$i-$$@probe.invalid\",\"password\":\"wrong\",\"ip\":\"$PROBE_IP\"}" \
        http://localhost:8000/internal/auth/verify)
    if [ "$code" = "429" ]; then echo "$i"; exit 0; fi
done
echo 0
' | tr -dc '0-9' || true
}

# --- prerequisites ---------------------------------------------------------------------------

scratch_init mailhard
new_install "eigentestmailhard$$"
write_override
# The queue probe needs a threshold the seeded mail can cross. In the env file before setup, because
# queue-monitor.sh reads its environment once, at container start; configure keeps both keys.
printf 'QUEUE_ALERT_THRESHOLD=%s\nQUEUE_CHECK_INTERVAL=%s\n' "${QUEUE_ALERT_THRESHOLD:-3}" \
    "${QUEUE_CHECK_INTERVAL:-10}" >"$INSTALL/.env.production"
chmod 600 "$INSTALL/.env.production"

header "Installing edge,mail,spam"
run_setup "$SCRATCH/setup.log" --user "$(id -u):$(id -g)" --yes --domain localhost --mail --mail-domain eigen.test \
    --contact-email admin@eigen.test --no-proxy --no-relay
set -a; source "$INSTALL/.env.production"; set +a
MAIL_DOMAIN="${MAIL_DOMAIN:-$DOMAIN}"

# A fresh install has no account: the admin comes from the link ./eigen setup printed.
ALICE_EMAIL="alice@$MAIL_DOMAIN"
ALICE_PASSWORD="probe-$RUN-password"
ADMIN_EMAIL=$ALICE_EMAIL
BASE="https://localhost:$PORT_HTTPS/eigen"
JAR="$SCRATCH/session"
if ! create_admin "$SCRATCH/setup.log" "$ALICE_PASSWORD"; then
    abort "the setup link made no $ALICE_EMAIL who signs in"
fi
# A same-domain address the login does NOT own. It need not exist: the login/sender map is
# consulted for the sender address, not the mailbox.
SENDER_OTHER="${SENDER_OTHER:-someone-else@$MAIL_DOMAIN}"
SENDER_FOREIGN="${SENDER_FOREIGN:-anne@pobox.com}"

log "up (queue alert threshold $QUEUE_ALERT_THRESHOLD, checked every ${QUEUE_CHECK_INTERVAL}s)"
if ! wait_smtps; then
    abort "postfix never answered on :465 within 60s; look at: dc logs postfix"
fi

# Login probes. Probe 1 is what proves the credentials and sets HAVE_LOGIN, so it is not optional
# when one of these is selected: excluding it would skip every login probe and still print green.
LOGIN_PROBES="2 3 4 5 6 10 11 15 18"
NEEDS_LOGIN=0
for p in $LOGIN_PROBES; do
    if should_run "$p"; then NEEDS_LOGIN=1; fi
done

##############################################################################
header "Probe 1 — credential sanity (/internal/auth/verify)"
##############################################################################
HAVE_LOGIN=0
if ! should_run 1 && [ "$NEEDS_LOGIN" = 0 ]; then
    skip "probe 1 not selected"
else
    code=$(dc exec -T eigen-api curl -s -o /dev/null -w '%{http_code}' -X POST \
        -H 'Content-Type: application/json' \
        -d "{\"email\":\"$ALICE_EMAIL\",\"password\":\"$ALICE_PASSWORD\"}" \
        http://localhost:8000/internal/auth/verify | tr -d '\r' || true)
    if [ "$code" = "200" ]; then
        HAVE_LOGIN=1
        ok "the API accepts $ALICE_EMAIL"
    else
        fail "the API rejected $ALICE_EMAIL → HTTP $code (the account created at setup does not log in)"
    fi
fi

##############################################################################
header "Probe 2 — own sender is still accepted"
##############################################################################
if should_run 2 && [ "$HAVE_LOGIN" = 1 ]; then
    probe_submission "AUTH $ALICE_EMAIL + MAIL FROM <$ALICE_EMAIL>" \
        "$ALICE_EMAIL" "$ALICE_PASSWORD" "$ALICE_EMAIL" accept
else
    skip_login_probe 2
fi

##############################################################################
header "Probe 3 — same-domain forged sender is rejected"
##############################################################################
if should_run 3 && [ "$HAVE_LOGIN" = 1 ]; then
    probe_submission "AUTH $ALICE_EMAIL + MAIL FROM <$SENDER_OTHER>" \
        "$ALICE_EMAIL" "$ALICE_PASSWORD" "$SENDER_OTHER" reject
else
    skip_login_probe 3
fi

##############################################################################
header "Probe 4 — foreign forged sender is rejected"
##############################################################################
if should_run 4 && [ "$HAVE_LOGIN" = 1 ]; then
    probe_submission "AUTH $ALICE_EMAIL + MAIL FROM <$SENDER_FOREIGN>" \
        "$ALICE_EMAIL" "$ALICE_PASSWORD" "$SENDER_FOREIGN" reject
else
    skip_login_probe 4
fi

##############################################################################
header "Probe 5 — an authenticated null sender is still accepted"
##############################################################################
# Delivery notifications and vacation replies must carry an empty envelope sender (RFC 3834), and
# the identity sender/login map gives <> no owner — so without the null_sender.regexp exemption the
# mismatch check 553s exactly the mail a client is required to send that way.
if should_run 5 && [ "$HAVE_LOGIN" = 1 ]; then
    probe_submission "AUTH $ALICE_EMAIL + MAIL FROM <>" \
        "$ALICE_EMAIL" "$ALICE_PASSWORD" "" accept
else
    skip_login_probe 5
fi

##############################################################################
header "Probe 6 — mixed-case login still owns its lowercase address"
##############################################################################
# The login/sender comparison must be case-insensitive, or every client that stores the address
# capitalised breaks. If this one fails, the fix is a /i pattern in sender_login.regexp plus
# lowercasing in eigen-checkpassword.
if should_run 6 && [ "$HAVE_LOGIN" = 1 ]; then
    MIXED_LOGIN=$(printf '%s' "$ALICE_EMAIL" | tr '[:lower:]' '[:upper:]')
    probe_submission "AUTH $MIXED_LOGIN + MAIL FROM <$ALICE_EMAIL>" \
        "$MIXED_LOGIN" "$ALICE_PASSWORD" "$ALICE_EMAIL" accept
else
    skip_login_probe 6
fi

##############################################################################
header "Probe 7 — inbound port 25 never rejects a foreign sender"
##############################################################################
# The sender/login rule lives on the submission services only. If it ever leaks into main.cf,
# every message from the internet is refused, so this probe is the canary: a 553 here is the
# failure. The recipient uses Postfix's own mydomain, which may differ from MAIL_DOMAIN, so a 550
# unknown-user reply is fine. Sender restrictions run before
# recipient restrictions, so a leak would show up as a 553 first either way.
if should_run 7; then
    postfix_domain=$(dc exec -T postfix postconf -h mydomain | tr -d '\r' || true)
    transcript=$(smtp25 "EHLO $HELO_NAME\nMAIL FROM:<$SENDER_FOREIGN>\nRCPT TO:<probe@$postfix_domain>\nQUIT\n") || true
    if printf '%s\n' "$transcript" | grep -q '^553'; then
        fail "inbound MAIL FROM <$SENDER_FOREIGN> got a 553 sender rejection: $(oneline "$transcript")"
    elif printf '%s\n' "$transcript" | grep -q '^250 2\.1\.5'; then
        ok "inbound <$SENDER_FOREIGN> → <probe@$postfix_domain> accepted"
    else
        ok "inbound sender accepted; the recipient reply was: $(oneline "$transcript")"
    fi
else
    skip "probe 7 not selected"
fi

##############################################################################
header "Probe 8 — queue backlog raises an admin-alert notification"
##############################################################################
# Newest admin-alert notification across all homes, as a unix timestamp (0 when there is none).
# The alert coalesces on one tag, so a rerun updates that row instead of adding one: the stamp is
# what moves, not the count. Read from INSIDE the API container, because on Docker Desktop the
# host's view of the bind mount lags behind the container's writes. `|| true` for the same reason
# as fill_ip_bucket: a broken exec must fail this probe, not the whole run.
admin_alert_stamp() {
    dc exec -T eigen-api bun -e '
const { readdirSync, existsSync } = require("node:fs");
const { Database } = require("bun:sqlite");
const base = "/app/data/home";
let newest = 0;
for (const dir of readdirSync(base)) {
    const path = base + "/" + dir + "/eigen.notifications/notifications.db";
    if (!existsSync(path)) continue;
    const db = new Database(path, { readonly: true });
    const row = db.query("select max(createdAt) as t from notifications where type = ?").get("admin-alert");
    if (row && row.t > newest) newest = row.t;
    db.close();
}
console.log(newest);
' 2>/dev/null | tr -dc '0-9' || true
}

if should_run 8; then
    before=$(admin_alert_stamp)
    # defer_transports parks every outbound message in the deferred queue without a delivery
    # attempt, so the backlog is deterministic instead of DNS-timing dependent.
    dc exec -T postfix sh -c 'postconf -e defer_transports=smtp && postfix reload' >/dev/null 2>&1
    for i in 1 2 3 4 5; do
        dc exec -T postfix sh -c \
            "printf 'Subject: queue probe\n\nprobe\n' | sendmail -f postmaster@$MAIL_DOMAIN queue-probe-$i@example.com" \
            >/dev/null 2>&1
    done
    # Locally submitted mail waits in maildrop until the pickup service runs, and neither the
    # monitor nor this count looks there, so the first snapshot can still read 0.
    sleep 5
    queued=$(dc exec -T postfix sh -c \
        'find /var/spool/postfix/incoming /var/spool/postfix/active /var/spool/postfix/deferred -type f | wc -l' \
        | tr -dc '0-9' || true)
    log "queue holds $queued messages (threshold $QUEUE_ALERT_THRESHOLD)"

    after="$before"
    for _ in $(seq 1 12); do
        sleep 10
        after=$(admin_alert_stamp)
        [ "${after:-0}" -gt "${before:-0}" ] && break
    done
    if [ "${after:-0}" -gt "${before:-0}" ]; then
        ok "queue-monitor.sh alerted and the admin-alert notification was written"
    else
        fail "no admin-alert notification within 120s (queue=$queued); look at: dc logs postfix"
    fi
else
    skip "probe 8 not selected"
fi

##############################################################################
header "Probe 9 — per-IP SASL failure lockout"
##############################################################################
# The route-level half of the story: drive it with a synthetic IP so the lockout is observable
# without locking this host out. Probe 11 proves the real SMTP path actually delivers a client IP.
# The assertion pins the 429 at exactly attempt 51: no probe before this one fails a login from that address.
if should_run 9; then
    filled=$(fill_ip_bucket 198.51.100.10)
    if [ "${filled:-0}" -eq 51 ]; then
        ok "51st failure from one IP → 429 (per-IP bucket engaged)"
    else
        fail "expected the 429 on failure 51 from one IP, the limiter answered at ${filled:-0} (0 = never)"
    fi
else
    skip "probe 9 not selected"
fi

##############################################################################
header "Probe 10 — repeated bad AUTH locks the account's password path"
##############################################################################
# Saturates the per-email failure bucket (cap 10), so the correct password stays refused for 15
# minutes, or until eigen-api restarts — which this probe does at the end.
# Same delivery discipline as probe 11: one AUTH per connection, reply read before QUIT, and the
# 535s counted, because an abandoned attempt would leave the bucket one short and read as a
# regression in the limiter.
if should_run 10 && [ "$HAVE_LOGIN" = 1 ]; then
    log "waiting 60s for the anvil auth-rate window to roll over..."
    sleep 60
    anvil_window_start=$SECONDS
    anvil_sent=0
    bad=$(auth_plain "$ALICE_EMAIL" "definitely-not-the-password")
    delivered=0
    for _ in $(seq 1 12); do
        anvil_reserve 1
        attempt=$(auth_once "$bad")
        printf '%s\n' "$attempt" | grep -q '^535' && delivered=$((delivered + 1))
    done
    good=$(auth_plain "$ALICE_EMAIL" "$ALICE_PASSWORD")
    transcript=$(auth_once "$good")
    if printf '%s\n' "$transcript" | grep -q '^454'; then
        log "  454 on the first attempt (postfix's cached SASL connection); retrying once"
        transcript=$(auth_once "$good")
    fi
    if [ "$delivered" -lt 10 ]; then
        fail "only $delivered of 12 failures reached the API, short of the per-email cap of 10 — the spray, not the limiter, is what failed"
    elif printf '%s\n' "$transcript" | grep -q '^235'; then
        fail "the correct password still authenticated after $delivered failures, so the limiter did not engage"
    elif printf '%s\n' "$transcript" | grep -q '^535'; then
        ok "the correct password is refused while the failure bucket is saturated ($delivered failures)"
    else
        # A 450 here means postfix's own anvil AUTH rate limit answered first, not the limiter.
        fail "expected a 535 on the correct password: $(oneline "$transcript")"
    fi
    log "restarting eigen-api to clear the in-memory failure buckets..."
    dc restart eigen-api >/dev/null 2>&1
    wait_api || fail "eigen-api did not come back healthy after the restart"
else
    skip_login_probe 10
fi

##############################################################################
header "Probe 11 — the client IP reaches the limiter through real SMTP AUTH"
##############################################################################
# Proves the chain the limiter depends on: postfix reports the SMTP client as `rip`, dovecot exports
# it as TCPREMOTEIP, eigen-checkpassword forwards it as `ip`, and verifyProtocolAuth keys its per-IP
# bucket on that value. The assertion is one real SMTP AUTH with the CORRECT password against a
# bucket filled for the address the containers see: a 535 is only possible if the same string
# travelled the whole chain, and alice's own bucket stays cold, so nothing else can refuse her.
#
# The bucket is filled over HTTP rather than by spraying SMTP. A write-only SMTP spray cannot get
# there on this host: postfix abandons an auth request that is still in flight when the client
# disconnects, and the next connection on that smtpd then finds its cached dovecot connection dead,
# so losses arrive in pairs, in proportion to the spray. Probe 10 is the real-SASL-transport proof;
# this probe is the IP-threading proof.
if should_run 11 && [ "$HAVE_LOGIN" = 1 ]; then
    log "restarting eigen-api for a clean failure-bucket baseline..."
    dc restart eigen-api >/dev/null 2>&1
    wait_api || fail "eigen-api did not come back healthy"

    # 1. A deliberate failure over real SMTP, then ask dovecot which client address it saw. Never
    # hardcode it: it is the docker gateway, and the value differs between Docker Desktop and Linux.
    # Retried, because this very attempt can be one postfix abandons (see the notes in
    # auth_once), and an abandoned attempt reaches dovecot's log no more than the API.
    discover_user="ip-discover@probe.invalid"
    client_ip=""
    anvil_reserve 8  # 4 discovery attempts at worst, plus the assertion and its retry
    for _ in 1 2 3 4; do
        auth_once "$(auth_plain "$discover_user" "wrongpassword")" >/dev/null
        client_ip=$(dc logs --tail=400 dovecot 2>&1 |
            grep -F "checkpassword($discover_user," |
            tail -1 |
            sed -n 's/.*checkpassword([^,]*,\([^,)]*\).*/\1/p' |
            tr -d '\r' || true)
        [ -n "$client_ip" ] && break
    done

    if [ -z "$client_ip" ]; then
        fail "dovecot logged no checkpassword line for $discover_user, so the client IP could not be discovered — look at: dc logs dovecot"
    else
        log "dovecot sees this client as $client_ip"

        # 2. Fill that address's bucket over HTTP, up to the point where the limiter says 429.
        filled=$(fill_ip_bucket "$client_ip")

        # 3. One real SMTP AUTH with the correct password. Only the per-IP bucket can refuse it.
        good=$(auth_plain "$ALICE_EMAIL" "$ALICE_PASSWORD")
        transcript=$(auth_once "$good")
        if printf '%s\n' "$transcript" | grep -qE '^(454|450)'; then
            # The first AUTH after an auth-server restart hits postfix's stale cached SASL
            # connection (454), and postfix reconnects on the next attempt. A 450 would be postfix's
            # own anvil cap answering, so give the window room before the retry.
            log "  $(printf '%s\n' "$transcript" | grep -E '^(454|450)' | head -1) on the first attempt; retrying once"
            anvil_reserve 2
            transcript=$(auth_once "$good")
        fi

        if [ "${filled:-0}" -eq 0 ]; then
            fail "the limiter never answered 429 for $client_ip after 70 posts, so the bucket was never full — the probe, not the chain, is what failed"
        elif printf '%s\n' "$transcript" | grep -q '^235'; then
            fail "a correct password authenticated even though $client_ip is locked out: that address is not reaching the limiter (postfix rip → dovecot TCPREMOTEIP → checkpassword ip)"
        elif printf '%s\n' "$transcript" | grep -q '^535'; then
            ok "locking out $client_ip (429 after $filled posts) refuses a correct password over real SMTP AUTH"
        else
            fail "expected a 535 from the per-IP lockout: $(oneline "$transcript")"
        fi
    fi

    log "restarting eigen-api to clear the in-memory failure buckets..."
    dc restart eigen-api >/dev/null 2>&1
    wait_api || fail "eigen-api did not come back healthy after the restart"
else
    skip_login_probe 11
fi

##############################################################################
header "Probe 12 — mynetworks, OpenDKIM InternalHosts and the API trust range are scoped to the bridge subnet"
##############################################################################
# The trust range must be loopback plus the actual docker bridge subnet, not the whole
# 172.16.0.0/12. Postfix's mynetworks and OpenDKIM's TrustedHosts render from EIGEN_SUBNET in the
# entrypoint, and compose derives the API's TRUSTED_NETWORKS from the same value; assert none
# still carries the /12 and all three carry the subnet. Postfix and OpenDKIM also exclude the
# subnet's gateway, which a client of a published port can arrive from (probe 16), and the
# submission ports have no limit exceptions, whose default is $mynetworks.
if should_run 12; then
    expect_subnet="${EIGEN_SUBNET:-172.20.0.0/24}"
    gateway=$(bridge_gateway)
    mynetworks=$(dc exec -T postfix postconf -h mynetworks | tr -d '\r' || true)
    trusted=$(dc exec -T postfix cat /etc/opendkim/TrustedHosts | tr -d '\r' || true)
    api_trusted=$(dc exec -T eigen-api sh -c 'echo "$TRUSTED_NETWORKS"' | tr -d '\r' || true)
    exceptions=$(dc exec -T postfix postconf -P submission/inet/smtpd_client_event_limit_exceptions \
        smtps/inet/smtpd_client_event_limit_exceptions | tr -d '\r' || true)
    if [ -z "$gateway" ]; then
        fail "docker inspect gave no gateway for the postfix container"
    elif printf '%s' "$api_trusted" | grep -q '172\.16\.0\.0/12'; then
        fail "the API's TRUSTED_NETWORKS still carries the 172.16.0.0/12 range: $(oneline "$api_trusted")"
    elif ! printf '%s' "$api_trusted" | grep -qF "$expect_subnet"; then
        fail "the API's TRUSTED_NETWORKS is missing the bridge subnet $expect_subnet: $(oneline "$api_trusted")"
    elif [ "$mynetworks" != "127.0.0.0/8 !$gateway $expect_subnet" ]; then
        fail "mynetworks is not loopback plus $expect_subnet minus the gateway $gateway: $(oneline "$mynetworks")"
    elif printf '%s' "$trusted" | grep -q '172\.16\.0\.0/12'; then
        fail "OpenDKIM InternalHosts still carries the 172.16.0.0/12 range: $(oneline "$trusted")"
    elif ! printf '%s\n' "$trusted" | grep -qxF "$expect_subnet"; then
        fail "OpenDKIM InternalHosts is missing the bridge subnet $expect_subnet: $(oneline "$trusted")"
    elif ! printf '%s\n' "$trusted" | grep -qxF "!$gateway"; then
        fail "OpenDKIM InternalHosts does not exclude the gateway $gateway: $(oneline "$trusted")"
    elif [ "$(printf '%s\n' "$exceptions" | grep -cE '^(submission|smtps)/inet/smtpd_client_event_limit_exceptions =$')" != 2 ]; then
        fail "submission and smtps must set an empty smtpd_client_event_limit_exceptions: $(oneline "$exceptions")"
    else
        ok "mynetworks + InternalHosts scoped to loopback + $expect_subnet minus $gateway, API TRUSTED_NETWORKS to loopback + $expect_subnet, no submission limit exceptions"
    fi
else
    skip "probe 12 not selected"
fi

##############################################################################
header "Probe 13 — OpenDKIM signs with the key the API can read"
##############################################################################
# The server backup reads data/dkim as uid 1000, so the entrypoint gives the key group 1000 and mode 0640, which
# OpenDKIM's RequireSafeKeys takes because the image has a member-less group 1000. defer_transports parks the probe's
# message in the queue, where postcat shows whether the milter signed it. Needs no login.
queued_headers() {
    dc exec -T -e SUBJECT="$1" postfix sh -c '
for f in $(find /var/spool/postfix/incoming /var/spool/postfix/active /var/spool/postfix/deferred -type f); do
    if postcat -h "$f" 2>/dev/null | grep -qx "Subject: $SUBJECT"; then postcat -h "$f"; fi
done' | tr -d '\r' || true
}

# Mail out and in waits in the queue from here on, for postcat to read.
park_mail() { dc exec -T postfix sh -c 'postconf -e "defer_transports=smtp eigen" && postfix reload' >/dev/null 2>&1; }

# queued_within <subject> <seconds>: the queued headers of that message once it is there, or nothing.
queued_within() {
    local found=''
    for _ in $(seq 1 "$2"); do
        found=$(queued_headers "$1")
        [ -n "$found" ] && break
        sleep 1
    done
    printf '%s' "$found"
}

if should_run 13; then
    dkim_modes=$(dc exec -T postfix stat -c '%U:%g %a' /data/dkim /data/dkim/eigen.private | tr -d '\r' | tr '\n' ' ' || true)
    api_key=$(dc exec -T eigen-api head -n 1 /app/data/dkim/eigen.private | tr -d '\r' || true)
    subject="dkim-probe-$RUN"
    park_mail
    dc exec -T -e FROM="postmaster@$MAIL_DOMAIN" -e SUBJECT="$subject" postfix sh -c \
        'printf "From: %s\nTo: dkim-probe@example.com\nSubject: %s\n\nprobe\n" "$FROM" "$SUBJECT" | sendmail -f "$FROM" dkim-probe@example.com' \
        >/dev/null 2>&1
    signed=$(queued_within "$subject" 30)
    if [ "$dkim_modes" != "opendkim:1000 755 opendkim:1000 640 " ]; then
        fail "data/dkim and its key are '$dkim_modes', expected opendkim:1000 with modes 755 and 640"
    elif ! printf '%s' "$api_key" | grep -q '^-----BEGIN .*PRIVATE KEY-----$'; then
        fail "eigen-api cannot read data/dkim/eigen.private: '$api_key'"
    elif [ -z "$signed" ]; then
        fail "the probe message never reached the queue; look at: dc logs postfix"
    elif ! printf '%s\n' "$signed" | grep -q '^DKIM-Signature:' || ! printf '%s\n' "$signed" | grep -qF "d=$MAIL_DOMAIN;"; then
        fail "OpenDKIM did not sign the probe message as $MAIL_DOMAIN: $(oneline "$signed")"
    else
        ok "the DKIM key is opendkim:1000 0640, eigen-api reads it, and OpenDKIM signs as $MAIL_DOMAIN with it"
    fi
else
    skip "probe 13 not selected"
fi

##############################################################################
header "Probe 14 — the API can read the mail server's TLS key"
##############################################################################
# The server backup reads data/certs as uid 1000. Caddy has no Let's Encrypt certificate for this install, so the key
# is Dovecot's self-signed one, which its entrypoint gives group 1000 and mode 0640 like any other.
if should_run 14; then
    key_mode=$(dc exec -T dovecot stat -c '%g %a' /certs/key.pem | tr -d '\r' || true)
    api_tls_key=$(dc exec -T eigen-api head -n 1 /app/data/certs/key.pem | tr -d '\r' || true)
    if [ "$key_mode" != "1000 640" ]; then
        fail "data/certs/key.pem is '$key_mode', expected group 1000 and mode 640"
    elif ! printf '%s' "$api_tls_key" | grep -q '^-----BEGIN .*PRIVATE KEY-----$'; then
        fail "eigen-api cannot read data/certs/key.pem: '$api_tls_key'"
    else
        ok "the TLS key is group 1000 0640 and eigen-api reads it"
    fi
else
    skip "probe 14 not selected"
fi

##############################################################################
header "Probe 15 — one client IP is held to 60 messages a minute on a submission port"
##############################################################################
# smtpd_client_message_rate_limit=60 counts MAIL FROM per client IP per service per anvil window,
# and answers 450 4.7.1. One AUTHed session sends MAIL FROM/RSET pairs and must see the 450 within
# 61 of them; the exact message is not asserted, since anvil counts per window and the earlier
# probes have already spent a few. Last of the 465 probes, so the spent window harms none.
if should_run 15 && [ "$HAVE_LOGIN" = 1 ]; then
    log "waiting 62s for the anvil windows to roll over..."
    sleep 62
    auth=$(auth_plain "$ALICE_EMAIL" "$ALICE_PASSWORD")
    dialog="EHLO $HELO_NAME\nAUTH PLAIN $auth\n"
    for _ in $(seq 1 70); do
        dialog="${dialog}MAIL FROM:<$ALICE_EMAIL>\nRSET\n"
    done
    transcript=$(smtp465 "${dialog}QUIT\n") || true
    accepted=$(printf '%s\n' "$transcript" | grep -c '^250 2\.1\.0' || true)
    if ! printf '%s\n' "$transcript" | grep -q '^235'; then
        fail "AUTH itself failed (no 235): $(oneline "$transcript" | cut -c1-300)"
    elif printf '%s\n' "$transcript" | grep -q '^450 4\.7\.1' && [ "$accepted" -le 61 ]; then
        ok "the 450 4.7.1 came after $accepted accepted MAIL FROMs on one port"
    else
        fail "expected a 450 4.7.1 within 61 MAIL FROMs, $accepted were accepted: $(oneline "$transcript" | tail -c 300)"
    fi
else
    skip_login_probe 15
fi

##############################################################################
header "Probe 16 — port 25 relays and DKIM-signs for the API but not for the Docker gateway"
##############################################################################
# A client of a published port can reach postfix from the bridge gateway: this host, Docker Desktop and
# rootless Docker. mynetworks excludes the gateway, so such a client meets the relay check, while eigen-api,
# elsewhere in the subnet, still relays. The client address postfix logged for the refusal must be the
# gateway, or the probe proved nothing. Mail from our domain that the gateway queues for a local mailbox is
# accepted, but OpenDKIM's InternalHosts excludes the gateway too, so it stays unsigned, while the same
# message from eigen-api is signed. defer_transports parks both in the queue, where postcat shows them.
if should_run 16; then
    gateway=$(bridge_gateway)
    relay_rcpt="relay-probe-$RUN@example.com"
    dialog="EHLO $HELO_NAME\nMAIL FROM:<$SENDER_FOREIGN>\nRCPT TO:<$relay_rcpt>\nQUIT\n"
    from_host=$(smtp25 "$dialog") || true
    from_api=$(smtp25_from_api "$dialog")
    refused_from=$(dc logs --tail=200 postfix 2>&1 | grep -F "<$relay_rcpt>: Relay access denied" | tail -1 |
        sed -n 's/.*RCPT from [^[]*\[\([^]]*\)\].*/\1/p' || true)
    park_mail
    forged="postmaster@$MAIL_DOMAIN"
    host_subject="gateway-dkim-probe-$RUN"
    api_subject="api-dkim-probe-$RUN"
    queued_from_host=$(smtp25 "$(local_dialog "$forged" "$host_subject")") || true
    smtp25_from_api "$(local_dialog "$forged" "$api_subject")" >/dev/null
    host_queued=$(queued_within "$host_subject" 30)
    api_queued=$(queued_within "$api_subject" 30)
    if printf '%s\n' "$from_host" | grep -q '^250 2\.1\.5'; then
        fail "an unauthenticated client on the host relays to <$relay_rcpt>: $(oneline "$from_host")"
    elif ! printf '%s\n' "$from_host" | grep -q 'Relay access denied'; then
        fail "expected a relay refusal for the host's RCPT TO:<$relay_rcpt>: $(oneline "$from_host")"
    elif [ -z "$gateway" ] || [ "$refused_from" != "$gateway" ]; then
        fail "postfix refused the relay from '$refused_from', not the gateway '$gateway', so the gateway was not tested"
    elif ! printf '%s\n' "$from_api" | grep -q '^250 2\.1\.5'; then
        fail "eigen-api can no longer relay through postfix:25: $(oneline "$from_api")"
    elif [ -z "$host_queued" ]; then
        fail "the host's message to <$ALICE_EMAIL> never reached the queue: $(oneline "$queued_from_host")"
    elif ! printf '%s\n' "$host_queued" | grep -q "^Received: .*\[${gateway//./\\.}\]"; then
        fail "the host's message did not arrive from the gateway $gateway, so the gateway was not tested: $(oneline "$host_queued")"
    elif printf '%s\n' "$host_queued" | grep -q '^DKIM-Signature:'; then
        fail "OpenDKIM signed mail from $forged that the gateway $gateway queued: $(oneline "$host_queued")"
    elif ! printf '%s\n' "$api_queued" | grep -q '^DKIM-Signature:'; then
        fail "OpenDKIM did not sign eigen-api's message either, so the unsigned one proves nothing: $(oneline "$api_queued")"
    else
        ok "postfix refuses to relay for the gateway $gateway and relays for eigen-api; OpenDKIM signs eigen-api's mail from $forged, not the gateway's"
    fi
else
    skip "probe 16 not selected"
fi

##############################################################################
header "Probe 17 — rspamd scores port 25 from outside, not the API's mail, and strips a forged verdict"
##############################################################################
# A client of a published port arrives from the gateway, as mail from the internet does under Docker Desktop. Postfix's
# client map leaves the gateway out of the subnet, rspamd scores the message (X-Spam-Status) with the checks that read
# the sender's address off (no HFILTER, RBL or SPF symbol), and both forged verdicts the client wrote, one with a space
# before the colon, are gone. eigen-api's message never reaches rspamd. defer_transports parks both in the queue.
if should_run 17; then
    gateway=$(bridge_gateway)
    milter_map=$(dc exec -T postfix cat /etc/postfix/milter_map | tr -d '\r' || true)
    api_ip=$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$(dc ps -q eigen-api | tr -d '\r')" 2>/dev/null || true)
    api_milters=$(dc exec -T -e IP="$api_ip" postfix sh -c 'postmap -q "$IP" cidr:/etc/postfix/milter_map' | tr -d '\r' || true)
    park_mail
    host_subject="rspamd-host-probe-$RUN"
    api_subject="rspamd-api-probe-$RUN"
    sent=$(smtp25 "$(local_dialog "$SENDER_FOREIGN" "$host_subject" 'X-Eigen-Spam: Yes\nX-Eigen-Spam : Yes')") || true
    smtp25_from_api "$(local_dialog "postmaster@$MAIL_DOMAIN" "$api_subject")" >/dev/null
    host_queued=$(queued_within "$host_subject" 30)
    api_queued=$(queued_within "$api_subject" 30)
    if [ -z "$gateway" ] || ! printf '%s\n' "$milter_map" | grep -qxF "if !$gateway/32"; then
        fail "Postfix's client map does not leave out the gateway '$gateway': $(oneline "$milter_map")"
    elif [ -z "$host_queued" ]; then
        fail "the host's message never reached the queue: $(oneline "$sent")"
    elif ! printf '%s\n' "$host_queued" | grep -q '^X-Spam-Status: '; then
        fail "rspamd did not score the host's message on port 25: $(oneline "$host_queued")"
    elif printf '%s\n' "$host_queued" | grep -qiE '^X-Eigen-Spam[[:space:]]*:'; then
        fail "an X-Eigen-Spam header the host wrote reached the queue: $(oneline "$host_queued")"
    elif printf '%s\n' "$host_queued" | grep -qE 'HFILTER_|RBL_|R_SPF_'; then
        fail "rspamd judged the gateway $gateway by its address: $(oneline "$host_queued")"
    elif [ "$api_milters" != "$(dc exec -T postfix postconf -h dkim_milters | tr -d '\r')" ]; then
        fail "Postfix's client map gives eigen-api ($api_ip) the milters '$api_milters', not OpenDKIM alone"
    elif [ -z "$api_queued" ]; then
        fail "eigen-api's message never reached the queue"
    elif printf '%s\n' "$api_queued" | grep -qiE '^X-(Spam|Spamd|Eigen-Spam)'; then
        fail "rspamd scored eigen-api's own mail: $(oneline "$api_queued")"
    else
        ok "rspamd scores the gateway $gateway without its address checks, both forged verdicts are stripped, and eigen-api's mail skips rspamd"
    fi
else
    skip "probe 17 not selected"
fi

##############################################################################
header "Probe 18 — a login's mail on a submission port is not spam-scored"
##############################################################################
if should_run 18 && [ "$HAVE_LOGIN" = 1 ]; then
    park_mail
    subject="rspamd-submission-probe-$RUN"
    auth=$(auth_plain "$ALICE_EMAIL" "$ALICE_PASSWORD")
    anvil_reserve 1
    sent=$(smtp465 "EHLO $HELO_NAME\nAUTH PLAIN $auth\nMAIL FROM:<$ALICE_EMAIL>\nRCPT TO:<$ALICE_EMAIL>\nDATA\nFrom: $ALICE_EMAIL\nTo: $ALICE_EMAIL\nSubject: $subject\n\nprobe\n.\nQUIT\n") || true
    queued=$(queued_within "$subject" 30)
    submission_milters=$(dc exec -T postfix postconf -P submission/inet/smtpd_milters smtps/inet/smtpd_milters | tr -d '\r' || true)
    if [ "$(printf '%s\n' "$submission_milters" | grep -c ' = \$dkim_milters$')" != 2 ]; then
        fail "the submission services do not take OpenDKIM alone: $(oneline "$submission_milters")"
    elif [ -z "$queued" ]; then
        fail "Alice's message on 465 never reached the queue: $(oneline "$sent")"
    elif printf '%s\n' "$queued" | grep -qiE '^X-(Spam|Spamd|Eigen-Spam)'; then
        fail "rspamd scored mail a login submitted: $(oneline "$queued")"
    elif ! printf '%s\n' "$queued" | grep -q '^DKIM-Signature:'; then
        fail "the submission service lost OpenDKIM with rspamd: $(oneline "$queued")"
    else
        ok "mail Alice submits on 465 is DKIM-signed and not spam-scored"
    fi
else
    skip_login_probe 18
fi

##############################################################################
header "Probe 19 — rspamd's verdict reaches the message"
##############################################################################
# With add_header at 0 for the scratch stack, the host's message is spam to rspamd, which adds X-Eigen-Spam: Yes.
# The override goes when the probe ends.
if should_run 19; then
    park_mail
    dc exec -T -u 0 rspamd sh -c 'echo "add_header = 0;" >/etc/rspamd/override.d/actions.conf && kill -HUP 1' >/dev/null 2>&1 || true
    sleep 5
    subject="rspamd-verdict-probe-$RUN"
    sent=$(smtp25 "$(local_dialog "$SENDER_FOREIGN" "$subject")") || true
    queued=$(queued_within "$subject" 30)
    dc exec -T -u 0 rspamd sh -c 'rm -f /etc/rspamd/override.d/actions.conf && kill -HUP 1' >/dev/null 2>&1 || true
    sleep 5
    if [ -z "$queued" ]; then
        fail "the host's message never reached the queue: $(oneline "$sent")"
    elif [ "$(printf '%s\n' "$queued" | grep -ci '^X-Eigen-Spam:')" != 1 ] || ! printf '%s\n' "$queued" | grep -qx 'X-Eigen-Spam: Yes'; then
        fail "expected one X-Eigen-Spam: Yes on a message rspamd calls spam: $(oneline "$queued")"
    else
        ok "rspamd adds one X-Eigen-Spam: Yes to a message it calls spam"
    fi
else
    skip "probe 19 not selected"
fi

##############################################################################
header "Probe 20 — port 25 goes on, unscored, while rspamd is down or hung, and the API's mail never waits"
##############################################################################
# Stopped, Postfix cannot connect and goes on at once. Paused before the session, rspamd's socket accepts and never
# answers, and Postfix waits out its 10 s command timeout, well under its own default of 30 s. Paused once the message
# is on its way, Postfix waits out the 30 s content timeout, a tenth of its own default. The client waits up to 60 s,
# so the bounds are Postfix's. No run lets the forged verdict through. The API's mail, which the client map keeps from
# rspamd, goes through at once while rspamd hangs.
# send_timed <subject>: the seconds a forged message takes to be accepted on port 25, with its queued headers in QUEUED.
send_timed() {
    local started=$SECONDS
    SENT=$(smtp25 "$(local_dialog "$SENDER_FOREIGN" "$1" 'X-Eigen-Spam: Yes')" 60) || true
    TOOK=$((SECONDS - started))
    QUEUED=$(queued_within "$1" 30)
}

# rspamd_up: waits until rspamd's controller answers.
rspamd_up() {
    for _ in $(seq 1 30); do
        dc exec -T eigen-api curl -sf http://rspamd:11334/ping 2>/dev/null | grep -q pong && return 0
        sleep 1
    done
}

if should_run 20; then
    park_mail
    dc stop rspamd >/dev/null 2>&1 || true
    send_timed "rspamd-stopped-probe-$RUN"
    stopped_took=$TOOK stopped_queued=$QUEUED stopped_sent=$SENT
    dc start rspamd >/dev/null 2>&1 || true
    rspamd_up
    rspamd_id=$(dc ps -q rspamd | tr -d '\r')
    content_subject="rspamd-content-probe-$RUN"
    content_started=$SECONDS
    content_sent=$({
        printf 'EHLO %s\r\nMAIL FROM:<%s>\r\nRCPT TO:<%s>\r\nDATA\r\n' "$HELO_NAME" "$SENDER_FOREIGN" "$ALICE_EMAIL"
        printf 'From: %s\r\nTo: %s\r\nSubject: %s\r\n\r\nprobe\r\n' "$SENDER_FOREIGN" "$ALICE_EMAIL" "$content_subject"
        sleep 3
        docker pause "$rspamd_id" >/dev/null 2>&1 || true
        printf '.\r\nQUIT\r\n'
    } | nc -w 60 localhost "$PORT_SMTP" 2>/dev/null) || true
    content_took=$((SECONDS - content_started - 3))
    docker unpause "$rspamd_id" >/dev/null 2>&1 || true
    content_queued=$(queued_within "$content_subject" 30)
    rspamd_up
    docker pause "$rspamd_id" >/dev/null 2>&1 || true
    api_subject="rspamd-hung-api-probe-$RUN"
    api_started=$SECONDS
    smtp25_from_api "$(local_dialog "postmaster@$MAIL_DOMAIN" "$api_subject")" >/dev/null
    api_took=$((SECONDS - api_started))
    send_timed "rspamd-hung-probe-$RUN"
    docker unpause "$rspamd_id" >/dev/null 2>&1 || true
    api_queued=$(queued_within "$api_subject" 30)
    if [ -z "$stopped_queued" ]; then
        fail "with rspamd stopped, port 25 took no message: $(oneline "$stopped_sent")"
    elif [ -z "$QUEUED" ]; then
        fail "with rspamd hung, port 25 took no message: $(oneline "$SENT")"
    elif printf '%s\n%s\n' "$stopped_queued" "$QUEUED" | grep -qiE '^X-Eigen-Spam[[:space:]]*:'; then
        fail "a forged X-Eigen-Spam got through with rspamd down: $(oneline "$stopped_queued $QUEUED")"
    elif [ -z "$content_queued" ]; then
        fail "with rspamd hung on the message, port 25 took no message: $(oneline "$content_sent")"
    elif [ "$stopped_took" -gt 5 ] || [ "$TOOK" -lt 8 ] || [ "$TOOK" -gt 20 ] || [ "$content_took" -lt 25 ] || [ "$content_took" -gt 45 ]; then
        fail "port 25 waited ${stopped_took}s with rspamd stopped, ${TOOK}s with it hung and ${content_took}s with it hung on the message; expected at most 5 s, 8 to 20 s and 25 to 45 s"
    elif [ -z "$api_queued" ] || [ "$api_took" -gt 3 ]; then
        fail "eigen-api's message took ${api_took}s with rspamd hung, or never reached the queue"
    else
        ok "port 25 took a message in ${stopped_took}s with rspamd stopped, ${TOOK}s with it hung and ${content_took}s with it hung on the message, without the forged verdict, and eigen-api's in ${api_took}s"
    fi
else
    skip "probe 20 not selected"
fi

##############################################################################
header "Probe 21 — only the password learns, nothing else on the network reaches rspamd or its store, and Valkey keeps it"
##############################################################################
# From eigen-api, with the RSPAMD_PASSWORD setup wrote; rspamd's default password q1 and a wrong one are refused. A
# repeat learn answers 208. The body needs rspamd's minimum of words, or the learn answers 204 and teaches nothing.
# The ports rspamd's stock config opens besides the controller's, 11332 and 11333, and Valkey's are closed. What
# Valkey holds is counted in Valkey itself.
learn() {
    dc exec -T -e PASS="$1" -e WHAT="$2" eigen-api sh -c '
printf "From: anna@example.net\nTo: alice@eigen.test\nSubject: learn probe\nMessage-ID: <learn-probe@example.net>\n\nThe quarterly budget review moves to Thursday morning, so please bring the draft figures, the open invoices and your notes on the new project timeline.\n" |
    curl -s -o /dev/null -w "%{http_code}" -H "Password: $PASS" --data-binary @- "http://rspamd:11334/$WHAT"' | tr -d '\r' || true
}

valkey_keys() { dc exec -T valkey valkey-cli -s /run/valkey/valkey.sock DBSIZE | tr -dc '0-9' || true; }

# reachable <host> <port>: "yes" when eigen-api opens a TCP connection to it within 3 s.
reachable() {
    dc exec -T -e HOST="$1" -e PORT="$2" eigen-api bun -e '
const socket = require("node:net").connect(Number(process.env.PORT), process.env.HOST);
socket.on("connect", () => { console.log("yes"); socket.destroy(); });
socket.on("error", () => console.log("no"));
setTimeout(() => { console.log("no"); process.exit(0); }, 3000).unref();
' 2>/dev/null | head -n 1 | tr -d '\r' || true
}

if should_run 21; then
    password=$(env_of RSPAMD_PASSWORD)
    wrong=$(learn wrong-password learnham)
    upstream=$(learn q1 learnham)
    scanner=$(reachable rspamd 11333)
    milter=$(reachable rspamd 11332)
    store=$(reachable valkey 6379)
    first=$(learn "$password" learnham)
    repeat=$(learn "$password" learnham)
    before=$(valkey_keys)
    dc restart valkey >/dev/null 2>&1 || true
    sleep 3
    after=$(valkey_keys)
    if [ -z "$password" ]; then
        fail "setup wrote no RSPAMD_PASSWORD to .env.production"
    elif [ "$wrong" != 401 ] || [ "$upstream" != 401 ]; then
        fail "a wrong password got $wrong and rspamd's default q1 got $upstream from the controller, expected 401"
    elif [ "$scanner" != no ] || [ "$milter" != no ] || [ "$store" != no ]; then
        fail "from eigen-api, rspamd's 11333 is reachable: $scanner, its 11332: $milter, Valkey's 6379: $store"
    elif [ "$first" != 200 ] || [ "$repeat" != 208 ]; then
        fail "learning ham answered $first, then $repeat; expected 200, then 208"
    elif [ "${before:-0}" -lt 1 ] || [ "$after" != "$before" ]; then
        fail "Valkey held '$before' keys after the learn and '$after' after a restart"
    else
        ok "the controller refuses a wrong password and q1, learns with RSPAMD_PASSWORD (200, then 208), rspamd's other ports and Valkey are off the network, and Valkey keeps its $before keys across a restart"
    fi
else
    skip "probe 21 not selected"
fi

##############################################################################
header "Probe 22 — without OpenDKIM, rspamd still scores port 25"
##############################################################################
# The entrypoint empties dkim_milters when OpenDKIM does not start. That step, run by hand on the running stack.
if should_run 22; then
    park_mail
    dkim=$(dc exec -T postfix postconf -h dkim_milters | tr -d '\r' || true)
    dc exec -T postfix sh -c 'postconf -e dkim_milters= && postfix reload' >/dev/null 2>&1 || true
    milters=$(dc exec -T postfix postconf -xh smtpd_milters | tr -d '\r' || true)
    subject="rspamd-no-dkim-probe-$RUN"
    sent=$(smtp25 "$(local_dialog "$SENDER_FOREIGN" "$subject")") || true
    queued=$(queued_within "$subject" 30)
    dc exec -T -e DKIM="$dkim" postfix sh -c 'postconf -e "dkim_milters=$DKIM" && postfix reload' >/dev/null 2>&1 || true
    if printf '%s' "$milters" | grep -q 8891 || ! printf '%s' "$milters" | grep -q 'milter.sock'; then
        fail "with dkim_milters empty, port 25's milters are '$milters', expected rspamd alone"
    elif [ -z "$queued" ]; then
        fail "the host's message never reached the queue: $(oneline "$sent")"
    elif ! printf '%s\n' "$queued" | grep -q '^X-Spam-Status: '; then
        fail "rspamd stopped scoring with OpenDKIM gone: $(oneline "$queued")"
    else
        ok "with dkim_milters empty, rspamd scores port 25 and OpenDKIM is out"
    fi
else
    skip "probe 22 not selected"
fi

##############################################################################
header "Probe 23 — a sender cannot write the Authentication-Results that iMIP trusts, with or without OpenDKIM"
##############################################################################
# The host sends three forged passes with our authserv-id, one with a space before the colon, one in lower case and one
# with a dangling token. OpenDKIM's RemoveARFrom keeps that last one, since its parser refuses it, and OpenDKIM adds no
# header to unsigned mail, so without the strip it is the only one iMIP reads. Postfix strips the forgeries before the
# milters run. On a message with a DKIM signature that cannot verify, OpenDKIM's own header is the only one left; on an
# unsigned one, and without OpenDKIM, there is none.
# forged_send <subject> [signature line]: the queued headers of a forged message to Alice, in QUEUED.
forged_send() {
    local forged="Authentication-Results: $MAIL_DOMAIN; dkim=pass header.d=pobox.com"
    forged+="\nAuthentication-Results : $MAIL_DOMAIN; dkim=pass header.d=pobox.com"
    forged+="\nauthentication-results: $MAIL_DOMAIN; dkim=pass header.d=pobox.com; x${2:+\n$2}"
    SENT=$(smtp25 "$(local_dialog "$SENDER_FOREIGN" "$1" "$forged")") || true
    QUEUED=$(queued_within "$1" 30)
}

if should_run 23; then
    park_mail
    forged_send "ar-forged-unsigned-probe-$RUN"
    unsigned_queued=$QUEUED unsigned_sent=$SENT
    forged_send "ar-forged-probe-$RUN" \
        'DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/simple; d=pobox.com; s=probe; h=from:to:subject; bh=AAAA; b=AAAA'
    with_queued=$QUEUED with_sent=$SENT
    dkim=$(dc exec -T postfix postconf -h dkim_milters | tr -d '\r' || true)
    dc exec -T postfix sh -c 'postconf -e dkim_milters= && postfix reload' >/dev/null 2>&1 || true
    forged_send "ar-forged-no-dkim-probe-$RUN"
    dc exec -T -e DKIM="$dkim" postfix sh -c 'postconf -e "dkim_milters=$DKIM" && postfix reload' >/dev/null 2>&1 || true
    unsigned_ar=$(printf '%s\n' "$unsigned_queued" | grep -ciE '^Authentication-Results[[:space:]]*:' || true)
    with_ar=$(printf '%s\n' "$with_queued" | grep -ciE '^Authentication-Results[[:space:]]*:' || true)
    without_ar=$(printf '%s\n' "$QUEUED" | grep -ciE '^Authentication-Results[[:space:]]*:' || true)
    if [ -z "$unsigned_queued" ]; then
        fail "the unsigned forged message never reached the queue: $(oneline "$unsigned_sent")"
    elif [ -z "$with_queued" ]; then
        fail "with OpenDKIM, the forged message never reached the queue: $(oneline "$with_sent")"
    elif [ -z "$QUEUED" ]; then
        fail "without OpenDKIM, the forged message never reached the queue: $(oneline "$SENT")"
    elif printf '%s\n%s\n%s\n' "$unsigned_queued" "$with_queued" "$QUEUED" | grep -q 'dkim=pass'; then
        fail "a forged dkim=pass reached the queue: $(oneline "$unsigned_queued $with_queued $QUEUED")"
    elif [ "$unsigned_ar" != 0 ]; then
        fail "on unsigned mail, $unsigned_ar Authentication-Results reached the queue: $(oneline "$unsigned_queued")"
    elif [ "$with_ar" != 1 ] || ! printf '%s\n' "$with_queued" | grep -qE "^Authentication-Results: $MAIL_DOMAIN;"; then
        fail "with OpenDKIM, expected its one Authentication-Results, found $with_ar: $(oneline "$with_queued")"
    elif [ "$without_ar" != 0 ]; then
        fail "without OpenDKIM, $without_ar Authentication-Results reached the queue: $(oneline "$QUEUED")"
    else
        ok "Postfix strips every forged Authentication-Results: on signed mail OpenDKIM's own is the only one, and unsigned or without OpenDKIM none is left"
    fi
else
    skip "probe 23 not selected"
fi

##############################################################################
header "Result"
##############################################################################
if [ "$FAIL" -eq 0 ] && [ "$PASS" -eq 0 ]; then
    # Green with nothing asserted is the worst outcome: it reads as a pass.
    printf '✗ NOTHING RAN (%d probes skipped) — check PROBES\n' "$SKIP"
    exit 1
fi
probe_summary
