#!/usr/bin/env bash
# Verifies the outbound mail-relay hardening against a scratch edge,mail,spam install of this working tree: the binding
# of sender to login on the submission ports, the per-IP SASL failure limit, the queue-backlog alert, DKIM signing
# with the key the server backup reads, a TLS key the server backup reads too, and a port 25 that relays and
# DKIM-signs for the API but not for the Docker gateway. Then the spam filter: rspamd scores port 25 alone, leaves the
# API's mail and the gateway's address alone, owns the X-Eigen-Spam verdict, lets mail through when it is down or hung,
# learns with the API's password into a Valkey that keeps it, and keeps scoring without OpenDKIM. No sender can write
# the Authentication-Results header iMIP trusts, with OpenDKIM running or not. Then the API's side: spam lands in
# Junk without a notification, a move across the Junk boundary teaches rspamd, and a DKIM-signed invitation from another
# domain still reaches the calendar with rspamd running. Then doveadm's HTTP API answers only the key setup wrote, and a
# password reset cuts off that person's open IMAP session and nobody else's. Then the addresses the API answers Postfix
# for: a name nobody holds is refused at RCPT, a team's address reaches each member once, an internal-only one refuses
# outside mail, and while the API is down new mail waits at RCPT and queued mail still moves. Then deactivating a user
# cuts off their IMAP session and refuses their app password, and reactivating lets it in again. Then a folder deleted
# over IMAP leaves search and the storage count. Then a team mailbox: its mail lands in the team's
# Maildir alone, a member's app password opens it and sends as the team, more clients than Dovecot's default limit stay
# open on it, two IMAP clients and the API write it at once without losing a message, and whatever ends a member's
# access, or the mailbox, cuts off the open clients. Then a team's aliases: mail to one goes where the team's
# address sends it, once, an internal-only team refuses outside mail there too, none of them logs in, and one removed
# is refused at RCPT. Then a mailbox download: the zip holds a message an IMAP client left in new/ and one delivered
# from outside, and moves nothing. Then the From a mail app writes: its own address goes out signed, a colleague's is
# refused, and an odd shape goes out unsigned. Then writing from an alias: the team mailbox's login sends from it on
# 465 and 587 and nobody else does, and its mail leaves DKIM-signed with that From, from the web app and a mail app, and
# keeps it in Sent. Then mail to a deactivated person is refused at RCPT while a team's copy still reaches them,
# and reactivating takes it again. Then an away reply: it answers a sender's first mail once, from an empty
# envelope sender, and leaves bulk mail and other automatic replies alone. Last, a folder made, renamed and deleted in
# the web app is the one a mail app lists and subscribes, its subfolder goes along, and its mail ends in Trash.
#
# Usage:
#   ./docker/test-mail-hardening.sh
#   PROBES=2,3,4 ./docker/test-mail-hardening.sh   # subset
#   PROBES=36,37,38,39,40,41 ...                   # the team mailbox alone
#   PROBES=42,43,44,45,46 ...                      # a team's aliases alone
#   PROBES=47 ...                                  # the mailbox download alone
#   PROBES=1,38,48 ...                             # whom a mail app may send as
#   PROBES=2,3,4,5,6,38,49,50,51 ...               # who may send from which address
#   PROBES=34,52 ...                               # deactivating a person alone
#   PROBES=53 ...                                  # the away reply alone
#   PROBES=54 ...                                  # folders made in the web app alone
#   HARNESS_KEEP=1 ...                             # leave the scratch install up
#
# Needs:  docker, openssl, nc, curl, git, unzip. The install is fresh, so the script creates the admin
#         alice@eigen.test through the setup wizard's API and logs in as her.
#
# Probes 8, 13, 16, 17 to 20, 22, 23 and 33 set `defer_transports` and seed queue files, probes 19, 20, 22, 23 and 24
# change rspamd and Postfix for a moment, probe 21 restarts Valkey and probe 33 stops eigen-api for a while; the scratch
# stack goes away afterwards.
#
# Up to probe 23 no message is delivered: the submission dialogs stop at RCPT TO, and the messages the other probes
# queue stay parked by `defer_transports`. From probe 24 on the probes drop that queue, deliver for real and read the
# mail and calendar through the API; probe 26 adds a test domain and its DKIM key to Unbound, and the key to a file that
# OpenDKIM reads.
#
# Runtime is about 10 minutes: probe 10 paces itself under Postfix's anvil AUTH cap and probe 8 waits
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

# A probe below stops eigen-api and starts it again. Wait for it to serve again before continuing, or the next dialog
# fails for the wrong reason.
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
        if printf '%s\n' "$transcript" | grep -q '^250 2\.1\.5'; then
            ok "$desc → accepted"
        else
            fail "$desc — expected a 250 2.1.5 at RCPT: $(oneline "$transcript")"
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

# verify_login <login> <password>: the HTTP status of the API's login check, the one Dovecot's login helper calls. From
# inside eigen-api, because the route is localhost-only.
verify_login() {
    dc exec -T eigen-api curl -s -o /dev/null -w '%{http_code}' -X POST \
        -H 'Content-Type: application/json' \
        -d "{\"email\":\"$1\",\"password\":\"$2\"}" \
        http://localhost:8000/internal/auth/verify | tr -d '\r' || true
}

# app_password <cookie jar>: a new app password of the person in that jar, and its ID.
app_password() {
    local made
    made=$(JAR="$1" api POST /auth/api-key/create '{"name":"Mail probe"}')
    printf '%s %s' "$(printf '%s' "$made" | grep -o '"key":"[^"]*"' | cut -d'"' -f4 || true)" "$(printf '%s' "$made" | first_id)"
}

# person <name> <address> <cookie jar>: Alice makes the member as Admin's users page does, and the member signs in into
# that jar; prints the member's ID.
person() {
    local id
    id=$(api POST /settings/users \
        "{\"email\":\"$2\",\"password\":\"$ACCOUNT_PASSWORD\",\"name\":\"$1\",\"role\":\"member\"}" | first_id)
    curl -sk -c "$3" -o /dev/null -X POST -H 'Content-Type: application/json' -H 'Origin: https://localhost' \
        -d "{\"email\":\"$2\",\"password\":\"$ACCOUNT_PASSWORD\"}" "$BASE/auth/sign-in/email" || true
    printf '%s' "$id"
}

# --- prerequisites ---------------------------------------------------------------------------

scratch_init mailhard
new_install "eigentestmailhard$$"
write_override --team-volume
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
# The account password of everyone the probes make, Alice included.
ACCOUNT_PASSWORD="probe-$RUN-password"
ADMIN_EMAIL=$ALICE_EMAIL
BASE="https://localhost:$PORT_HTTPS/eigen"
JAR="$SCRATCH/session"
if ! create_admin "$SCRATCH/setup.log" "$ACCOUNT_PASSWORD"; then
    abort "the setup link made no $ALICE_EMAIL who signs in"
fi

# The mail ports take app passwords only, so this is what every mail login of Alice's below sends.
read -r ALICE_KEY _ <<<"$(app_password "$JAR")"
if [ -z "$ALICE_KEY" ]; then abort "$ALICE_EMAIL could not make an app password"; fi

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
LOGIN_PROBES="2 3 4 5 6 10 11 15 18 31 33"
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
    code=$(verify_login "$ALICE_EMAIL" "$ALICE_KEY")
    if [ "$code" = "200" ]; then
        HAVE_LOGIN=1
        ok "the API accepts $ALICE_EMAIL"
    else
        fail "the API rejected $ALICE_EMAIL → HTTP $code (the app password of the account created at setup does not log in)"
    fi
fi

##############################################################################
header "Probe 2 — own sender is still accepted"
##############################################################################
if should_run 2 && [ "$HAVE_LOGIN" = 1 ]; then
    probe_submission "AUTH $ALICE_EMAIL + MAIL FROM <$ALICE_EMAIL>" \
        "$ALICE_EMAIL" "$ALICE_KEY" "$ALICE_EMAIL" accept
else
    skip_login_probe 2
fi

##############################################################################
header "Probe 3 — same-domain forged sender is rejected"
##############################################################################
if should_run 3 && [ "$HAVE_LOGIN" = 1 ]; then
    probe_submission "AUTH $ALICE_EMAIL + MAIL FROM <$SENDER_OTHER>" \
        "$ALICE_EMAIL" "$ALICE_KEY" "$SENDER_OTHER" reject
else
    skip_login_probe 3
fi

##############################################################################
header "Probe 4 — foreign forged sender is rejected"
##############################################################################
if should_run 4 && [ "$HAVE_LOGIN" = 1 ]; then
    probe_submission "AUTH $ALICE_EMAIL + MAIL FROM <$SENDER_FOREIGN>" \
        "$ALICE_EMAIL" "$ALICE_KEY" "$SENDER_FOREIGN" reject
else
    skip_login_probe 4
fi

##############################################################################
header "Probe 5 — an authenticated null sender is still accepted"
##############################################################################
# Delivery notifications and vacation replies must carry an empty envelope sender (RFC 3834), and
# the sender/login map (the API's mailbox map) gives <> no owner — so without the null_sender.regexp exemption the
# mismatch check 553s exactly the mail a client is required to send that way.
if should_run 5 && [ "$HAVE_LOGIN" = 1 ]; then
    probe_submission "AUTH $ALICE_EMAIL + MAIL FROM <>" \
        "$ALICE_EMAIL" "$ALICE_KEY" "" accept
else
    skip_login_probe 5
fi

##############################################################################
header "Probe 6 — a capitalised login and sender still own the lowercase address"
##############################################################################
# Postfix's SASL login is the stored address Dovecot names the session by, whatever case the
# client typed, so the case that varies is the sender's. The login/sender comparison must be
# case-insensitive, or every client that stores the address capitalised breaks. The mailbox map
# answers the stored address for a key in any case, and Postfix compares it with the login without case.
if should_run 6 && [ "$HAVE_LOGIN" = 1 ]; then
    MIXED_LOGIN=$(printf '%s' "$ALICE_EMAIL" | tr '[:lower:]' '[:upper:]')
    probe_submission "AUTH $MIXED_LOGIN + MAIL FROM <$MIXED_LOGIN>" \
        "$MIXED_LOGIN" "$ALICE_KEY" "$MIXED_LOGIN" accept
else
    skip_login_probe 6
fi

##############################################################################
header "Probe 7 — inbound port 25 never rejects a foreign sender"
##############################################################################
# The sender/login rule lives on the submission services only. If it ever leaks into main.cf,
# every message from the internet is refused, so this probe is the canary: a 553 here is the
# failure. No one holds probe@ on Postfix's own mydomain, so the recipient reply expected is 550 5.1.1.
# Sender restrictions run before recipient restrictions, so a leak would show up as a 553 first either way.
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
header "Probe 9 — per-IP SASL failure limit"
##############################################################################
# The route-level half of the story: a synthetic IP fills a count of its own, so this host's stays as it is. Probe 11
# proves the real SMTP path actually delivers a client IP.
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
header "Probe 10 — repeated bad AUTH fills the account's failure count, and its app password still signs in"
##############################################################################
# Saturates the per-email failure bucket (cap 10) over real SMTP. The API then answers a wrong password 429, and still
# takes the app password, which it checks before the count. One AUTH per connection, reply read before QUIT, and the
# 535s counted, because an abandoned attempt would leave the bucket one short and read as a regression in the limiter.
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
    limited=$(verify_login "$ALICE_EMAIL" "definitely-not-the-password")
    good=$(auth_plain "$ALICE_EMAIL" "$ALICE_KEY")
    anvil_reserve 2
    transcript=$(auth_once "$good")
    if printf '%s\n' "$transcript" | grep -q '^454'; then
        log "  454 on the first attempt (postfix's cached SASL connection); retrying once"
        transcript=$(auth_once "$good")
    fi
    if [ "$delivered" -lt 10 ]; then
        fail "only $delivered of 12 failures reached the API, short of the per-email cap of 10 — the spray, not the limiter, is what failed"
    elif [ "$limited" != 429 ]; then
        fail "a wrong password got $limited and not 429 after $delivered failures over SMTP, so the limiter did not engage"
    elif printf '%s\n' "$transcript" | grep -q '^235'; then
        ok "$delivered failures over SMTP fill the count (429), and the app password still signs in"
    else
        # A 450 here means postfix's own anvil AUTH rate limit answered first, not the API.
        fail "expected a 235 on the app password: $(oneline "$transcript")"
    fi
else
    skip_login_probe 10
fi

##############################################################################
header "Probe 11 — the client IP reaches the API through real SMTP AUTH"
##############################################################################
# Proves the chain the per-IP limit depends on: postfix reports the SMTP client as `rip`, dovecot exports it as
# TCPREMOTEIP, and eigen-checkpassword forwards it as `ip`, which the API counts a refusal under and writes in the
# security log. So the log's line for a refused login over SMTP must carry the address dovecot saw.
if should_run 11 && [ "$HAVE_LOGIN" = 1 ]; then
    # Never hardcode the address: it is the docker gateway, and the value differs between Docker Desktop and Linux.
    # Retried, because this very attempt can be one postfix abandons (see the notes in auth_once), and an abandoned
    # attempt reaches dovecot's log no more than the API.
    discover_user="ip-discover@probe.invalid"
    client_ip=""
    anvil_reserve 4
    for _ in 1 2 3 4; do
        auth_once "$(auth_plain "$discover_user" "wrongpassword")" >/dev/null
        client_ip=$(dc logs --tail=400 dovecot 2>&1 |
            grep -F "checkpassword($discover_user," |
            tail -1 |
            sed -n 's/.*checkpassword([^,]*,\([^,)]*\).*/\1/p' |
            tr -d '\r' || true)
        [ -n "$client_ip" ] && break
    done
    logged=$(api GET "/settings/security-log/$(date -u +%Y-%m-%d)" | grep -o '"via":"mail"[^}]*"reason":"no-account"[^}]*' || true)

    if [ -z "$client_ip" ]; then
        fail "dovecot logged no checkpassword line for $discover_user, so the client IP could not be discovered — look at: dc logs dovecot"
    elif printf '%s\n' "$logged" | grep -qF "\"ip\":\"$client_ip\""; then
        ok "a refused SMTP login is logged with the address dovecot saw, $client_ip"
    else
        fail "no refused mail login in the security log carries $client_ip: that address is not reaching the API (postfix rip → dovecot TCPREMOTEIP → checkpassword ip): $(oneline "$logged" | tail -c 300)"
    fi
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
    auth=$(auth_plain "$ALICE_EMAIL" "$ALICE_KEY")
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
    auth=$(auth_plain "$ALICE_EMAIL" "$ALICE_KEY")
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
header "Probe 24 — rspamd's spam lands in Junk without a notification, clean and forged mail in the Inbox"
##############################################################################
# From here on mail is delivered to Alice for real and read back through the API, so the parked queue of the probes
# before goes, with its defer_transports. Each message is found by its subject in the mailbox it should be in, and
# looked for in the one it should not be in. With add_header at 0, as in probe 19, rspamd calls the first message spam;
# with the override gone a plain message and one with a forged verdict, which Postfix strips, reach the Inbox.
# deliver_mail: drops what the probes before parked and lets mail go on to its mailbox.
deliver_mail() {
    dc exec -T postfix sh -c 'postsuper -d ALL; postconf -e defer_transports= && postfix reload' >/dev/null 2>&1 || true
}

# mail_id <mailbox> <subject>: the ID of Alice's message with that subject in that mailbox, as the API lists it. Any
# string fields between the two are skipped, so a field added to or dropped from the row does not hide the message.
mail_id() {
    api GET "/mail/$ADMIN_ID/mailbox/$1" |
        grep -o "\"id\":\"[^\"]*\",\"subject\":\"$2\"" | head -n 1 | cut -d'"' -f4 || true
}

# delivered_within <mailbox> <subject> <seconds>: its ID once it is there, or nothing.
delivered_within() {
    local id=''
    for _ in $(seq 1 "$3"); do
        id=$(mail_id "$1" "$2")
        [ -n "$id" ] && break
        sleep 1
    done
    printf '%s' "$id"
}

# stored_headers <id>: the header block of the message as Alice's mail store keeps it, each folded header on one line.
stored_headers() {
    { api GET "/mail/$ADMIN_ID/message/$1/download" | tr -d '\r' | awk '
/^$/ { exit }
/^[ \t]/ { sub(/^[ \t]+/, " "); line = line $0; next }
{ if (NR > 1) print line; line = $0 }
END { print line }'; } || true
}

# notified <text>: whether one of Alice's notifications holds that text.
notified() { api GET "/notifications/$ADMIN_ID" | grep -qF "$1"; }

# rspamd_spam_at_zero / rspamd_spam_restored: probe 19's override of add_header, on and off.
rspamd_spam_at_zero() {
    dc exec -T -u 0 rspamd sh -c 'echo "add_header = 0;" >/etc/rspamd/override.d/actions.conf && kill -HUP 1' >/dev/null 2>&1 || true
    sleep 5
}
rspamd_spam_restored() {
    dc exec -T -u 0 rspamd sh -c 'rm -f /etc/rspamd/override.d/actions.conf && kill -HUP 1' >/dev/null 2>&1 || true
    sleep 5
}

if should_run 24; then
    deliver_mail
    junk_from="junk-$RUN@pobox.com"
    junk_subject="rspamd-junk-probe-$RUN"
    clean_from="clean-$RUN@pobox.com"
    clean_subject="rspamd-clean-probe-$RUN"
    forged_subject="rspamd-forged-probe-$RUN"
    rspamd_spam_at_zero
    junk_sent=$(smtp25 "$(local_dialog "$junk_from" "$junk_subject")") || true
    junk_id=$(delivered_within Junk "$junk_subject" 60)
    rspamd_spam_restored
    junk_in_inbox=$(mail_id INBOX "$junk_subject")
    junk_headers=''
    if [ -n "$junk_id" ]; then junk_headers=$(stored_headers "$junk_id"); fi
    junk_notified=no
    if notified "$junk_from"; then junk_notified=yes; fi
    clean_sent=$(smtp25 "$(local_dialog "$clean_from" "$clean_subject")") || true
    clean_id=$(delivered_within INBOX "$clean_subject" 60)
    # New-mail notifications coalesce into one, which names the latest sender, so the clean one is read before the next.
    clean_notified=no
    for _ in 1 2 3 4 5; do
        if notified "$clean_from"; then
            clean_notified=yes
            break
        fi
        sleep 1
    done
    forged_sent=$(smtp25 "$(local_dialog "$SENDER_FOREIGN" "$forged_subject" 'X-Eigen-Spam: Yes')") || true
    forged_id=$(delivered_within INBOX "$forged_subject" 60)
    clean_in_junk=$(mail_id Junk "$clean_subject")$(mail_id Junk "$forged_subject")
    forged_headers=''
    if [ -n "$forged_id" ]; then forged_headers=$(stored_headers "$forged_id"); fi
    if [ -z "$junk_id" ]; then
        fail "the message rspamd calls spam never reached Alice's Junk (in her Inbox: '${junk_in_inbox:-no}'): $(oneline "$junk_sent")"
    elif [ -n "$junk_in_inbox" ]; then
        fail "the spam message is in Alice's Inbox as well as her Junk"
    elif ! printf '%s\n' "$junk_headers" | grep -qx 'X-Eigen-Spam: Yes' || ! printf '%s\n' "$junk_headers" | grep -q '^X-Spam-Status: '; then
        fail "the message in Junk carries no X-Eigen-Spam: Yes from rspamd: $(oneline "$junk_headers")"
    elif [ "$junk_notified" = yes ]; then
        fail "the message routed to Junk raised a new-mail notification"
    elif [ -z "$clean_id" ] || [ -z "$forged_id" ] || [ -n "$clean_in_junk" ]; then
        fail "with add_header back at 6, the clean message (Inbox: '${clean_id:-no}') or the forged verdict (Inbox: '${forged_id:-no}') did not land in the Inbox alone: $(oneline "$clean_sent $forged_sent")"
    elif printf '%s\n' "$forged_headers" | grep -qiE '^X-Eigen-Spam[[:space:]]*:' || ! printf '%s\n' "$forged_headers" | grep -q '^X-Spam-Status: '; then
        fail "the forged message was not scored without its verdict: $(oneline "$forged_headers")"
    elif [ "$clean_notified" != yes ]; then
        fail "the clean message raised no new-mail notification, so the silence of the spam one proves nothing"
    else
        ok "rspamd's spam is in Alice's Junk with no notification, and a clean message and a forged verdict are in her Inbox"
    fi
else
    skip "probe 24 not selected"
fi

##############################################################################
header "Probe 25 — a move into Junk and one from Junk to the Inbox teach rspamd, and undoing a report relearns the message"
##############################################################################
# Through the plain move route, as the mail app's Report spam, Not spam and folder picker send it: the folders alone
# say what rspamd learns. rspamd learns a message only with enough words, so each carries a paragraph of its own. The
# learn runs after the move answers, and /stat shows it only once rspamd next reads its counts from Valkey, up to about
# 20 s later, so the counts are polled. Moving the reported message back is the undo of Report spam: rspamd's learn
# cache knows the message and relearns it, so spam goes one down and ham one up. Which moves teach nothing is the API
# tests' job.
# learned: rspamd's learn counts for spam and ham, as "<spam> <ham>", read on the controller with the password.
learned() {
    dc exec -T -e PASS="$(env_of RSPAMD_PASSWORD)" eigen-api bun -e '
const stat = await (await fetch("http://rspamd:11334/stat", { headers: { Password: process.env.PASS } })).json();
const count = (symbol) => stat.statfiles?.find((file) => file.symbol === symbol)?.revision ?? "?";
console.log(`${count("BAYES_SPAM")} ${count("BAYES_HAM")}`);
' 2>/dev/null | tr -d '\r' || true
}

# learned_after <counts before> <seconds>: the counts once they differ from those, or as they are when the time is up.
learned_after() {
    local now="$1"
    for _ in $(seq 1 "$2"); do
        now=$(learned)
        [ "$now" != "$1" ] && break
        sleep 1
    done
    printf '%s' "$now"
}

# move <id> <mailbox> [owner ID]: the person in $JAR moves the message, as the mail app does; Alice's own by default.
move() {
    api PUT "/mail/${3:-$ADMIN_ID}/message/move" "{\"ids\":[\"$1\"],\"mailbox\":\"$2\"}" >/dev/null
}

# A message to Alice with this subject and body line, from another server on port 25.
long_dialog() {
    printf '%s' "EHLO $HELO_NAME\nMAIL FROM:<$SENDER_FOREIGN>\nRCPT TO:<$ALICE_EMAIL>\nDATA\nFrom: $SENDER_FOREIGN\nTo: $ALICE_EMAIL\nSubject: $1\n\n$2\n.\nQUIT\n"
}

if should_run 25; then
    deliver_mail
    spam_subject="rspamd-learn-spam-probe-$RUN"
    ham_subject="rspamd-learn-ham-probe-$RUN"
    # The ham message arrives while every message is spam, so Not spam has a message delivery filed in Junk.
    rspamd_spam_at_zero
    smtp25 "$(long_dialog "$ham_subject" "The garden committee meets on Saturday at ten to plan the spring planting, so bring seed catalogues, the soil test results and your ideas for the herb border near the gate.")" >/dev/null || true
    ham_id=$(delivered_within Junk "$ham_subject" 60)
    rspamd_spam_restored
    smtp25 "$(long_dialog "$spam_subject" "Cheap replica watches and miracle pills shipped overnight, claim your exclusive prize today, click the link before the offer expires and enter your card number to unlock the bonus.")" >/dev/null || true
    spam_id=$(delivered_within INBOX "$spam_subject" 60)
    start=$(learned)
    reported=''
    rescued=''
    if [ -n "$spam_id" ] && [ -n "$ham_id" ]; then
        move "$spam_id" Junk
        reported=$(learned_after "$start" 60)
        reported_in=$(mail_id Junk "$spam_subject")
        move "$ham_id" INBOX
        rescued=$(learned_after "$reported" 60)
        rescued_in=$(mail_id INBOX "$ham_subject")
        # The reported message back to the INBOX: the undo of Report spam.
        move "${reported_in:-$spam_id}" INBOX
        undone=$(learned_after "$rescued" 60)
        undone_in=$(mail_id INBOX "$spam_subject")
    fi
    read -r start_spam start_ham <<<"$start"
    read -r reported_spam reported_ham <<<"${reported:-? ?}"
    read -r rescued_spam rescued_ham <<<"${rescued:-? ?}"
    read -r undone_spam undone_ham <<<"${undone:-? ?}"
    if [ -z "$spam_id" ] || [ -z "$ham_id" ]; then
        fail "the two messages to learn never arrived (spam in Inbox '${spam_id:-no}', ham in Junk '${ham_id:-no}')"
    elif ! printf '%s' "$start" | grep -qE '^[0-9]+ [0-9]+$'; then
        fail "rspamd's /stat gave no learn counts for BAYES_SPAM and BAYES_HAM: '$start'"
    elif [ -z "${reported_in:-}" ] || [ -z "${rescued_in:-}" ]; then
        fail "a move did not land: reported '${reported_in:-no}', rescued '${rescued_in:-no}'"
    elif [ "$reported_spam" != $((start_spam + 1)) ] || [ "$reported_ham" != "$start_ham" ]; then
        fail "the move into Junk took the spam and ham counts from '$start' to '$reported', expected spam one up"
    elif [ "$rescued_ham" != $((start_ham + 1)) ] || [ "$rescued_spam" != "$reported_spam" ]; then
        fail "the move from Junk to the Inbox took the spam and ham counts from '$reported' to '$rescued', expected ham one up"
    elif [ -z "${undone_in:-}" ]; then
        fail "the reported message did not move back to the Inbox"
    elif [ "$undone_spam" != $((rescued_spam - 1)) ] || [ "$undone_ham" != $((rescued_ham + 1)) ]; then
        fail "undoing Report spam took the spam and ham counts from '$rescued' to '$undone', expected spam one down and ham one up"
    else
        ok "the move into Junk took spam from $start_spam to $reported_spam, the move from Junk to the Inbox took ham from $start_ham to $rescued_ham, and undoing the report moved one learn from spam to ham ('$rescued' to '$undone')"
    fi
else
    skip "probe 25 not selected"
fi

##############################################################################
header "Probe 26 — a DKIM-signed invitation from another domain reaches the calendar with rspamd running"
##############################################################################
# Normal signed mail, not a forgery test. The scratch install's Unbound serves a test domain and its key as local data,
# the way the sender's DNS would, and rspamd, which resolves through Unbound, finds the signature good (R_DKIM_ALLOW).
# OpenDKIM resolves keys itself, not through Unbound, so it reads the same key from a file (TestPublicKeys), which makes
# it take every key from there; no later probe reads a DKIM result. The message must reach the Inbox with exactly
# one Authentication-Results, OpenDKIM's dkim=pass with our authserv-id, none from rspamd, and become an event in
# Alice's calendar.
if should_run 26; then
    deliver_mail
    # A domain of this run, since Unbound keeps the first data it was given for a name.
    signer_domain="dkimprobe-$RUN.test"
    organizer="organizer@$signer_domain"
    invite_subject="rspamd-invite-probe-$RUN"
    invite_uid="invite-$RUN@$signer_domain"
    openssl genrsa -out "$SCRATCH/dkim-probe.key" 2048 >/dev/null 2>&1
    public_key=$(openssl rsa -in "$SCRATCH/dkim-probe.key" -pubout -outform DER 2>/dev/null | base64 | tr -d '\n')
    # A TXT string holds 255 characters at most, and a verifier joins the parts.
    txt=$(printf 'v=DKIM1; k=rsa; p=%s' "$public_key" | fold -w 200 | sed 's/.*/"&"/' | tr '\n' ' ')
    dc exec -T -u 0 -e DOMAIN="$signer_domain" -e TXT="$txt" unbound sh -c '
printf "server:\n    local-zone: \"%s.\" static\n    local-data: \"%s. A 192.0.2.1\"\n    local-data: \"%s. MX 10 %s.\"\n    local-data: '"'"'probe._domainkey.%s. TXT %s'"'"'\n" \
    "$DOMAIN" "$DOMAIN" "$DOMAIN" "$DOMAIN" "$DOMAIN" "$TXT" >>/etc/unbound/unbound.conf && kill -HUP 1' >/dev/null 2>&1 || true
    # OpenDKIM reads TestPublicKeys only at start, so it is stopped and started again with the line added.
    dc exec -T -u 0 -e DOMAIN="$signer_domain" -e KEY="v=DKIM1; k=rsa; p=$public_key" postfix sh -c '
printf "probe._domainkey.%s %s\n" "$DOMAIN" "$KEY" >/etc/opendkim/probe-keys &&
echo "TestPublicKeys /etc/opendkim/probe-keys" >>/etc/opendkim.conf &&
kill $(pidof opendkim) && while pidof opendkim >/dev/null; do sleep 0.2; done &&
opendkim -x /etc/opendkim.conf' >/dev/null 2>&1 || true
    sleep 3
    signed=$(dc exec -T -e KEY="$(cat "$SCRATCH/dkim-probe.key")" -e DOMAIN="$signer_domain" -e FROM="$organizer" \
        -e TO="$ALICE_EMAIL" -e SUBJECT="$invite_subject" -e UID_="$invite_uid" eigen-api bun -e '
const crypto = require("node:crypto");
const { KEY, DOMAIN, FROM, TO, SUBJECT, UID_ } = process.env;
const ics = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "METHOD:REQUEST", "PRODID:-//Probe//Calendar//EN", "BEGIN:VEVENT",
    `UID:${UID_}`, "SUMMARY:Signed probe meeting", "DTSTART:20270210T100000Z", "DTEND:20270210T110000Z",
    "DTSTAMP:20261201T090000Z", "SEQUENCE:0", "STATUS:CONFIRMED", `ORGANIZER;CN=Organizer:mailto:${FROM}`,
    `ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${TO}`, "END:VEVENT", "END:VCALENDAR",
].join("\r\n");
const body = [
    "--probe-boundary", "Content-Type: text/plain; charset=utf-8", "", "You are invited to the signed probe meeting.",
    "--probe-boundary", "Content-Type: text/calendar; method=REQUEST; charset=utf-8", "", ics, "--probe-boundary--", "",
].join("\r\n");
const headers = [
    ["From", FROM], ["To", TO], ["Subject", SUBJECT], ["Date", new Date().toUTCString()],
    ["Message-ID", `<${UID_}>`], ["MIME-Version", "1.0"], ["Content-Type", "multipart/mixed; boundary=\"probe-boundary\""],
];
// RFC 6376 relaxed canonicalization of the body and of one header.
const lines = body.split("\r\n").map((line) => line.replace(/[ \t]+/g, " ").replace(/ $/, ""));
while (lines.length && lines[lines.length - 1] === "") lines.pop();
const canonicalBody = lines.length ? lines.join("\r\n") + "\r\n" : "";
const canonicalHeader = (name, value) => `${name.toLowerCase()}:${value.replace(/\r\n/g, "").replace(/[ \t]+/g, " ").trim()}`;
const bodyHash = crypto.createHash("sha256").update(canonicalBody).digest("base64");
const signedNames = headers.map(([name]) => name.toLowerCase()).join(":");
const tags = `v=1; a=rsa-sha256; c=relaxed/relaxed; d=${DOMAIN}; s=probe; t=${Math.floor(Date.now() / 1000)}; h=${signedNames}; bh=${bodyHash}; b=`;
const data = headers.map(([name, value]) => canonicalHeader(name, value) + "\r\n").join("") + canonicalHeader("DKIM-Signature", tags);
const signature = crypto.sign("sha256", Buffer.from(data), KEY).toString("base64");
const message = [`DKIM-Signature: ${tags}${signature}`, ...headers.map(([name, value]) => `${name}: ${value}`), "", body];
process.stdout.write(message.join("\r\n").replaceAll("\r\n", "\n"));
' 2>&1 | tr -d '\r' || true)
    invite_sent=$(printf 'EHLO %s\nMAIL FROM:<%s>\nRCPT TO:<%s>\nDATA\n%s\n.\nQUIT\n' "$HELO_NAME" "$organizer" "$ALICE_EMAIL" "$signed" |
        nc -w 10 localhost "$PORT_SMTP" 2>/dev/null) || true
    invite_id=$(delivered_within INBOX "$invite_subject" 60)
    invite_in_junk=$(mail_id Junk "$invite_subject")
    invite_headers=''
    if [ -n "$invite_id" ]; then invite_headers=$(stored_headers "$invite_id"); fi
    results=$(printf '%s\n' "$invite_headers" | grep -i '^Authentication-Results:' || true)
    event=no
    for _ in $(seq 1 10); do
        if api GET "/calendar/$ADMIN_ID/event-range/1802131200/1802304000" | grep -qF "\"uid\":\"$invite_uid\""; then
            event=yes
            break
        fi
        sleep 1
    done
    if ! printf '%s\n' "$signed" | grep -q '^DKIM-Signature: '; then
        fail "the probe could not sign its invitation: $(oneline "$signed" | cut -c1-300)"
    elif [ -z "$invite_id" ]; then
        fail "the signed invitation never reached Alice's Inbox (in Junk: '${invite_in_junk:-no}'): $(oneline "$invite_sent")"
    elif ! printf '%s\n' "$invite_headers" | grep -q '^X-Spam-Status: '; then
        fail "rspamd did not score the signed invitation, so it was not tested with rspamd running: $(oneline "$invite_headers")"
    elif [ "$(printf '%s\n' "$results" | grep -c .)" != 1 ] || ! printf '%s\n' "$results" | grep -q "^Authentication-Results: $MAIL_DOMAIN;"; then
        fail "expected exactly one Authentication-Results, OpenDKIM's for $MAIL_DOMAIN: $(oneline "$results")"
    elif ! printf '%s\n' "$invite_headers" | grep -q "^X-Spamd-Result: .*R_DKIM_ALLOW(.*)\[$signer_domain:s=probe\]"; then
        fail "rspamd did not find the signature of $signer_domain good, so the key or the signing is wrong: $(oneline "$invite_headers")"
    elif ! printf '%s\n' "$results" | grep -q "dkim=pass .*header\.d=$signer_domain"; then
        fail "OpenDKIM did not verify $signer_domain's signature with the key from its test file: $(oneline "$results")"
    elif [ "$event" != yes ]; then
        fail "OpenDKIM verified the invitation and it is in the Inbox, but no event $invite_uid is in Alice's calendar"
    else
        ok "a REQUEST signed by $signer_domain, scored by rspamd, carries OpenDKIM's one dkim=pass and became an event in Alice's calendar"
    fi
else
    skip "probe 26 not selected"
fi

# doveadm_call <Authorization or empty> <commands>: doveadm's answer to eigen-api, the body, a space, the HTTP status.
# curl sends no header whose value is empty.
doveadm_call() {
    dc exec -T -e AUTH="$1" -e COMMANDS="$2" eigen-api sh -c 'curl -s -w " %{http_code}" -H "Authorization: $AUTH" \
        -H "Content-Type: application/json" -d "$COMMANDS" http://dovecot:8080/doveadm/v1' | tr -d '\r' || true
}

##############################################################################
header "Probe 27 — doveadm's API answers only the key setup wrote, on no host port"
##############################################################################
# The API ends a person's IMAP sessions through it. The Docker network is not private, so the key is the only lock, and
# it allows kick alone. A kick that finds no session ends with doveadm's exit code 68, which the API takes as success.
if should_run 27; then
    key=$(env_of DOVEADM_API_KEY)
    right="X-Dovecot-API $(printf '%s' "$key" | base64 | tr -d '\n')"
    kick="[[\"kick\",{\"mask\":\"nobody-$RUN@$MAIL_DOMAIN\"},\"t\"]]"
    kicked=$(doveadm_call "$right" "$kick")
    wrong=$(doveadm_call "X-Dovecot-API $(printf 'wrong-key' | base64 | tr -d '\n')" "$kick")
    bare=$(doveadm_call '' "$kick")
    basic=$(doveadm_call "Basic $(printf 'doveadm:anything' | base64 | tr -d '\n')" "$kick")
    who=$(doveadm_call "$right" '[["who",{},"t"]]')
    published=$(dc port dovecot 8080 2>/dev/null || true)
    if [ -z "$key" ]; then
        fail "setup wrote no DOVEADM_API_KEY to .env.production"
    elif [ "${kicked##* }" != 200 ] || ! printf '%s' "$kicked" | grep -q '"exitCode":68'; then
        fail "the right key's kick of nobody answered '$kicked', expected 200 with exit code 68"
    elif [ "${wrong##* }" != 401 ] || [ "${bare##* }" != 401 ]; then
        fail "a wrong key got '$wrong' and no key '$bare' from doveadm, expected 401"
    elif [ "${basic##* }" != 401 ]; then
        fail "Basic doveadm:anything got '$basic' from doveadm, expected 401"
    elif ! printf '%s' "$who" | grep -q '"type":"unAuthorized"'; then
        fail "who with the right key answered '$who', expected unAuthorized: the key allows more than kick"
    elif printf '%s' "$published" | grep -q ':[1-9]'; then
        fail "doveadm's port 8080 is published on the host: $published"
    else
        ok "doveadm kicks with DOVEADM_API_KEY (exit code 68 for no session), refuses a wrong key, none and Basic (401) and who with the key, and port 8080 is on no host port"
    fi
else
    skip "probe 27 not selected"
fi

# imap_idle <login> <password> <transcript>: a client that logs in over 993, selects the INBOX and idles, in the
# background. IDLE_WRITER and IDLE_CLIENT are the pids of its writer and its openssl. A fifo, since macOS's bash 3.2
# has no coproc.
imap_idle() {
    rm -f "$3" "$3.in"
    mkfifo "$3.in"
    {
        printf 'a1 LOGIN "%s" "%s"\n' "$1" "$2"
        sleep 2
        printf 'a2 SELECT INBOX\n'
        sleep 1
        printf 'a3 IDLE\n'
        sleep 120
    } >"$3.in" 2>/dev/null &
    IDLE_WRITER=$!
    openssl s_client -connect "localhost:$PORT_IMAPS" -quiet -crlf <"$3.in" >"$3" 2>/dev/null &
    IDLE_CLIENT=$!
}

# imap_idling <transcript…>: waits up to 30 s until every client of imap_idle is on IDLE.
imap_idling() {
    local transcript waiting
    for _ in $(seq 1 30); do
        waiting=no
        for transcript in "$@"; do grep -qs '^+ idling' "$transcript" || waiting=yes; done
        [ "$waiting" = no ] && return 0
        sleep 1
    done
    return 1
}

# imap_cut <client pid>: waits up to 10 s until the server has closed that client's connection.
imap_cut() {
    for _ in $(seq 1 10); do
        kill -0 "$1" 2>/dev/null || return 0
        sleep 1
    done
    return 1
}

# imap_stop <pid…>: ends what imap_idle started, the writers and the clients.
imap_stop() {
    local pid
    for pid in "$@"; do
        pkill -P "$pid" 2>/dev/null || true
        kill "$pid" 2>/dev/null || true
    done
    wait "$@" 2>/dev/null || true
}

# The IMAP commands on stdin, sent to port 993 as they are, with the server's answers on stdout.
imap_pipe() { openssl s_client -connect "localhost:$PORT_IMAPS" -quiet 2>/dev/null || true; }

# imap_session <login> <password> [commands]: logs in as a1, sends the commands, their \r\n included, and logs out.
imap_session() {
    { printf 'a1 LOGIN "%s" "%s"\r\n' "$1" "$2"; printf '%b' "${3:-}"; printf 'a9 LOGOUT\r\n'; } | imap_pipe
}

# imap_refused <transcript>: whether its login was refused as a wrong password. A login helper that can't reach the API
# answers NO too, but UNAVAILABLE.
imap_refused() { printf '%s\n' "$1" | grep -q '^a1 NO \[AUTHENTICATIONFAILED\]'; }

# imap_opened <transcript>: whether its login was taken.
imap_opened() { printf '%s\n' "$1" | grep -q '^a1 OK'; }

# The last 300 characters of a transcript, on one line.
transcript_tail() { oneline "$(tail -c 300 "$1" 2>/dev/null || true)"; }

##############################################################################
header "Probe 28 — a password reset cuts off an open IMAP client on IDLE, and only that person's"
##############################################################################
# Dovecot checks a password only at login, so the API kicks the person's sessions through doveadm. Bob logs in with his
# address in upper case: the login helper names the session by his stored address, which the kick's mask is.
if should_run 28; then
    bob_email="bob-kick-$RUN@$MAIL_DOMAIN"
    bob_id=$(person "Bob Kick" "$bob_email" "$SCRATCH/bob-kick")
    read -r bob_key _ <<<"$(app_password "$SCRATCH/bob-kick")"
    imap_idle "$(printf '%s' "$bob_email" | tr '[:lower:]' '[:upper:]')" "$bob_key" "$SCRATCH/imap-bob"
    bob_writer=$IDLE_WRITER bob_client=$IDLE_CLIENT
    imap_idle "$ALICE_EMAIL" "$ALICE_KEY" "$SCRATCH/imap-alice"
    alice_writer=$IDLE_WRITER alice_client=$IDLE_CLIENT
    idling=no
    if imap_idling "$SCRATCH/imap-bob" "$SCRATCH/imap-alice"; then idling=yes; fi
    reset='' bob_cut=no alice_on=no relogin=''
    if [ "$idling" = yes ]; then
        reset=$(api PUT "/settings/user/$bob_id/password" "{\"password\":\"probe-$RUN-bob-new-password\"}")
        if imap_cut "$bob_client"; then bob_cut=yes; fi
        if kill -0 "$alice_client" 2>/dev/null; then alice_on=yes; fi
        relogin=$(imap_session "$bob_email" "$bob_key")
    fi
    imap_stop "$bob_writer" "$alice_writer" "$bob_client" "$alice_client"
    if [ -z "$bob_id" ]; then
        fail "creating $bob_email in Admin gave no id"
    elif [ "$idling" != yes ]; then
        fail "the IMAP clients never reached IDLE in 30 s: Bob: $(transcript_tail "$SCRATCH/imap-bob") Alice: $(transcript_tail "$SCRATCH/imap-alice")"
    elif [ "$bob_cut" != yes ]; then
        fail "Bob's IMAP client was still connected 10 s after his password reset ($(oneline "$reset")): $(transcript_tail "$SCRATCH/imap-bob")"
    elif [ "$alice_on" != yes ]; then
        fail "Bob's password reset also cut off Alice's IMAP client: $(transcript_tail "$SCRATCH/imap-alice")"
    elif ! imap_refused "$relogin"; then
        fail "Bob's app password was not refused over IMAP after the reset: $(oneline "$relogin")"
    else
        ok "a password reset cut off Bob's IMAP client on IDLE ($(grep '^\* BYE' "$SCRATCH/imap-bob" | tr -d '\r' || true)), Alice's stayed, and his app password gets NO"
    fi
else
    skip "probe 28 not selected"
fi

# outside_dialog <subject> <recipient…>: another server's message on port 25, To the first recipient and Cc the rest,
# printing every reply. A recipient may carry RCPT parameters after a space ("bob@x NOTIFY=NEVER"), which the headers
# leave out. Without a subject it stops after RCPT TO.
outside_dialog() {
    local subject="$1" dialog rcpt address to='' cc=''
    shift
    dialog="EHLO $HELO_NAME\nMAIL FROM:<$SENDER_FOREIGN>\n"
    for rcpt in "$@"; do
        address="${rcpt%% *}"
        dialog+="RCPT TO:<$address>${rcpt#"$address"}\n"
        if [ -z "$to" ]; then to="$address"; else cc+=", $address"; fi
    done
    if [ -n "$subject" ]; then
        dialog+="DATA\nFrom: $SENDER_FOREIGN\nTo: $to\n"
        if [ -n "$cc" ]; then dialog+="Cc: ${cc#, }\n"; fi
        dialog+="Subject: $subject\n\nprobe\n.\n"
    fi
    smtp25 "${dialog}QUIT\n" 30 || true
}

# left_queue <subject>: waits up to 60 s until no copy of that message is left in Postfix's queue, so every recipient
# has had its delivery.
left_queue() {
    for _ in $(seq 1 60); do
        [ -z "$(queued_headers "$1")" ] && return 0
        sleep 1
    done
    return 1
}

# copies_of <cookie jar> <owner ID> <subject>: how many messages with that subject the person has in the Inbox and Junk.
copies_of() {
    local box found count=0
    for box in INBOX Junk; do
        found=$(curl -sk -b "$1" -H 'Origin: https://localhost' "$BASE/mail/$2/mailbox/$box" |
            grep -o "\"subject\":\"$3\"" | grep -c . || true)
        count=$((count + ${found:-0}))
    done
    printf '%s' "$count"
}

# copies_within <cookie jar> <owner ID> <subject>: the person's copies once there is one, or 0 after 30 seconds.
copies_within() {
    local count=0
    for _ in $(seq 1 30); do
        count=$(copies_of "$1" "$2" "$3")
        [ "$count" != 0 ] && break
        sleep 1
    done
    printf '%s' "$count"
}

# address_body <address> <copy|internal|mailbox>: the body that gives a team that address, for a copy to every member,
# for copies of inside mail alone, or for a mailbox of the team's own.
address_body() {
    local mailbox=false internal=false
    case "$2" in mailbox) mailbox=true ;; internal) internal=true ;; esac
    printf '{"address":"%s","mailbox":%s,"internalOnly":%s}' "$1" "$mailbox" "$internal"
}

# addressed_team <name> <address> <copy|internal|mailbox> <member ID…>: Alice makes the team with those members and
# gives it the address; prints the team's ID once the address took.
addressed_team() {
    local name="$1" address="$2" kind="$3" id member
    shift 3
    id=$(api POST /auth/organization/create-team "{\"name\":\"$name\",\"organizationId\":\"$ORG_ID\"}" | first_id)
    for member in "$@"; do
        api POST /auth/organization/add-team-member \
            "{\"teamId\":\"$id\",\"userId\":\"$member\",\"organizationId\":\"$ORG_ID\"}" >/dev/null
    done
    if api PUT "/team/team_$id/address" "$(address_body "$address" "$kind")" | grep -qF "\"address\":\"$address\""; then
        printf '%s' "$id"
    fi
}

# The people and teams the team address probes share, made once a run, so any PROBES subset has them: Sales (Bob and
# Carol) and Support (Bob) are open, Billing (Carol) is internal only; Alice was in Sales and left. TEAMS is ready once
# all of it took, with the teams' IDs in SALES_ID, SUPPORT_ID and BILLING_ID.
BOB_EMAIL="bob@$MAIL_DOMAIN"
CAROL_EMAIL="carol@$MAIL_DOMAIN"
BOB_JAR="$SCRATCH/session-bob"
CAROL_JAR="$SCRATCH/session-carol"
SALES="sales-$RUN@$MAIL_DOMAIN"
SUPPORT="support-$RUN@$MAIL_DOMAIN"
BILLING="billing-$RUN@$MAIL_DOMAIN"
TEAMS=''
team_people() {
    if [ -n "$TEAMS" ]; then return 0; fi
    ORG_ID=$(curl -sk "$BASE/p/config" | grep -o '"orgId":"[^"]*"' | cut -d'"' -f4 || true)
    BOB_ID=$(person Bob "$BOB_EMAIL" "$BOB_JAR")
    CAROL_ID=$(person Carol "$CAROL_EMAIL" "$CAROL_JAR")
    SALES_ID=$(addressed_team Sales "$SALES" copy "$BOB_ID" "$CAROL_ID" "$ADMIN_ID")
    api POST /auth/organization/remove-team-member \
        "{\"teamId\":\"$SALES_ID\",\"userId\":\"$ADMIN_ID\",\"organizationId\":\"$ORG_ID\"}" >/dev/null
    SUPPORT_ID=$(addressed_team Support "$SUPPORT" copy "$BOB_ID")
    BILLING_ID=$(addressed_team Billing "$BILLING" internal "$CAROL_ID")
    TEAMS=failed
    if [ -n "$BOB_ID" ] && [ -n "$CAROL_ID" ] && [ -n "$SALES_ID" ] && [ -n "$SUPPORT_ID" ] && [ -n "$BILLING_ID" ]; then
        TEAMS=ready
    fi
}

no_teams() { fail "Bob, Carol and the teams with their addresses could not be set up (Bob '${BOB_ID:-}', Carol '${CAROL_ID:-}')"; }

##############################################################################
header "Probe 29 — a name nobody holds on the mail domain is refused at RCPT, and the API's lookup port is not published"
##############################################################################
# Postfix asks the API about each recipient on the mail domain, so another server and the API itself get 550 5.1.1 for a
# name nobody holds, in a session that still takes Alice and postmaster@. eigen-api publishes no port, the lookup's
# included, and virtual_alias_domains is empty, so the queue never asks the API about a domain.
if should_run 29; then
    nobody="nobody-$RUN@$MAIL_DOMAIN"
    outside=$(outside_dialog '' "$nobody" "$ALICE_EMAIL" "postmaster@$MAIL_DOMAIN")
    from_api=$(smtp25_from_api "EHLO $HELO_NAME\nMAIL FROM:<$ALICE_EMAIL>\nRCPT TO:<$nobody>\nQUIT\n")
    published=$(docker inspect --format '{{range $port, $bound := .NetworkSettings.Ports}}{{if $bound}}{{$port}} {{end}}{{end}}' \
        "$(dc ps -q eigen-api | tr -d '\r')" 2>/dev/null || echo unknown)
    alias_domains=$(dc exec -T postfix postconf -h virtual_alias_domains | tr -d '\r' || echo unknown)
    if ! printf '%s\n' "$outside" | grep -q "^550 5\.1\.1 <$nobody>"; then
        fail "another server's RCPT TO:<$nobody> was not refused with 550 5.1.1: $(oneline "$outside")"
    elif [ "$(printf '%s\n' "$outside" | grep -c '^250 2\.1\.5' || true)" != 2 ]; then
        fail "the same session did not take both <$ALICE_EMAIL> and <postmaster@$MAIL_DOMAIN>: $(oneline "$outside")"
    elif ! printf '%s\n' "$from_api" | grep -q "^550 5\.1\.1 <$nobody>"; then
        fail "the API's own RCPT TO:<$nobody> was not refused with 550 5.1.1: $(oneline "$from_api")"
    elif [ -n "$published" ]; then
        fail "eigen-api publishes '$published' on the host, expected no port"
    elif [ -n "$alias_domains" ]; then
        fail "virtual_alias_domains is '$alias_domains', expected empty"
    else
        ok "<$nobody> gets 550 5.1.1 from another server and from the API, Alice and postmaster@ are taken, eigen-api publishes no port, and virtual_alias_domains is empty"
    fi
else
    skip "probe 29 not selected"
fi

##############################################################################
header "Probe 30 — another server reaches an open team address, and each member gets one copy"
##############################################################################
# Postfix expands Sales to its members with a mailbox here, Bob and Carol, so each gets the message once; Alice, who left
# the team, gets none.
if should_run 30; then
    deliver_mail
    team_people
    subject="team-open-probe-$RUN"
    sent=$(outside_dialog "$subject" "$SALES")
    left_queue "$subject" || true
    bob=$(copies_within "$BOB_JAR" "$BOB_ID" "$subject")
    carol=$(copies_within "$CAROL_JAR" "$CAROL_ID" "$subject")
    alice=$(copies_of "$JAR" "$ADMIN_ID" "$subject")
    if [ "$TEAMS" != ready ]; then
        no_teams
    elif ! printf '%s\n' "$sent" | grep -q '^250 2\.1\.5'; then
        fail "another server's RCPT TO:<$SALES> was not taken: $(oneline "$sent")"
    elif [ "$bob" != 1 ] || [ "$carol" != 1 ]; then
        fail "expected one copy each for Bob and Carol, found $bob and $carol: $(oneline "$sent")"
    elif [ "$alice" != 0 ]; then
        fail "Alice, who left Sales, got $alice copies"
    else
        ok "a message from another server to <$SALES> reached Bob and Carol once each, and not Alice, who left the team"
    fi
else
    skip "probe 30 not selected"
fi

##############################################################################
header "Probe 31 — an internal-only address refuses outside mail with 5.7.1, and a colleague outside the team reaches it"
##############################################################################
# Billing is internal only, with Carol alone. Another server gets 550 5.7.1 and the plain sentence for it, in a session
# that still takes Alice. Alice, who is not in Billing, writes to it through the web app, whose mail comes from the
# API's trusted network, and on 465 with her login; Carol gets both.
if should_run 31 && [ "$HAVE_LOGIN" = 1 ]; then
    deliver_mail
    team_people
    app_subject="team-internal-app-probe-$RUN"
    smtp_subject="team-internal-smtp-probe-$RUN"
    outside=$(outside_dialog '' "$BILLING" "$ALICE_EMAIL")
    app_sent=$(api POST "/mail/$ADMIN_ID/message/send" "{\"mail\":{\"subject\":\"$app_subject\",\"text\":\"probe\",\"to\":{\"value\":[{\"address\":\"$BILLING\",\"name\":\"Billing\"}],\"text\":\"$BILLING\"}}}")
    auth=$(auth_plain "$ALICE_EMAIL" "$ALICE_KEY")
    anvil_reserve 1
    smtp_sent=$(smtp465 "EHLO $HELO_NAME\nAUTH PLAIN $auth\nMAIL FROM:<$ALICE_EMAIL>\nRCPT TO:<$BILLING>\nDATA\nFrom: $ALICE_EMAIL\nTo: $BILLING\nSubject: $smtp_subject\n\nprobe\n.\nQUIT\n") || true
    left_queue "$app_subject" || true
    left_queue "$smtp_subject" || true
    carol_app=$(copies_within "$CAROL_JAR" "$CAROL_ID" "$app_subject")
    carol_smtp=$(copies_within "$CAROL_JAR" "$CAROL_ID" "$smtp_subject")
    if [ "$TEAMS" != ready ]; then
        no_teams
    elif ! printf '%s\n' "$outside" | grep -q "^550 5\.7\.1 <$BILLING>: .*This address only takes mail from inside the organization"; then
        fail "another server's RCPT TO:<$BILLING> was not refused with 550 5.7.1 and the sentence: $(oneline "$outside")"
    elif [ "$(printf '%s\n' "$outside" | grep -c '^250 2\.1\.5' || true)" != 1 ]; then
        fail "the same session did not take <$ALICE_EMAIL>: $(oneline "$outside")"
    elif ! printf '%s' "$app_sent" | grep -qF "\"subject\":\"$app_subject\"" || printf '%s' "$app_sent" | grep -qF '"failedRecipients":["'; then
        fail "the web app did not send Alice's mail to <$BILLING>: $(oneline "$app_sent" | cut -c1-300)"
    elif ! printf '%s\n' "$smtp_sent" | grep -q '^250 2\.0\.0'; then
        fail "Alice's mail to <$BILLING> on 465 was not queued: $(oneline "$smtp_sent")"
    elif [ "$carol_app" != 1 ] || [ "$carol_smtp" != 1 ]; then
        fail "Carol has $carol_app copies of the web app's mail and $carol_smtp of the one on 465, expected one each"
    else
        ok "another server gets 550 5.7.1 for <$BILLING>, and Alice, outside the team, reaches Carol there through the web app and on 465"
    fi
else
    skip_login_probe 31
fi

##############################################################################
header "Probe 32 — one copy for a member on Cc of a team mail and for a member of two teams, however the sender asks"
##############################################################################
# Bob is in Sales and Support, Carol in Sales alone. Cleanup drops a recipient it already has; with
# enable_original_recipient = no it compares the final address alone, ignoring case and the sender's DSN ORCPT and
# NOTIFY (cleanup_out_recipient.c, been_here_fixed on a BH_FLAG_FOLD table). So each of them gets one copy of a mail to
# Sales with Bob on Cc, also as Bob@ and with each RCPT carrying its own ORCPT and NOTIFY, and of a mail to Sales and
# Support, also with their own ORCPT and NOTIFY. Port 25 offers DSN, so another server may well send those.
if should_run 32; then
    deliver_mail
    team_people
    cased_bob="B${BOB_EMAIL#b}"
    cc="team-cc-probe-$RUN"
    cased="team-cased-probe-$RUN"
    dsn_cc="team-dsn-cc-probe-$RUN"
    two="team-two-probe-$RUN"
    dsn_two="team-dsn-two-probe-$RUN"
    sent=$(
        outside_dialog "$cc" "$SALES" "$BOB_EMAIL"
        outside_dialog "$cased" "$SALES" "$cased_bob"
        outside_dialog "$dsn_cc" "$SALES NOTIFY=FAILURE ORCPT=rfc822;$SALES" \
            "$BOB_EMAIL NOTIFY=FAILURE,DELAY ORCPT=rfc822;$BOB_EMAIL"
        outside_dialog "$two" "$SALES" "$SUPPORT"
        outside_dialog "$dsn_two" "$SALES NOTIFY=NEVER ORCPT=rfc822;$SALES" "$SUPPORT NOTIFY=FAILURE ORCPT=rfc822;$SUPPORT"
    )
    wrong=''
    for subject in "$cc" "$cased" "$dsn_cc" "$two" "$dsn_two"; do
        left_queue "$subject" || true
        bob=$(copies_within "$BOB_JAR" "$BOB_ID" "$subject")
        carol=$(copies_within "$CAROL_JAR" "$CAROL_ID" "$subject")
        if [ "$bob" != 1 ] || [ "$carol" != 1 ]; then wrong+="$subject: Bob $bob, Carol $carol; "; fi
    done
    if [ "$TEAMS" != ready ]; then
        no_teams
    elif [ "$(printf '%s\n' "$sent" | grep -c '^250 2\.1\.5' || true)" != 10 ]; then
        fail "another server's ten recipients were not all taken: $(oneline "$sent")"
    elif [ -n "$wrong" ]; then
        fail "expected one copy each for Bob and Carol, found ${wrong%; }"
    else
        ok "Bob and Carol got one copy each of a mail to Sales with Bob on Cc, also as <$cased_bob> and with DSN ORCPT and NOTIFY, and of one to Sales and Support, also with them"
    fi
else
    skip "probe 32 not selected"
fi

##############################################################################
header "Probe 33 — while the API is down, new mail waits at RCPT and queued mail still moves"
##############################################################################
# With eigen-api stopped Postfix can't ask who is behind an address, so another server's RCPT to Alice and a login's
# RCPT to an outside address both get 451, and the sender tries again. The login's names Alice herself: who may send
# from an address is looked up first. The login signs in before the stop, since
# signing in asks the API too. A message queued and held before the stop, then released, is routed with no lookup:
# it waits for its parked transport, not for the resolver. Once the API is back, Alice's mail is taken and lands.
# held_submission <marker file>: Alice signs in on 465 and sends her envelope once the file exists.
held_submission() {
    {
        printf 'EHLO %s\n' "$HELO_NAME"
        printf 'AUTH PLAIN %s\n' "$(auth_plain "$ALICE_EMAIL" "$ALICE_KEY")"
        for _ in $(seq 1 120); do
            [ -f "$1" ] && break
            sleep 1
        done
        printf 'MAIL FROM:<%s>\nRCPT TO:<%s>\nQUIT\n' "$ALICE_EMAIL" "$RCPT_PROBE"
    } | openssl s_client -connect "localhost:$PORT_SMTPS" -quiet -crlf 2>/dev/null || true
}

# queued_for <recipient>: Postfix's JSON line for the message it has for that recipient, or nothing.
queued_for() { dc exec -T postfix postqueue -j | tr -d '\r' | grep -F "\"$1\"" | head -n 1 || true; }

# postfix_log_since <line count>: Postfix's log after that many lines.
postfix_log_since() { dc logs --no-color --no-log-prefix postfix 2>&1 | tail -n +"$(($1 + 1))" || true; }

if should_run 33 && [ "$HAVE_LOGIN" = 1 ]; then
    held_rcpt="held-$RUN@example.com"
    back_subject="api-back-probe-$RUN"
    marker="$SCRATCH/api-stopped"
    park_mail
    dc exec -T -e FROM="postmaster@$MAIL_DOMAIN" -e TO="$held_rcpt" postfix sh -c \
        'printf "From: %s\nTo: %s\nSubject: held probe\n\nprobe\n" "$FROM" "$TO" | sendmail -f "$FROM" "$TO"' \
        >/dev/null 2>&1 || true
    held=''
    for _ in $(seq 1 30); do
        held=$(queued_for "$held_rcpt")
        printf '%s' "$held" | grep -q '"queue_name": *"deferred"' && break
        sleep 1
    done
    held_id=$(printf '%s' "$held" | sed -n 's/.*"queue_id": *"\([^"]*\)".*/\1/p')
    dc exec -T -e ID="$held_id" postfix sh -c 'postsuper -h "$ID"' >/dev/null 2>&1 || true
    held=$(queued_for "$held_rcpt")
    rm -f "$marker"
    anvil_reserve 1
    held_submission "$marker" >"$SCRATCH/held-submission.txt" &
    submission=$!
    sleep 3
    log_mark=$(dc logs --no-color --no-log-prefix postfix 2>&1 | wc -l | tr -d ' ')
    dc stop eigen-api >/dev/null 2>&1 || true
    touch "$marker"
    wait "$submission" || true
    submitted=$(tr -d '\r' <"$SCRATCH/held-submission.txt")
    down=$(outside_dialog '' "$ALICE_EMAIL")
    # The reload starts a queue manager that has no route of the message cached from before the stop, and its first scan
    # of the deferred queue takes the message, whose file is touched to make it due now. A flush would not do: postqueue
    # -f and -i unblock defer_transports, so the message would leave instead of waiting for its transport.
    dc exec -T -e ID="$held_id" postfix sh -c \
        'postsuper -H "$ID" && touch "$(find /var/spool/postfix/deferred -name "$ID")" && postfix reload' >/dev/null 2>&1 || true
    routed=''
    for _ in $(seq 1 30); do
        routed=$(postfix_log_since "$log_mark" | grep -F "$held_id: to=<$held_rcpt>" || true)
        [ -n "$routed" ] && break
        sleep 1
    done
    resolver_failures=$(postfix_log_since "$log_mark" | grep -cE 'virtual_alias_domains lookup failure|address resolver failure' || true)
    dc start eigen-api >/dev/null 2>&1 || true
    wait_api || true
    deliver_mail
    back=$(outside_dialog "$back_subject" "$ALICE_EMAIL")
    back_id=$(delivered_within INBOX "$back_subject" 60)
    if [ -z "$held_id" ] || ! printf '%s' "$held" | grep -q '"queue_name": *"hold"'; then
        fail "the message for <$held_rcpt> was not held in the queue: $(oneline "$held")"
    elif ! printf '%s\n' "$submitted" | grep -q '^235'; then
        fail "Alice's sign-in on 465 before the stop failed: $(oneline "$submitted")"
    elif ! printf '%s\n' "$submitted" | grep -q "^451 4\.3\.0 <$ALICE_EMAIL>"; then
        fail "with the API down, Alice's RCPT TO:<$RCPT_PROBE> on 465 did not get 451 4.3.0: $(oneline "$submitted")"
    elif ! printf '%s\n' "$down" | grep -q "^451 4\.3\.0 <$ALICE_EMAIL>" || printf '%s\n' "$down" | grep -q '^5'; then
        fail "with the API down, another server's RCPT TO:<$ALICE_EMAIL> did not get 451 4.3.0 alone: $(oneline "$down")"
    elif ! printf '%s\n' "$routed" | grep -q 'status=deferred' || [ "$resolver_failures" != 0 ]; then
        fail "the held message, released with the API down, did not wait for its transport alone ($resolver_failures resolver failures): $(oneline "$routed")"
    elif ! printf '%s\n' "$back" | grep -q '^250 2\.1\.5' || [ -z "$back_id" ]; then
        fail "with the API back, another server's mail to <$ALICE_EMAIL> was not taken and delivered: $(oneline "$back")"
    else
        ok "with the API down, port 25 and 465 answer 451 at RCPT and a released message is routed with no lookup; with it back, Alice's mail lands"
    fi
else
    skip_login_probe 33
fi

##############################################################################
header "Probe 34 — deactivating cuts off an open IMAP client and refuses the app password, and reactivating lets it in"
##############################################################################
# Deactivate keeps the app passwords but ends the sessions and kicks IMAP, as a reset does. Dovecot's and Postfix's
# logins ask the API, which refuses the account. Reactivate lets the same app password log in again.
if should_run 34; then
    dee_email="dee-$RUN@$MAIL_DOMAIN"
    dee_id=$(person Dee "$dee_email" "$SCRATCH/dee")
    read -r dee_key _ <<<"$(app_password "$SCRATCH/dee")"
    imap_idle "$dee_email" "$dee_key" "$SCRATCH/imap-dee"
    dee_writer=$IDLE_WRITER dee_client=$IDLE_CLIENT
    imap_idle "$ALICE_EMAIL" "$ALICE_KEY" "$SCRATCH/imap-alice-34"
    alice_writer=$IDLE_WRITER alice_client=$IDLE_CLIENT
    idling=no
    if imap_idling "$SCRATCH/imap-dee" "$SCRATCH/imap-alice-34"; then idling=yes; fi
    deactivated='' dee_cut=no alice_on=no imap_login='' submission='' reactivated='' relogin=''
    if [ "$idling" = yes ]; then
        deactivated=$(api PUT "/settings/user/$dee_id/active" '{"active":false}')
        if imap_cut "$dee_client"; then dee_cut=yes; fi
        if kill -0 "$alice_client" 2>/dev/null; then alice_on=yes; fi
        imap_login=$(imap_session "$dee_email" "$dee_key")
        anvil_reserve 1
        submission=$(smtp465 "EHLO $HELO_NAME\nAUTH PLAIN $(auth_plain "$dee_email" "$dee_key")\nQUIT\n") || true
        reactivated=$(api PUT "/settings/user/$dee_id/active" '{"active":true}')
        relogin=$(imap_session "$dee_email" "$dee_key")
    fi
    imap_stop "$dee_writer" "$alice_writer" "$dee_client" "$alice_client"
    if [ -z "$dee_id" ]; then
        fail "creating $dee_email in Admin gave no id"
    elif [ "$idling" != yes ]; then
        fail "the IMAP clients never reached IDLE in 30 s: Dee: $(transcript_tail "$SCRATCH/imap-dee") Alice: $(transcript_tail "$SCRATCH/imap-alice-34")"
    elif ! printf '%s' "$deactivated" | grep -q '"success":true'; then
        fail "Deactivate did not answer success: $(oneline "$deactivated")"
    elif [ "$dee_cut" != yes ]; then
        fail "Dee's IMAP client was still connected 10 s after Deactivate: $(transcript_tail "$SCRATCH/imap-dee")"
    elif [ "$alice_on" != yes ]; then
        fail "deactivating Dee also cut off Alice's IMAP client: $(transcript_tail "$SCRATCH/imap-alice-34")"
    elif ! imap_refused "$imap_login"; then
        fail "Dee's app password was not refused over IMAP while deactivated: $(oneline "$imap_login")"
    elif ! printf '%s\n' "$submission" | grep -q '^535'; then
        fail "Dee's app password still signs in on 465 while deactivated: $(oneline "$submission")"
    elif ! printf '%s' "$reactivated" | grep -q '"success":true'; then
        fail "Reactivate did not answer success: $(oneline "$reactivated")"
    elif ! imap_opened "$relogin"; then
        fail "Dee's app password does not log in over IMAP after Reactivate: $(oneline "$relogin")"
    else
        ok "Deactivate cut off Dee's IMAP client on IDLE, Alice's stayed, her app password got NO and 535, and Reactivate let the same one in"
    fi
else
    skip "probe 34 not selected"
fi

##############################################################################
header "Probe 35 — a folder a mail app deletes over IMAP leaves search and the storage count"
##############################################################################
# No watcher sees a custom folder, so a listing of the mailboxes syncs it, at most once a minute per folder.
if should_run 35; then
    gone_folder="Gone-$RUN"
    gone_word="vanishprobe$RUN"
    gone_body=$(for _ in $(seq 1 200); do printf 'filler line of the deleted folder probe, kept to make the size move\r\n'; done)
    gone_message=$(printf 'From: probe@example.com\r\nTo: %s\r\nSubject: %s\r\nMessage-ID: <%s@probe>\r\n\r\n%s' \
        "$ALICE_EMAIL" "$gone_word" "$gone_word" "$gone_body")
    alice_id=$(session_user)
    search_hits() { api GET "/search/$alice_id?q=$gone_word&sources=mail" | grep -o "\"subject\":\"$gone_word\"" | grep -c . || true; }
    used_bytes() { api GET "/home/$alice_id/size" | sed -n 's/.*"homeData":{"used":\([0-9]*\).*/\1/p'; }
    created=$(imap_session "$ALICE_EMAIL" "$ALICE_KEY" "a2 CREATE \"$gone_folder\"\r\na3 APPEND \"$gone_folder\" {${#gone_message}+}\r\n$gone_message\r\n")
    found_before=0
    for _ in $(seq 1 30); do
        api GET "/mail/$alice_id/mailboxes" >/dev/null
        found_before=$(search_hits)
        [ "$found_before" = 1 ] && break
        sleep 1
    done
    used_before=$(used_bytes)
    deleted=$(imap_session "$ALICE_EMAIL" "$ALICE_KEY" "a2 DELETE \"$gone_folder\"\r\n")
    found_after=1
    for _ in $(seq 1 90); do
        api GET "/mail/$alice_id/mailboxes" >/dev/null
        found_after=$(search_hits)
        [ "$found_after" = 0 ] && break
        sleep 1
    done
    used_after=$(used_bytes)
    if [ -z "$alice_id" ]; then
        fail "Alice's session names no user"
    elif ! printf '%s\n' "$created" | grep -q '^a3 OK'; then
        fail "creating and filling $gone_folder over IMAP failed: $(oneline "$created")"
    elif [ "$found_before" != 1 ]; then
        fail "search never found the message in $gone_folder before the delete ($found_before hits)"
    elif ! printf '%s\n' "$deleted" | grep -q '^a2 OK'; then
        fail "deleting $gone_folder over IMAP failed: $(oneline "$deleted")"
    elif [ "$found_after" != 0 ]; then
        fail "search still finds the message of deleted $gone_folder after 90 s of listings"
    elif [ -z "$used_before" ] || [ -z "$used_after" ] || [ "$used_after" -ge "$used_before" ]; then
        fail "the storage count did not drop after the delete: $used_before before, $used_after after"
    else
        ok "a folder deleted over IMAP left search and the storage count ($used_before → $used_after bytes)"
    fi
else
    skip "probe 35 not selected"
fi

# The team mailbox the last probes share, made once a run: Desk, with Bob and Carol in it and Alice, the admin, outside.
# Bob and Carol each have an app password, as Alice does. MAILBOX is ready once all of it took.
DESK="desk-$RUN@$MAIL_DOMAIN"
MAILBOX=''
team_mailbox() {
    if [ -n "$MAILBOX" ]; then return 0; fi
    team_people
    DESK_ID=$(addressed_team Desk "$DESK" mailbox "$BOB_ID" "$CAROL_ID")
    read -r BOB_KEY BOB_KEY_ID <<<"$(app_password "$BOB_JAR")"
    read -r CAROL_KEY _ <<<"$(app_password "$CAROL_JAR")"
    MAILBOX=failed
    if [ "$TEAMS" = ready ] && [ -n "$DESK_ID" ] && [ -n "$BOB_KEY_ID" ] && [ -n "$CAROL_KEY" ]; then
        MAILBOX=ready
    fi
}

no_mailbox() { fail "Bob, Carol, the team mailbox <$DESK> and the app passwords could not be set up (team '${DESK_ID:-}', teams $TEAMS)"; }

# imap_append <tag> <subject>: the APPEND of a small message to the INBOX, without its closing \r\n.
imap_append() {
    local message
    message=$(printf 'From: probe@example.com\r\nSubject: %s\r\n\r\nprobe' "$2")
    printf '%s APPEND INBOX {%s+}\r\n%s' "$1" "${#message}" "$message"
}

# mail_files <start of a subject>: each message file in any person's or team's Maildir whose subject starts with that, as
# "<home|team>/<ID> <folder> <subject> <flags>".
mail_files() {
    dc exec -T -e SUBJECT="$1" eigen-api sh -c \
        'cd /app/data && grep -r -m1 -H --include="*,S=*" "^Subject: $SUBJECT" home team' 2>/dev/null | tr -d '\r' |
        sed -nE -e 's#/Maildir/(cur|new)/#/Maildir/.INBOX/\1/#' \
            -e 's#^([^/]+/[^/]+)/eigen\.mail/Maildir/\.([^/]+)/(cur|new)/[^:]+(:2,([A-Za-z]*))?:Subject: (.*)$#\1 \2 \6 \5#p' |
        sort || true
}

# mail_owners <subject>: whose Maildirs hold it, one name a copy, on one line.
mail_owners() { mail_files "$1" | cut -d' ' -f1 | sort | tr '\n' ' '; }

##############################################################################
header "Probe 36 — mail to a team mailbox lands once, in the team's Maildir alone, and copies still reach a team's members"
##############################################################################
# One message goes to Desk alone, another to Desk and to Sales, whose mail is a copy to every member. The files on disk
# are counted over every Maildir of the server, so a copy in any folder of anybody shows.
if should_run 36; then
    deliver_mail
    team_mailbox
    alone_subject="mailbox-alone-probe-$RUN"
    both_subject="mailbox-and-copies-probe-$RUN"
    alone_sent=$(outside_dialog "$alone_subject" "$DESK")
    both_sent=$(outside_dialog "$both_subject" "$DESK" "$SALES")
    left_queue "$alone_subject" || true
    left_queue "$both_subject" || true
    alone=$(mail_owners "$alone_subject")
    both=$(mail_owners "$both_subject")
    both_expected=$(printf '%s\n' "home/$BOB_ID" "home/$CAROL_ID" "team/$DESK_ID" | sort | tr '\n' ' ')
    listed=$(copies_within "$BOB_JAR" "team_$DESK_ID" "$alone_subject")
    if [ "$MAILBOX" != ready ]; then
        no_mailbox
    elif [ "$alone" != "team/$DESK_ID " ]; then
        fail "expected the mail to <$DESK> in team/$DESK_ID alone, found it in '$alone': $(oneline "$alone_sent")"
    elif [ "$both" != "$both_expected" ]; then
        fail "expected the mail to <$DESK> and <$SALES> in '$both_expected', found it in '$both': $(oneline "$both_sent")"
    elif [ "$listed" != 1 ]; then
        fail "the API shows Bob $listed copies in the team mailbox, expected 1"
    else
        ok "mail to <$DESK> is one file, in the team's Maildir, which Bob sees through the API, and <$SALES> still copies to Bob and Carol"
    fi
else
    skip "probe 36 not selected"
fi

##############################################################################
header "Probe 37 — only a member's app password opens the team mailbox over IMAP"
##############################################################################
# Bob logs in as the team and files a message, which must land in the team's Maildir. Alice's app password opens her own
# mailbox, so its refusal at the team's is about the team. Bob's account password opens neither.
if should_run 37; then
    team_mailbox
    login_subject="mailbox-login-probe-$RUN"
    opened=$(imap_session "$DESK" "$BOB_KEY" "$(imap_append a2 "$login_subject")\r\n")
    filed=$(mail_owners "$login_subject")
    account_own=$(imap_session "$BOB_EMAIL" "$ACCOUNT_PASSWORD")
    account=$(imap_session "$DESK" "$ACCOUNT_PASSWORD")
    outsider_own=$(imap_session "$ALICE_EMAIL" "$ALICE_KEY")
    outsider=$(imap_session "$DESK" "$ALICE_KEY")
    if [ "$MAILBOX" != ready ]; then
        no_mailbox
    elif ! imap_opened "$opened" || [ "$filed" != "team/$DESK_ID " ]; then
        fail "Bob's app password did not file a message in team/$DESK_ID as <$DESK> (found in '$filed'): $(oneline "$opened")"
    elif ! imap_opened "$outsider_own"; then
        fail "Alice's app password does not open her own mailbox, so a refusal proves nothing: $(oneline "$outsider_own")"
    elif ! imap_refused "$account_own" || ! imap_refused "$account"; then
        fail "Bob's account password was not refused at his own mailbox and at <$DESK>: $(oneline "$account_own $account")"
    elif ! imap_refused "$outsider"; then
        fail "the app password of Alice, who is not in the team, was not refused at <$DESK>: $(oneline "$outsider")"
    else
        ok "Bob's app password opens the team's Maildir as <$DESK>; Alice's app password is refused there, and his account password there and at his own"
    fi
else
    skip "probe 37 not selected"
fi

##############################################################################
header "Probe 38 — a member sends as the team only when signed in as the team"
##############################################################################
if should_run 38; then
    team_mailbox
    if [ "$MAILBOX" != ready ]; then
        no_mailbox
    else
        anvil_reserve 3
        probe_submission "AUTH <$DESK> with Bob's app password + MAIL FROM <$DESK>" "$DESK" "$BOB_KEY" "$DESK" accept
        probe_submission "AUTH <$DESK> with Bob's app password + MAIL FROM <$BOB_EMAIL>" "$DESK" "$BOB_KEY" "$BOB_EMAIL" reject
        probe_submission "AUTH <$BOB_EMAIL> with Bob's app password + MAIL FROM <$DESK>" "$BOB_EMAIL" "$BOB_KEY" "$DESK" reject
    fi
else
    skip "probe 38 not selected"
fi

##############################################################################
header "Probe 39 — 12 IMAP clients of one team mailbox stay open from one IP"
##############################################################################
# Dovecot allows 10 sessions per login and IP by default, and every member signs in as the team's one address. Its log
# must show one client IP, or the limit was not tested.
if should_run 39; then
    team_mailbox
    pids=() clients=() transcripts=()
    for i in $(seq 1 12); do
        key=$BOB_KEY
        if [ $((i % 2)) = 0 ]; then key=$CAROL_KEY; fi
        imap_idle "$DESK" "$key" "$SCRATCH/imap-desk-$i"
        pids+=("$IDLE_WRITER" "$IDLE_CLIENT")
        clients+=("$IDLE_CLIENT")
        transcripts+=("$SCRATCH/imap-desk-$i")
    done
    imap_idling "${transcripts[@]}" || true
    sleep 3
    open=0
    for i in $(seq 0 11); do
        if kill -0 "${clients[$i]}" 2>/dev/null && grep -qs '^+ idling' "${transcripts[$i]}"; then open=$((open + 1)); fi
    done
    ips=$(dc logs --no-color dovecot 2>&1 | grep -F "Login: user=<$DESK>" | tail -n 12 |
        sed -n 's/.*rip=\([^,]*\),.*/\1/p' | sort -u | tr '\n' ' ' || true)
    imap_stop "${pids[@]}"
    if [ "$MAILBOX" != ready ]; then
        no_mailbox
    elif [ "$open" != 12 ]; then
        fail "$open of 12 IMAP clients on <$DESK> stayed open: $(oneline "$(grep -h '^a1 NO\|^\* BYE' "${transcripts[@]}" | sort -u || true)")"
    elif [ "$(printf '%s' "$ips" | wc -w | tr -d ' ')" != 1 ]; then
        fail "Dovecot saw the clients come from '$ips', not from one IP, so its limit was not tested"
    else
        ok "12 IMAP clients on <$DESK> from ${ips% } are open at once"
    fi
else
    skip "probe 39 not selected"
fi

##############################################################################
header "Probe 40 — two IMAP clients and the API write one team mailbox at once, and every message is there once"
##############################################################################
# In each of 24 rounds, each of the three writers files a message of its own in the INBOX, marks it read and starred, and
# then leaves it, moves it to the Archive or deletes it; and all three put a flag of their own on one shared message. So
# the end state is known: the files with their flags, the API's lists and what a new IMAP client reads must all match
# it. No message is moved by one writer while another flags it, the one race IMAP.md accepts a duplicate for. The IMAP
# writers log in first and wait for a marker, so the three start together, and pause in each round, to stay as slow as
# the API's.
BOX="box-$RUN"
ROUNDS=$(seq -w 1 24)

# imap_ask <transcript> <tag> <command>: sends the command and waits for its answer there, as a mail app does. Dovecot may
# finish a later command first, and $ would then be another SEARCH's messages.
imap_ask() {
    printf '%s %s\r\n' "$2" "$3"
    for _ in $(seq 1 240); do
        if grep -q "^$2 " "$1"; then return; fi
        sleep 0.25
    done
}

# imap_writer <name> <app password> <flag for the shared messages> <marker file> <transcript>: $ goes to the last
# SEARCH's messages.
imap_writer() {
    local n own append
    {
        printf 'a1 LOGIN "%s" "%s"\r\na2 SELECT INBOX\r\n' "$DESK" "$2"
        for _ in $(seq 1 60); do
            [ -f "$4" ] && break
            sleep 0.5
        done
        for n in $ROUNDS; do
            own="$BOX-$1-$n"
            append=$(imap_append "b$n" "$own")
            imap_ask "$5" "b$n" "${append#* }"
            imap_ask "$5" "d$n" "SEARCH RETURN (SAVE) SUBJECT \"$own\""
            imap_ask "$5" "e$n" 'STORE $ +FLAGS (\Seen \Flagged)'
            case $((10#$n % 3)) in
                1) imap_ask "$5" "f$n" 'MOVE $ Archive' ;;
                2)
                    imap_ask "$5" "f$n" 'STORE $ +FLAGS (\Deleted)'
                    imap_ask "$5" "g$n" 'EXPUNGE'
                    ;;
            esac
            imap_ask "$5" "h$n" "SEARCH RETURN (SAVE) SUBJECT \"$BOX-shared-$n\""
            imap_ask "$5" "i$n" "STORE \$ +FLAGS ($3)"
            sleep 0.2
        done
        printf 'a9 LOGOUT\r\n'
    } | imap_pipe
}

# box_import <subject>: Bob imports a message into the team's INBOX; prints its ID.
box_import() {
    api POST "/mail/team_$DESK_ID/import" "$(printf 'From: probe@example.com\r\nSubject: %s\r\n\r\nprobe' "$1")" | first_id
}

# api_writer: the same rounds through the API, with the shared messages' IDs in SHARED.
api_writer() {
    local n id shared=0 mail="/mail/team_$DESK_ID/message"
    for n in $ROUNDS; do
        id=$(box_import "$BOX-api-$n")
        api PUT "$mail/flags" "{\"ids\":[\"$id\"],\"read\":true,\"flagged\":true}"
        case $((10#$n % 3)) in
            1) move "$id" Archive "team_$DESK_ID" ;;
            2) api POST "$mail/delete" "{\"ids\":[\"$id\"]}" ;;
        esac
        api PUT "$mail/flags" "{\"ids\":[\"${SHARED[$shared]}\"],\"read\":true}"
        shared=$((shared + 1))
    done
}

# box_by_api / box_by_imap: "<folder> <subject>" of the probe's messages, as the API lists them and as IMAP reads them.
box_by_api() {
    local box
    api GET "/mail/team_$DESK_ID/mailboxes" >/dev/null
    for box in INBOX Archive; do
        api GET "/mail/team_$DESK_ID/mailbox/$box?limit=500" | grep -o "\"subject\":\"$BOX-[^\"]*\"" | cut -d'"' -f4 |
            sed "s/^/$box /" || true
    done | sort
}
box_by_imap() {
    local box
    for box in INBOX Archive; do
        imap_session "$DESK" "$BOB_KEY" "a2 SELECT $box\r\na3 FETCH 1:* (BODY.PEEK[HEADER.FIELDS (SUBJECT)])\r\n" |
            tr -d '\r' | sed -n "s/^Subject: \($BOX-.*\)/$box \1/p"
    done | sort
}

# unlike <expected> <found>: the lines in one alone, "<" for a missing one and ">" for one too many; empty when equal.
unlike() { oneline "$(diff <(printf '%s\n' "$1") <(printf '%s\n' "$2") | grep '^[<>]' || true)" | cut -c1-600; }

if should_run 40; then
    team_mailbox
    SHARED=()
    expected=$(for n in $ROUNDS; do
        echo "team/$DESK_ID INBOX $BOX-shared-$n FRS"
        for writer in a b api; do
            case $((10#$n % 3)) in
                (0) echo "team/$DESK_ID INBOX $BOX-$writer-$n FS" ;;
                (1) echo "team/$DESK_ID Archive $BOX-$writer-$n FS" ;;
            esac
        done
    done | sort)
    expected_list=$(printf '%s\n' "$expected" | cut -d' ' -f2,3 | sort)
    files='' listed='' read_back='' selected=no
    if [ "$MAILBOX" = ready ]; then
        # As an open Mail app does, so the API watches the folders while the IMAP clients write.
        JAR="$BOB_JAR" api GET "/mail/team_$DESK_ID/mailboxes" >/dev/null
        for n in $ROUNDS; do SHARED+=("$(JAR="$BOB_JAR" box_import "$BOX-shared-$n")"); done
        marker="$SCRATCH/box-start"
        rm -f "$marker"
        imap_writer a "$BOB_KEY" '\Flagged' "$marker" "$SCRATCH/box-a" >"$SCRATCH/box-a" &
        writer_a=$!
        imap_writer b "$CAROL_KEY" '\Answered' "$marker" "$SCRATCH/box-b" >"$SCRATCH/box-b" &
        writer_b=$!
        for _ in $(seq 1 25); do
            if grep -qs '^a2 OK' "$SCRATCH/box-a" && grep -qs '^a2 OK' "$SCRATCH/box-b"; then
                selected=yes
                break
            fi
            sleep 1
        done
        touch "$marker"
        JAR="$BOB_JAR" api_writer >"$SCRATCH/box-api"
        wait "$writer_a" "$writer_b" || true
        files=$(mail_files "$BOX-")
        # The API learns of the last IMAP changes from its watchers, a moment later.
        for _ in $(seq 1 30); do
            listed=$(JAR="$BOB_JAR" box_by_api)
            [ "$listed" = "$expected_list" ] && break
            sleep 1
        done
        read_back=$(box_by_imap)
    fi
    refused=$(grep -hE '^[a-i][0-9]+ (NO|BAD)' "$SCRATCH/box-a" "$SCRATCH/box-b" 2>/dev/null | head -n 3 || true)
    if [ "$MAILBOX" != ready ]; then
        no_mailbox
    elif [ "$selected" != yes ]; then
        fail "the two IMAP writers did not both open the team's INBOX: $(transcript_tail "$SCRATCH/box-a") $(transcript_tail "$SCRATCH/box-b")"
    elif [ "$files" != "$expected" ]; then
        fail "the team's Maildir is not what the three writers left (< missing, > too many): $(unlike "$expected" "$files") IMAP refusals: $(oneline "$refused")"
    elif [ "$listed" != "$expected_list" ]; then
        fail "the files are right, but after 30 s the API lists others (< missing, > too many): $(unlike "$expected_list" "$listed")"
    elif [ "$read_back" != "$expected_list" ]; then
        fail "the files are right, but a new IMAP client reads others (< missing, > too many): $(unlike "$expected_list" "$read_back")"
    else
        ok "after 24 rounds by two IMAP clients and the API at once, the files with their flags, the API and IMAP all show the same $(printf '%s\n' "$expected" | grep -c .) messages, each once"
    fi
else
    skip "probe 40 not selected"
fi

##############################################################################
header "Probe 41 — whatever ends a member's access, or the mailbox, cuts off the open IMAP client and refuses the next login"
##############################################################################
# Five ends, each on a client that idles on the team mailbox. After each one a login that should still work must work, so
# a refusal is not a Dovecot or a mailbox that broke; and what the next end needs is put back. Runs after the other team
# mailbox probes, since it deletes Bob's app password.
# access_ends <what> <app password> <method> <path> <json>: opens the client, makes the call, and adds to WRONG what
# still works after it.
WRONG=''
access_ends() {
    local transcript="$SCRATCH/imap-access-ends" answer relogin
    imap_idle "$DESK" "$2" "$transcript"
    if imap_idling "$transcript"; then
        answer=$(api "$3" "$4" "$5")
        if ! imap_cut "$IDLE_CLIENT"; then WRONG+="$1: the open client stayed ($(oneline "$answer" | cut -c1-200)); "; fi
        relogin=$(imap_session "$DESK" "$2")
        if ! imap_refused "$relogin"; then WRONG+="$1: the next login was not refused ($(oneline "$relogin" | cut -c1-200)); "; fi
    else
        WRONG+="$1: the client never reached IDLE ($(transcript_tail "$transcript")); "
    fi
    imap_stop "$IDLE_WRITER" "$IDLE_CLIENT"
}

# still_opens <after what> <login> <app password>: adds to WRONG when that login is refused.
still_opens() {
    local transcript
    transcript=$(imap_session "$2" "$3")
    if ! imap_opened "$transcript"; then WRONG+="$1: <$2> no longer opens ($(oneline "$transcript" | cut -c1-200)); "; fi
}

if should_run 41; then
    team_mailbox
    if [ "$MAILBOX" = ready ]; then
        front="front-$RUN@$MAIL_DOMAIN"
        address_path="/team/team_$DESK_ID/address"
        membership="{\"teamId\":\"$DESK_ID\",\"userId\":\"$BOB_ID\",\"organizationId\":\"$ORG_ID\"}"

        access_ends 'Bob leaves the team' "$BOB_KEY" POST /auth/organization/remove-team-member "$membership"
        still_opens 'Bob left the team, Carol did not' "$DESK" "$CAROL_KEY"
        api POST /auth/organization/add-team-member "$membership" >/dev/null

        access_ends 'Carol is deactivated' "$CAROL_KEY" PUT "/settings/user/$CAROL_ID/active" '{"active":false}'
        still_opens 'Carol is deactivated, Bob is back' "$DESK" "$BOB_KEY"
        api PUT "/settings/user/$CAROL_ID/active" '{"active":true}' >/dev/null

        access_ends 'the address changes' "$BOB_KEY" PUT "$address_path" "$(address_body "$front" mailbox)"
        still_opens 'the address changed' "$front" "$BOB_KEY"
        api PUT "$address_path" "$(address_body "$DESK" mailbox)" >/dev/null

        access_ends 'the mailbox is switched off' "$BOB_KEY" PUT "$address_path" \
            '{"address":null,"mailbox":false,"internalOnly":false}'
        api PUT "$address_path" "$(address_body "$DESK" mailbox)" >/dev/null
        still_opens 'the mailbox is on again' "$DESK" "$BOB_KEY"

        JAR="$BOB_JAR" access_ends "Bob's app password is deleted" "$BOB_KEY" POST /auth/api-key/delete \
            "{\"keyId\":\"$BOB_KEY_ID\"}"
        still_opens "Bob's app password is deleted, Carol's is not" "$DESK" "$CAROL_KEY"
    fi
    if [ "$MAILBOX" != ready ]; then
        no_mailbox
    elif [ -n "$WRONG" ]; then
        fail "${WRONG%; }"
    else
        ok "leaving the team, a deactivation, a deleted app password, the mailbox switched off and a changed address each cut off the open client and refuse the next login"
    fi
else
    skip "probe 41 not selected"
fi

# team_extra <team ID> <add|remove> <alias>: Alice adds that alias to the team or removes it; prints the
# team's aliases after it.
team_extra() {
    api PUT "/team/team_$1/address" "{\"$2\":\"$3\"}" | grep -o '"aliases":\[[^]]*\]' || true
}

##############################################################################
header "Probe 42 — mail to an alias of a team mailbox lands once, in the team's Maildir"
##############################################################################
# The alias map rewrites the alias to Desk's own, so a message To Desk and Cc the alias is one recipient after
# the rewrite, and cleanup keeps one copy.
if should_run 42; then
    deliver_mail
    team_mailbox
    desk_extra="desk-extra-$RUN@$MAIL_DOMAIN"
    extras=$(team_extra "$DESK_ID" add "$desk_extra")
    extra_subject="extra-mailbox-probe-$RUN"
    both_subject="extra-and-main-mailbox-probe-$RUN"
    extra_sent=$(outside_dialog "$extra_subject" "$desk_extra")
    both_sent=$(outside_dialog "$both_subject" "$DESK" "$desk_extra")
    left_queue "$extra_subject" || true
    left_queue "$both_subject" || true
    extra=$(mail_owners "$extra_subject")
    both=$(mail_owners "$both_subject")
    if [ "$MAILBOX" != ready ]; then
        no_mailbox
    elif ! printf '%s' "$extras" | grep -qF "\"$desk_extra\""; then
        fail "Desk did not get the alias <$desk_extra>: $(oneline "$extras")"
    elif [ "$extra" != "team/$DESK_ID " ]; then
        fail "expected the mail to <$desk_extra> once in team/$DESK_ID, found it in '$extra': $(oneline "$extra_sent")"
    elif [ "$both" != "team/$DESK_ID " ]; then
        fail "expected the mail to <$DESK> and <$desk_extra> once in team/$DESK_ID, found it in '$both': $(oneline "$both_sent")"
    else
        ok "mail to <$desk_extra>, and to it and <$DESK> at once, is one file in the team's Maildir"
    fi
else
    skip "probe 42 not selected"
fi

##############################################################################
header "Probe 43 — an alias of a copy team reaches each member once"
##############################################################################
# Counted on disk, since probe 41 deactivates Carol, which ends her session.
if should_run 43; then
    deliver_mail
    team_people
    sales_extra="sales-extra-$RUN@$MAIL_DOMAIN"
    extras=$(team_extra "$SALES_ID" add "$sales_extra")
    extra_subject="extra-copy-probe-$RUN"
    both_subject="extra-and-main-copy-probe-$RUN"
    sent=$(
        outside_dialog "$extra_subject" "$sales_extra"
        outside_dialog "$both_subject" "$SALES" "$sales_extra"
    )
    expected=$(printf '%s\n' "home/$BOB_ID" "home/$CAROL_ID" | sort | tr '\n' ' ')
    wrong=''
    for subject in "$extra_subject" "$both_subject"; do
        left_queue "$subject" || true
        found=$(mail_owners "$subject")
        if [ "$found" != "$expected" ]; then wrong+="$subject in '$found'; "; fi
    done
    if [ "$TEAMS" != ready ]; then
        no_teams
    elif ! printf '%s' "$extras" | grep -qF "\"$sales_extra\""; then
        fail "Sales did not get the alias <$sales_extra>: $(oneline "$extras")"
    elif [ "$(printf '%s\n' "$sent" | grep -c '^250 2\.1\.5' || true)" != 3 ]; then
        fail "another server's three recipients were not all taken: $(oneline "$sent")"
    elif [ -n "$wrong" ]; then
        fail "expected one copy each in '$expected', found ${wrong%; }"
    else
        ok "mail to <$sales_extra>, and to it and <$SALES> at once, reached Bob and Carol once each"
    fi
else
    skip "probe 43 not selected"
fi

##############################################################################
header "Probe 44 — an internal-only team's alias refuses outside mail with 5.7.1, as its address does"
##############################################################################
if should_run 44; then
    team_people
    billing_extra="billing-extra-$RUN@$MAIL_DOMAIN"
    extras=$(team_extra "$BILLING_ID" add "$billing_extra")
    outside=$(outside_dialog '' "$billing_extra" "$BILLING" "$ALICE_EMAIL")
    if [ "$TEAMS" != ready ]; then
        no_teams
    elif ! printf '%s' "$extras" | grep -qF "\"$billing_extra\""; then
        fail "Billing did not get the alias <$billing_extra>: $(oneline "$extras")"
    elif ! printf '%s\n' "$outside" | grep -q "^550 5\.7\.1 <$billing_extra>" ||
        ! printf '%s\n' "$outside" | grep -q "^550 5\.7\.1 <$BILLING>"; then
        fail "another server's RCPT TO <$billing_extra> and <$BILLING> did not both get 550 5.7.1: $(oneline "$outside")"
    elif [ "$(printf '%s\n' "$outside" | grep -c '^250 2\.1\.5' || true)" != 1 ]; then
        fail "the same session did not take <$ALICE_EMAIL>: $(oneline "$outside")"
    else
        ok "another server gets 550 5.7.1 for <$billing_extra> as for <$BILLING>, and Alice is taken"
    fi
else
    skip "probe 44 not selected"
fi

##############################################################################
header "Probe 45 — an alias of a team mailbox does not log in, over IMAP or on 587"
##############################################################################
# A team mailbox opens only with its main address. The same app password opens it as <$DESK> on IMAP and on 587, so a
# refusal is about the alias. A new app password of Bob's, since probe 41 deletes the one team_mailbox made.
# smtp587 <dialog>: the dialog on 587 after STARTTLS, which s_client sends itself.
smtp587() {
    printf '%b' "$1" | openssl s_client -connect "localhost:$PORT_SUBMISSION" -starttls smtp -quiet -crlf 2>/dev/null
}

if should_run 45; then
    team_mailbox
    desk_extra="desk-extra-$RUN@$MAIL_DOMAIN"
    extras=$(team_extra "$DESK_ID" add "$desk_extra")
    read -r key _ <<<"$(app_password "$BOB_JAR")"
    imap_extra=$(imap_session "$desk_extra" "$key")
    imap_main=$(imap_session "$DESK" "$key")
    anvil_reserve 2
    smtp_extra=$(smtp587 "EHLO $HELO_NAME\nAUTH PLAIN $(auth_plain "$desk_extra" "$key")\nQUIT\n") || true
    smtp_main=$(smtp587 "EHLO $HELO_NAME\nAUTH PLAIN $(auth_plain "$DESK" "$key")\nQUIT\n") || true
    if [ "$MAILBOX" != ready ] || [ -z "$key" ]; then
        no_mailbox
    elif ! printf '%s' "$extras" | grep -qF "\"$desk_extra\""; then
        fail "Desk did not get the alias <$desk_extra>: $(oneline "$extras")"
    elif ! imap_opened "$imap_main" || ! printf '%s\n' "$smtp_main" | grep -q '^235'; then
        fail "Bob's app password does not open <$DESK> over IMAP and on 587, so a refusal proves nothing: $(oneline "$imap_main $smtp_main")"
    elif ! imap_refused "$imap_extra"; then
        fail "Bob's app password logged in over IMAP as <$desk_extra>: $(oneline "$imap_extra")"
    elif ! printf '%s\n' "$smtp_extra" | grep -q '^535'; then
        fail "Bob's app password signed in on 587 as <$desk_extra>: $(oneline "$smtp_extra")"
    else
        ok "Bob's app password opens <$DESK> over IMAP and on 587, and is refused as <$desk_extra> on both"
    fi
else
    skip "probe 45 not selected"
fi

##############################################################################
header "Probe 46 — an alias removed through the API is refused at RCPT with 5.1.1"
##############################################################################
if should_run 46; then
    team_people
    gone_extra="sales-gone-$RUN@$MAIL_DOMAIN"
    added=$(team_extra "$SALES_ID" add "$gone_extra")
    before=$(outside_dialog '' "$gone_extra")
    removed=$(team_extra "$SALES_ID" remove "$gone_extra")
    after=$(outside_dialog '' "$gone_extra")
    if [ "$TEAMS" != ready ]; then
        no_teams
    elif ! printf '%s' "$added" | grep -qF "\"$gone_extra\"" || ! printf '%s\n' "$before" | grep -q '^250 2\.1\.5'; then
        fail "Sales's alias <$gone_extra> was not added and taken before the removal: $(oneline "$added $before")"
    elif [ -z "$removed" ] || printf '%s' "$removed" | grep -qF "\"$gone_extra\""; then
        fail "removing <$gone_extra> from Sales did not take: $(oneline "$removed")"
    elif ! printf '%s\n' "$after" | grep -q "^550 5\.1\.1 <$gone_extra>"; then
        fail "another server's RCPT TO <$gone_extra> after its removal was not refused with 550 5.1.1: $(oneline "$after")"
    else
        ok "<$gone_extra> was taken while Sales had it, and gets 550 5.1.1 once removed"
    fi
else
    skip "probe 46 not selected"
fi

##############################################################################
header "Probe 47 — a mailbox download holds a message waiting in new/ and a delivered one, and moves nothing"
##############################################################################
# Eve, a person of her own, gets a message from another server and one her mail app appends, which Dovecot leaves in
# new/. Nothing lists her mailboxes through the API before the download, since a sync moves new/ to cur/. Both are
# Inbox/<id>.eml in the zip, and the appended one is still in new/ afterwards. A HEAD is answered as the
# download, without its body.
# inbox_files <user ID> <subject>: "<new|cur> <message ID>" of each file with that subject in the person's inbox.
inbox_files() {
    dc exec -T -e SUBJECT="$2" -e DIR="/app/data/home/$1/eigen.mail/Maildir" eigen-api sh -c \
        'cd "$DIR" && grep -r -l -m1 "^Subject: $SUBJECT" new cur' 2>/dev/null | tr -d '\r' |
        sed -nE 's#^(new|cur)/([^,:]+).*#\1 \2#p' || true
}

if should_run 47; then
    deliver_mail
    eve_email="eve-export-$RUN@$MAIL_DOMAIN"
    eve_jar="$SCRATCH/session-eve"
    eve_id=$(person Eve "$eve_email" "$eve_jar")
    read -r eve_key _ <<<"$(app_password "$eve_jar")"
    delivered_subject="export-delivered-probe-$RUN"
    appended_subject="export-appended-probe-$RUN"
    export_url="$BASE/mail/$eve_id/export"
    sent=$(outside_dialog "$delivered_subject" "$eve_email")
    left_queue "$delivered_subject" || true
    delivered=''
    for _ in $(seq 1 30); do
        delivered=$(inbox_files "$eve_id" "$delivered_subject")
        [ -n "$delivered" ] && break
        sleep 1
    done
    appended=$(imap_session "$eve_email" "$eve_key" "$(imap_append a2 "$appended_subject")\r\n")
    waiting=$(inbox_files "$eve_id" "$appended_subject")
    code=$(curl -sk -b "$eve_jar" -H 'Origin: https://localhost' -D "$SCRATCH/export-headers" \
        -o "$SCRATCH/export.zip" -w '%{http_code}' "$export_url" || echo 000)
    headers=$(tr -d '\r' <"$SCRATCH/export-headers" 2>/dev/null || true)
    names=$(unzip -Z1 "$SCRATCH/export.zip" 2>/dev/null || true)
    after=$(inbox_files "$eve_id" "$appended_subject")
    head_code=$(curl -sk -I -b "$eve_jar" -H 'Origin: https://localhost' -o /dev/null -w '%{http_code}' "$export_url" ||
        echo 000)
    if [ -z "$eve_id" ] || [ -z "$eve_key" ]; then
        fail "creating $eve_email in Admin or her app password failed (id '$eve_id')"
    elif [ "$(printf '%s\n' "$delivered" | grep -c . || true)" != 1 ]; then
        fail "the message from another server to <$eve_email> is not one file in her inbox ('$delivered'): $(oneline "$sent")"
    elif ! printf '%s\n' "$appended" | grep -q '^a2 OK' || [ "${waiting%% *}" != new ]; then
        fail "the appended message is not waiting in new/ before the download ('$waiting'): $(oneline "$appended")"
    elif [ "$code" != 200 ]; then
        fail "the download answered $code, expected 200: $(oneline "$headers")"
    elif ! printf '%s\n' "$headers" | grep -qix 'content-type: application/zip'; then
        fail "the download is not a zip: $(oneline "$headers")"
    elif ! printf '%s\n' "$headers" | grep -qiF "content-disposition: attachment; filename=\"$eve_email.zip\""; then
        fail "the download is not named $eve_email.zip: $(oneline "$headers")"
    elif ! printf '%s\n' "$names" | grep -qFx "Inbox/${waiting#* }.eml" ||
        ! printf '%s\n' "$names" | grep -qFx "Inbox/${delivered#* }.eml"; then
        fail "the zip lacks Inbox/${waiting#* }.eml or Inbox/${delivered#* }.eml: $(oneline "$names" | cut -c1-300)"
    elif [ "$after" != "$waiting" ]; then
        fail "the appended message moved during the download: '$waiting' before, '$after' after"
    elif [ "$head_code" != 200 ]; then
        fail "a HEAD of the download answered $head_code, expected 200"
    else
        ok "Eve's download is $eve_email.zip with the delivered message and the one waiting in new/ as Inbox/<id>.eml, the file stayed in new/, and a HEAD gets 200"
    fi
else
    skip "probe 47 not selected"
fi

##############################################################################
header "Probe 48 — a mail app's own From goes out signed, a colleague's is refused, and an odd one goes out unsigned"
##############################################################################
# A new app password of Bob's, since probe 41 deletes the one team_mailbox made.
# submit_from <login> <app password> <envelope sender> <From value>...: sends Alice one message a value in one session,
# and prints each answer's code.
submit_from() {
    local dialog="EHLO $HELO_NAME\nAUTH PLAIN $(auth_plain "$1" "$2")\n" sender="$3" from
    shift 3
    for from in "$@"; do
        dialog+="MAIL FROM:<$sender>\nRCPT TO:<$ALICE_EMAIL>\nDATA\n"
        dialog+="From: $from\nTo: $ALICE_EMAIL\nSubject: $from_subject\n\nprobe\n.\n"
    done
    smtp465 "${dialog}QUIT\n" | tr -d '\r' |
        sed -nE 's/^(250) 2\.0\.0 Ok: queued.*/\1/p; s/^(550) 5\.7\.1 From must be .*/\1/p' | tr '\n' ' ' || true
}

# from_arrivals <subject> <count>: waits for that many messages, then prints how many came and how many are signed as ours.
from_arrivals() {
    local arrived=''
    for _ in $(seq 1 30); do
        arrived=$(dc exec -T -e SUBJECT="$1" eigen-api sh -c 'cd /app/data/home || exit
            files=$(grep -rl "^Subject: $SUBJECT" .)
            echo "$(echo "$files" | grep -c .) $(echo "$files" | xargs -r grep -l "^DKIM-Signature:.* d=$0;" | wc -l)"' \
            "$MAIL_DOMAIN" 2>/dev/null | tr -d '\r' || true)
        [ "${arrived%% *}" = "$2" ] && break
        sleep 1
    done
    echo "$arrived"
}

if should_run 48; then
    deliver_mail
    team_mailbox
    read -r key _ <<<"$(app_password "$BOB_JAR")"
    anvil_reserve 6
    from_subject="from-own-probe-$RUN"
    own=$(submit_from "$ALICE_EMAIL" "$ALICE_KEY" "$ALICE_EMAIL" "Alice <$ALICE_EMAIL>" "$ALICE_EMAIL (Alice)" \
        "$ALICE_EMAIL <$ALICE_EMAIL>" "\"Bob <$BOB_EMAIL> via Alice\" <$ALICE_EMAIL>")
    own+=$(submit_from "$ALICE_EMAIL" "$ALICE_KEY" '' "Alice <$ALICE_EMAIL>")
    own+=$(submit_from "$DESK" "$key" "$DESK" "Desk <$DESK>")
    own_arrived=$(from_arrivals "$from_subject" 6)
    # An outside address, as on a redirected message, then shapes readers take apart differently. The API reads the last
    # From line and decodes an address hidden in base64, so those two would show Bob.
    from_subject="from-odd-probe-$RUN"
    odd=$(submit_from "$ALICE_EMAIL" "$ALICE_KEY" "$ALICE_EMAIL" "Pat <$SENDER_FOREIGN>" "<mailto:$ALICE_EMAIL>" \
        "$ALICE_EMAIL, Bob <$BOB_EMAIL>" "Alice <$ALICE_EMAIL>\nFrom: Bob <$BOB_EMAIL>" \
        "Alice <$ALICE_EMAIL>\nFrom: =?utf-8?B?$(printf 'Bob <%s>' "$BOB_EMAIL" | base64 | tr -d '\n')?=")
    odd_arrived=$(from_arrivals "$from_subject" 5)
    from_subject="from-other-probe-$RUN"
    other=$(submit_from "$ALICE_EMAIL" "$ALICE_KEY" "$ALICE_EMAIL" "Bob <$BOB_EMAIL>" "\"$ALICE_EMAIL\" <$BOB_EMAIL>")
    other+=$(submit_from "$ALICE_EMAIL" "$ALICE_KEY" '' "Bob <$BOB_EMAIL>")
    if [ "$MAILBOX" != ready ]; then
        no_mailbox
    elif [ "$own" != '250 250 250 250 250 250 ' ] || [ "$own_arrived" != '6 6' ]; then
        fail "a From of the login's own was not taken and signed each time: '$own', arrived and signed '$own_arrived'"
    elif [ "$odd" != '250 250 250 250 250 ' ] || [ "$odd_arrived" != '5 0' ]; then
        fail "an odd or outside From was not taken unsigned each time: '$odd', arrived and signed '$odd_arrived'"
    elif [ "$other" != '550 550 550 ' ]; then
        fail "Alice's mail app was not refused each time it wrote as <$BOB_EMAIL>: '$other'"
    elif [ -n "$(mail_owners "$from_subject")" ]; then
        fail "a message Alice's mail app wrote as <$BOB_EMAIL> arrived"
    else
        ok "a mail app sends under any name, as a read receipt and as its team, signed; an odd From goes out unsigned, and one as <$BOB_EMAIL> gets 550 5.7.1"
    fi
else
    skip "probe 48 not selected"
fi

##############################################################################
header "Probe 49 — a team mailbox's login sends from its alias on 465 and 587, and nobody else does"
##############################################################################
# Postfix asks the API's mailbox map who signs in to the mailbox a sender's mail lands in: for Desk's alias that is
# <$DESK>, so only the team's login may use it, in any case; Bob signed in as himself may not, nor Alice, who is not in
# Desk. A copy team's address and alias land in no mailbox, so nobody sends from them. Once removed, the alias is
# nobody's. A new app password of Bob's, since probe 41 deletes the one team_mailbox made.
if should_run 49; then
    team_mailbox
    team_people
    send_alias="desk-press-$RUN@$MAIL_DOMAIN"
    copy_alias="sales-press-$RUN@$MAIL_DOMAIN"
    extras=$(team_extra "$DESK_ID" add "$send_alias")
    copy_extras=$(team_extra "$SALES_ID" add "$copy_alias")
    read -r key _ <<<"$(app_password "$BOB_JAR")"
    if [ "$MAILBOX" != ready ] || [ -z "$key" ]; then
        no_mailbox
    elif ! printf '%s' "$extras" | grep -qF "\"$send_alias\"" || ! printf '%s' "$copy_extras" | grep -qF "\"$copy_alias\""; then
        fail "Desk and Sales did not get their aliases: $(oneline "$extras $copy_extras")"
    else
        mixed_alias=$(printf '%s' "$send_alias" | tr '[:lower:]' '[:upper:]')
        anvil_reserve 8
        probe_submission "AUTH <$DESK> with Bob's app password + MAIL FROM <$send_alias>" "$DESK" "$key" "$send_alias" accept
        probe_submission "AUTH <$DESK> with Bob's app password + MAIL FROM <$mixed_alias>" "$DESK" "$key" "$mixed_alias" accept
        probe_submission "AUTH <$BOB_EMAIL>, a member, + MAIL FROM <$send_alias>" "$BOB_EMAIL" "$key" "$send_alias" reject
        probe_submission "AUTH <$ALICE_EMAIL>, not a member, + MAIL FROM <$send_alias>" "$ALICE_EMAIL" "$ALICE_KEY" "$send_alias" reject
        probe_submission "AUTH <$DESK> + MAIL FROM <$copy_alias>, a copy team's alias" "$DESK" "$key" "$copy_alias" reject
        probe_submission "AUTH <$BOB_EMAIL> + MAIL FROM <$SALES>, a copy team Bob is in" "$BOB_EMAIL" "$key" "$SALES" reject
        on587=$(smtp587 "EHLO $HELO_NAME\nAUTH PLAIN $(auth_plain "$DESK" "$key")\nMAIL FROM:<$send_alias>\nRCPT TO:<$RCPT_PROBE>\nQUIT\n") || true
        if printf '%s\n' "$on587" | grep -q '^235' && printf '%s\n' "$on587" | grep -q '^250 2\.1\.5'; then
            ok "AUTH <$DESK> on 587 + MAIL FROM <$send_alias> → accepted"
        else
            fail "AUTH <$DESK> on 587 + MAIL FROM <$send_alias> was not accepted at RCPT: $(oneline "$on587")"
        fi
        # OpenDKIM's script holds From to the envelope sender Postfix checked: the alias in both goes out signed, and
        # From and MAIL FROM that differ are refused, also with <> and with a bare local part Postfix completes.
        deliver_mail
        anvil_reserve 5
        from_subject="from-alias-probe-$RUN"
        alias_from=$(submit_from "$DESK" "$key" "$send_alias" "Desk <$send_alias>")
        alias_arrived=$(from_arrivals "$from_subject" 1)
        from_subject="from-alias-mismatch-probe-$RUN"
        mismatch=$(submit_from "$DESK" "$key" "$send_alias" "Desk <$DESK>")
        mismatch+=$(submit_from "$DESK" "$key" "$DESK" "Desk <$send_alias>")
        mismatch+=$(submit_from "$DESK" "$key" '' "Desk <$send_alias>")
        mismatch+=$(submit_from "$DESK" "$key" "${DESK%@*}" "Bob <$BOB_EMAIL>")
        if [ "$alias_from" != '250 ' ] || [ "$alias_arrived" != '1 1' ]; then
            fail "From and MAIL FROM <$send_alias> were not taken and signed: '$alias_from', arrived and signed '$alias_arrived'"
        elif [ "$mismatch" != '550 550 550 550 ' ]; then
            fail "a From that differs from the checked envelope sender was not refused each time: '$mismatch'"
        elif [ -n "$(mail_owners "$from_subject")" ]; then
            fail "a message whose From differs from its envelope sender arrived"
        else
            ok "From <$send_alias> with that envelope sender goes out signed; a From that differs from it gets 550, also with <> and MAIL FROM:<${DESK%@*}>"
        fi
        removed=$(team_extra "$DESK_ID" remove "$send_alias")
        if [ -z "$removed" ] || printf '%s' "$removed" | grep -qF "\"$send_alias\""; then
            fail "removing <$send_alias> from Desk did not take: $(oneline "$removed")"
        else
            probe_submission "AUTH <$DESK> + MAIL FROM <$send_alias> once removed" "$DESK" "$key" "$send_alias" reject
        fi
    fi
else
    skip "probe 49 not selected"
fi

# alias_send <subject> <alias> <recipient>: Bob sends from the alias through the web app, as the composer does; prints
# the API's answer.
alias_send() {
    JAR="$BOB_JAR" api POST "/mail/team_$DESK_ID/message/send" \
        "{\"mail\":{\"subject\":\"$1\",\"text\":\"probe\",\"from\":{\"value\":[{\"address\":\"$2\",\"name\":\"\"}],\"text\":\"$2\"},\"to\":{\"value\":[{\"address\":\"$3\",\"name\":\"\"}],\"text\":\"$3\"}}}"
}

##############################################################################
header "Probe 50 — mail from an alias leaves DKIM-signed with that From and envelope sender, from the web app and from 587"
##############################################################################
# The queue keeps both messages, so postcat shows the header From and the signature, and postqueue the envelope sender.
if should_run 50; then
    team_mailbox
    out_alias="desk-out-$RUN@$MAIL_DOMAIN"
    extras=$(team_extra "$DESK_ID" add "$out_alias")
    read -r key _ <<<"$(app_password "$BOB_JAR")"
    if [ "$MAILBOX" != ready ] || [ -z "$key" ]; then
        no_mailbox
    elif ! printf '%s' "$extras" | grep -qF "\"$out_alias\""; then
        fail "Desk did not get the alias <$out_alias>: $(oneline "$extras")"
    else
        park_mail
        web_subject="alias-web-probe-$RUN"
        app_subject="alias-587-probe-$RUN"
        web_rcpt="alias-web-$RUN@example.com"
        app_rcpt="alias-587-$RUN@example.com"
        answer=$(alias_send "$web_subject" "$out_alias" "$web_rcpt")
        anvil_reserve 1
        dialog=$(smtp587 "EHLO $HELO_NAME\nAUTH PLAIN $(auth_plain "$DESK" "$key")\nMAIL FROM:<$out_alias>\nRCPT TO:<$app_rcpt>\nDATA\nFrom: Desk <$out_alias>\nTo: $app_rcpt\nSubject: $app_subject\n\nprobe\n.\nQUIT\n") || true
        WRONG=''
        for pair in "$web_subject $web_rcpt" "$app_subject $app_rcpt"; do
            read -r subject rcpt <<<"$pair"
            queued=$(queued_within "$subject" 30)
            envelope=$(queued_for "$rcpt" | tr -d ' ')
            if [ -z "$queued" ]; then
                WRONG+="$subject never reached the queue; "
            elif ! printf '%s\n' "$queued" | grep -i '^From:' | head -n 1 | grep -qF "$out_alias"; then
                WRONG+="$subject has another From: $(printf '%s\n' "$queued" | grep -i '^From:' | head -n 1); "
            elif ! printf '%s\n' "$queued" | grep -q '^DKIM-Signature:' || ! printf '%s\n' "$queued" | grep -qF "d=$MAIL_DOMAIN;"; then
                WRONG+="$subject is not signed as $MAIL_DOMAIN; "
            elif ! printf '%s' "$envelope" | grep -qF "\"sender\":\"$out_alias\""; then
                WRONG+="$subject has another envelope sender: $(oneline "$envelope"); "
            fi
        done
        if [ -n "$WRONG" ]; then
            fail "${WRONG%; } (web answer: $(oneline "$answer" | cut -c1-200); 587: $(oneline "$dialog" | cut -c1-300))"
        else
            ok "from the web app and from 587, mail from <$out_alias> is queued with that From and envelope sender, signed as $MAIL_DOMAIN"
        fi
    fi
else
    skip "probe 50 not selected"
fi

##############################################################################
header "Probe 51 — mail from an alias reaches Alice with that From, and the team's Sent keeps it"
##############################################################################
if should_run 51; then
    deliver_mail
    team_mailbox
    sent_alias="desk-sent-$RUN@$MAIL_DOMAIN"
    extras=$(team_extra "$DESK_ID" add "$sent_alias")
    if [ "$MAILBOX" != ready ]; then
        no_mailbox
    elif ! printf '%s' "$extras" | grep -qF "\"$sent_alias\""; then
        fail "Desk did not get the alias <$sent_alias>: $(oneline "$extras")"
    else
        subject="alias-sent-probe-$RUN"
        answer=$(alias_send "$subject" "$sent_alias" "$ALICE_EMAIL")
        id=$(delivered_within INBOX "$subject" 30)
        from=$(stored_headers "$id" | grep -i '^From:' | head -n 1)
        sent_row=$(JAR="$BOB_JAR" api GET "/mail/team_$DESK_ID/mailbox/Sent" | tr '}' '\n' | grep -F "\"subject\":\"$subject\"" || true)
        if [ -z "$id" ]; then
            fail "the mail from <$sent_alias> never reached Alice's Inbox: $(oneline "$answer" | cut -c1-200)"
        elif ! printf '%s' "$from" | grep -qF "$sent_alias"; then
            fail "Alice's copy has another From: '$from'"
        elif ! printf '%s' "$sent_row" | grep -qF "\"fromAddress\":\"$sent_alias\""; then
            fail "the team's Sent does not keep the mail from <$sent_alias>: $(oneline "$sent_row" | cut -c1-200)"
        else
            ok "Alice got the mail from <$sent_alias>, and Desk's Sent keeps it from that address"
        fi
    fi
else
    skip "probe 51 not selected"
fi

##############################################################################
header "Probe 52 — mail to a deactivated person is refused at RCPT, a team's copy still reaches them, and reactivating takes it again"
##############################################################################
# Postfix's mailbox map finds no deactivated person, so another server and the API's own mail get 550 5.1.1 for Fay,
# while Leavers, a team on copies with Fay alone, is expanded to her after RCPT, so her copy lands.
if should_run 52; then
    deliver_mail
    team_people
    fay_email="fay-$RUN@$MAIL_DOMAIN"
    fay_jar="$SCRATCH/session-fay"
    leavers="leavers-$RUN@$MAIL_DOMAIN"
    team_subject="deactivated-team-probe-$RUN"
    back_subject="reactivated-probe-$RUN"
    fay_id=$(person Fay "$fay_email" "$fay_jar")
    leavers_id=$(addressed_team Leavers "$leavers" copy "$fay_id")
    deactivated=$(api PUT "/settings/user/$fay_id/active" '{"active":false}')
    outside=$(outside_dialog '' "$fay_email" "$ALICE_EMAIL")
    from_api=$(smtp25_from_api "EHLO $HELO_NAME\nMAIL FROM:<$ALICE_EMAIL>\nRCPT TO:<$fay_email>\nQUIT\n")
    team_sent=$(outside_dialog "$team_subject" "$leavers")
    # Reactivate only once the team's copy has had its delivery, so a slow queue can't deliver it to a reactivated Fay.
    team_delivered=no
    if left_queue "$team_subject"; then team_delivered=yes; fi
    reactivated=$(api PUT "/settings/user/$fay_id/active" '{"active":true}')
    back=$(outside_dialog "$back_subject" "$fay_email")
    left_queue "$back_subject" || true
    # Deactivate ended her session, so she signs in again to read her mail.
    ADMIN_EMAIL="$fay_email" sign_in "$ACCOUNT_PASSWORD" "$fay_jar" >/dev/null
    team_copies=$(copies_within "$fay_jar" "$fay_id" "$team_subject")
    back_copies=$(copies_within "$fay_jar" "$fay_id" "$back_subject")
    if [ -z "$fay_id" ] || [ -z "$leavers_id" ]; then
        fail "Fay or the team Leavers with <$leavers> could not be set up (Fay '$fay_id', Leavers '$leavers_id')"
    elif ! printf '%s' "$deactivated" | grep -q '"success":true'; then
        fail "Deactivate did not answer success: $(oneline "$deactivated")"
    elif ! printf '%s\n' "$outside" | grep -q "^550 5\.1\.1 <$fay_email>"; then
        fail "another server's RCPT TO <$fay_email> while she is deactivated was not refused with 550 5.1.1: $(oneline "$outside")"
    elif [ "$(printf '%s\n' "$outside" | grep -c '^250 2\.1\.5' || true)" != 1 ]; then
        fail "the same session did not take <$ALICE_EMAIL>: $(oneline "$outside")"
    elif ! printf '%s\n' "$from_api" | grep -q "^550 5\.1\.1 <$fay_email>"; then
        fail "the API's own RCPT TO <$fay_email> while she is deactivated was not refused with 550 5.1.1: $(oneline "$from_api")"
    elif ! printf '%s\n' "$team_sent" | grep -q '^250 2\.1\.5'; then
        fail "another server's RCPT TO <$leavers> was not taken: $(oneline "$team_sent")"
    elif [ "$team_delivered" != yes ]; then
        fail "the mail to <$leavers> was still in Postfix's queue 60 s later, before Reactivate"
    elif ! printf '%s' "$reactivated" | grep -q '"success":true'; then
        fail "Reactivate did not answer success: $(oneline "$reactivated")"
    elif ! printf '%s\n' "$back" | grep -q '^250 2\.1\.5'; then
        fail "another server's RCPT TO <$fay_email> after Reactivate was not taken: $(oneline "$back")"
    elif [ "$team_copies" != 1 ] || [ "$back_copies" != 1 ]; then
        fail "expected one copy each in Fay's mailbox, found $team_copies of the team's mail and $back_copies of the mail after Reactivate"
    else
        ok "deactivated Fay gets 550 5.1.1 from another server and from the API, her copy of <$leavers> lands, and after Reactivate her address takes mail again"
    fi
else
    skip "probe 52 not selected"
fi

##############################################################################
header "Probe 53 — an away reply answers a sender's first mail once, with an empty envelope sender, and no automatic mail"
##############################################################################
# Alice turns her away reply on. An outside sender writes to her twice; only the first mail gets a reply, which waits in
# the queue for postcat with its RFC 3834 headers, its thread and OpenDKIM's signature, and goes out with MAIL FROM:<>.
# Bulk mail, and an automatic reply with an empty envelope sender, as another away reply sends, get none, so two away
# replies never answer each other. Outbound mail is parked while mail for Alice still arrives.
# away_mail <envelope sender> <From> <subject> [header line]: an outside message to Alice on port 25 with its own
# Message-ID.
away_mail() {
    smtp25 "EHLO $HELO_NAME\nMAIL FROM:<$1>\nRCPT TO:<$ALICE_EMAIL>\nDATA\n${4:+$4\n}From: $2\nTo: $ALICE_EMAIL\nSubject: $3\nMessage-ID: <$3@pobox.com>\n\nprobe\n.\nQUIT\n" 30 || true
}

# away_reply <on>: Alice's away reply on or off, through Space's settings route.
away_reply() {
    api PUT "/space/$ADMIN_ID/settings" "{\"email\":{\"awayReply\":{\"on\":$1,\"start\":null,\"end\":null,\"html\":\"<p>Away until Monday.</p>\"}}}"
}

if should_run 53; then
    deliver_mail
    dc exec -T postfix sh -c 'postconf -e defer_transports=smtp && postfix reload' >/dev/null 2>&1
    turned_on=$(away_reply true)
    sender="away-$RUN@pobox.com"
    subject="away-probe-$RUN"
    first=$(away_mail "$sender" "Anne <$sender>" "$subject")
    first_mail=$(delivered_within INBOX "$subject" 30)
    again=$(away_mail "$sender" "Anne <$sender>" "$subject-again")
    again_id=$(delivered_within INBOX "$subject-again" 30)
    bulk_subject="away-bulk-probe-$RUN"
    away_mail "bulk-$RUN@pobox.com" "News <bulk-$RUN@pobox.com>" "$bulk_subject" 'Precedence: bulk' >/dev/null
    bulk_id=$(delivered_within INBOX "$bulk_subject" 30)
    loop_subject="away-loop-probe-$RUN"
    away_mail '' "Bob <loop-$RUN@pobox.com>" "$loop_subject" 'Auto-Submitted: auto-replied' >/dev/null
    loop_id=$(delivered_within INBOX "$loop_subject" 30)
    reply=$(queued_within "Auto: $subject" 30)
    envelope=$(queued_for "$sender" | tr -d ' ')
    # postqueue names an empty sender MAILER-DAEMON, as mailq does, so the queue file's own envelope record decides.
    reply_id=$(printf '%s' "$envelope" | sed -n 's/.*"queue_id":"\([0-9A-F]*\)".*/\1/p' | head -1)
    envelope_sender=$(dc exec -T postfix sh -c "postcat -e -q '$reply_id'" 2>/dev/null | grep '^sender:')
    # The replies the others would get had time to queue while the first one was awaited.
    stray="$(queued_headers "Auto: $subject-again")$(queued_headers "Auto: $bulk_subject")$(queued_headers "Auto: $loop_subject")"
    turned_off=$(away_reply false)
    deliver_mail
    if ! printf '%s' "$turned_on" | grep -qF '"awayReply":{"on":true' || ! printf '%s' "$turned_off" | grep -qF '"on":false'; then
        fail "Alice's away reply did not turn on and off: $(oneline "$turned_on" | cut -c1-200) / $(oneline "$turned_off" | cut -c1-200)"
    elif [ -z "$first_mail" ] || [ -z "$again_id" ] || [ -z "$bulk_id" ] || [ -z "$loop_id" ]; then
        fail "not every message reached Alice's Inbox (first '$first_mail', again '$again_id', bulk '$bulk_id', loop '$loop_id'): $(oneline "$first" | cut -c1-300)"
    elif [ -z "$reply" ]; then
        fail "no away reply to <$sender> reached the queue"
    elif ! printf '%s\n' "$reply" | grep -qx 'Auto-Submitted: auto-replied' ||
        ! printf '%s\n' "$reply" | grep -qx 'X-Auto-Response-Suppress: All' ||
        ! printf '%s\n' "$reply" | grep -qx 'Precedence: bulk'; then
        fail "the away reply lacks its RFC 3834 headers: $(oneline "$reply" | cut -c1-400)"
    elif ! printf '%s\n' "$reply" | grep -qF "In-Reply-To: <$subject@pobox.com>"; then
        fail "the away reply is not in the sender's thread: $(oneline "$reply" | cut -c1-400)"
    elif ! printf '%s\n' "$reply" | grep -q '^DKIM-Signature:' || ! printf '%s\n' "$reply" | grep -qF "d=$MAIL_DOMAIN;"; then
        fail "the away reply is not signed as $MAIL_DOMAIN: $(oneline "$reply" | cut -c1-400)"
    elif ! printf '%s' "$envelope_sender" | grep -qx 'sender: *'; then
        fail "the away reply has an envelope sender: '$envelope_sender' $(oneline "$envelope")"
    elif [ -n "$stray" ]; then
        fail "a second mail, bulk mail or an automatic reply got an away reply: $(oneline "$stray" | cut -c1-400)"
    else
        ok "Alice's away reply answered <$sender>'s first mail once, signed, threaded and from <>, and no second, bulk or automatic mail"
    fi
else
    skip "probe 53 not selected"
fi

##############################################################################
header "Probe 54 — a folder made, renamed and deleted in the web app is the one a mail app lists and subscribes"
##############################################################################
# Eigen changes the Maildir++ directories and Dovecot's subscriptions file itself, so a new IMAP connection must list
# each change, subscribed. A connection open all along may answer from Dovecot's list index, so what it lists after
# NOOP is only reported. A subfolder made over IMAP goes along with its parent's rename, and the delete moves its mail
# to Trash.
if should_run 54; then
    alice_id=$(session_user)
    umlaut="&AMQ-rger-$RUN"
    projects="Proj-$RUN"
    work="Work-$RUN"
    word="folderprobe$RUN"
    message=$(printf 'From: probe@example.com\r\nSubject: %s\r\n\r\nprobe' "$word")
    # in_list <answer> <LIST|LSUB> <folder>: whether the answer names that folder.
    in_list() { printf '%s\n' "$1" | tr -d '\r' | grep -qE "^\* $2 \([^)]*\) \"\.\" $(printf '%s' "$3" | sed 's/[.]/\\./g')\$"; }
    fresh_list() { imap_session "$ALICE_EMAIL" "$ALICE_KEY" 'a2 LIST "" "*"\r\na3 LSUB "" "*"\r\n'; }
    # open_list <tag>: a NOOP and a LIST on the connection open all along, and the LIST's answer once it is in.
    open_list() {
        printf '%s1 NOOP\n%s2 LIST "" "*"\n' "$1" "$1" >&7
        for _ in $(seq 1 10); do grep -qs "^${1}2 " "$SCRATCH/imap-open" && break; sleep 1; done
        sed -n "/^${1}1 /,/^${1}2 /p" "$SCRATCH/imap-open"
    }
    # A fifo, written as the probe goes, since macOS's bash 3.2 has no coproc.
    rm -f "$SCRATCH/imap-open" "$SCRATCH/imap-open.in"
    mkfifo "$SCRATCH/imap-open.in"
    openssl s_client -connect "localhost:$PORT_IMAPS" -quiet -crlf <"$SCRATCH/imap-open.in" >"$SCRATCH/imap-open" 2>/dev/null &
    open_client=$!
    exec 7>"$SCRATCH/imap-open.in"
    printf 'a1 LOGIN "%s" "%s"\n' "$ALICE_EMAIL" "$ALICE_KEY" >&7
    open_list a >/dev/null

    made_umlaut=$(api POST "/mail/$alice_id/mailboxes" "{\"name\":\"Ärger-$RUN\"}")
    made_projects=$(api POST "/mail/$alice_id/mailboxes" "{\"name\":\"$projects\"}")
    child=$(imap_session "$ALICE_EMAIL" "$ALICE_KEY" "a2 CREATE \"$projects.Acme\"\r\na3 SUBSCRIBE \"$projects.Acme\"\r\na4 APPEND \"$projects.Acme\" {${#message}+}\r\n$message\r\n")
    after_create=$(fresh_list)
    open_create=$(open_list b)
    renamed=$(api PUT "/mail/$alice_id/mailbox/$projects" "{\"name\":\"$work\"}")
    after_rename=$(fresh_list)
    open_rename=$(open_list c)
    api DELETE "/mail/$alice_id/mailbox/$work" >/dev/null
    after_delete=$(fresh_list)
    open_delete=$(open_list d)
    in_trash=$(imap_session "$ALICE_EMAIL" "$ALICE_KEY" "a2 SELECT Trash\r\na3 SEARCH SUBJECT \"$word\"\r\n")
    printf 'z LOGOUT\n' >&7
    exec 7>&-
    imap_stop "$open_client"

    open_seen() { if in_list "$1" LIST "$2"; then printf 'lists %s' "$2"; else printf 'does not list %s' "$2"; fi; }
    if [ -z "$alice_id" ]; then
        fail "Alice's session names no user"
    elif ! printf '%s' "$made_umlaut" | grep -qF "\"path\":\"$umlaut\"" || ! printf '%s' "$made_projects" | grep -qF "\"path\":\"$projects\""; then
        fail "the API did not make Ärger-$RUN as $umlaut and $projects: $(oneline "$made_umlaut") $(oneline "$made_projects")"
    elif ! printf '%s\n' "$child" | grep -q '^a4 OK'; then
        fail "making and filling $projects.Acme over IMAP failed: $(oneline "$child")"
    elif ! in_list "$after_create" LIST "$umlaut" || ! in_list "$after_create" LSUB "$umlaut" ||
        ! in_list "$after_create" LIST "$projects" || ! in_list "$after_create" LSUB "$projects"; then
        fail "a new connection does not list and subscribe the folders the API made: $(oneline "$after_create")"
    elif ! printf '%s' "$renamed" | grep -qF "\"path\":\"$work\""; then
        fail "the API did not rename $projects to $work: $(oneline "$renamed")"
    elif ! in_list "$after_rename" LIST "$work" || ! in_list "$after_rename" LIST "$work.Acme" ||
        ! in_list "$after_rename" LSUB "$work" || ! in_list "$after_rename" LSUB "$work.Acme" ||
        in_list "$after_rename" LIST "$projects" || in_list "$after_rename" LSUB "$projects.Acme"; then
        fail "a new connection does not list and subscribe $work and $work.Acme alone after the rename: $(oneline "$after_rename")"
    elif in_list "$after_delete" LIST "$work" || in_list "$after_delete" LIST "$work.Acme" ||
        in_list "$after_delete" LSUB "$work" || in_list "$after_delete" LSUB "$work.Acme"; then
        fail "a new connection still lists or subscribes $work after the delete: $(oneline "$after_delete")"
    elif ! printf '%s\n' "$in_trash" | tr -d '\r' | grep -qE '^\* SEARCH [0-9]+'; then
        fail "the message of $work.Acme is not in Trash after the delete: $(oneline "$in_trash")"
    else
        ok "a new connection lists and subscribes $umlaut and $projects, then $work and $work.Acme, then neither, and the mail is in Trash; the connection open all along after NOOP $(open_seen "$open_create" "$projects"), then $(open_seen "$open_rename" "$work"), then $(open_seen "$open_delete" "$work")"
    fi
else
    skip "probe 54 not selected"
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
