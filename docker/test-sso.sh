#!/usr/bin/env bash
# Single sign-on end to end on a scratch edge,mail,spam install of this working tree, behind Caddy under /eigen, with
# authentik as the login system in the install's own Compose project. The owner adds authentik as the provider of
# acme.test, and a DNS check is refused until the TXT record goes into the stack's Unbound, which the API resolves
# through; the check after it proves the domain. Then a person on acme.test signs in through Caddy and authentik's
# login and comes back as a new member, on the redirect address of that provider, while the shared callback address
# answers 404. Then the callback refuses a person whose address is off the domain onto Space's login page, which
# names the reason and loads. Last, authentik keeps the members in step over SCIM, its requests logged by a proxy: a
# new person becomes a member, a second full sync writes nothing, and a person disabled or deleted there is deactivated
# here, also soon after an admin's Reactivate. A person whose address changes there before their first sign-in gets a
# second account, which their sign-in opens and a disable ends; one disabled in the same change is deactivated.
#
# Usage:
#   ./docker/test-sso.sh
#   HARNESS_KEEP=1 ...   # leave the scratch install and authentik up
#
# Needs:  docker, curl, openssl, git, and the images ghcr.io/goauthentik/server:2026.8.7 and postgres:16-alpine, which
#         stay in the image cache afterwards. The API reaches authentik over plain http on the install's network, so
#         .env.production lists it in EIGEN_SSO_PRIVATE_ORIGINS, and the API resolves through Unbound only through this
#         harness's override.
#
# Runtime is a few minutes: the install's build, and authentik's first start, which migrates its database.

set -euo pipefail

. "$(dirname "$0")/probe-lib.sh"

AUTHENTIK_IMAGE=ghcr.io/goauthentik/server:2026.8.7
SSO_DOMAIN=acme.test
SYNC_ACTOR=authentik.providers.scim.tasks.scim_sync
CLIENT_ID=eigen-harness
CLIENT_SECRET="secret-$$"
MEMBER_PASSWORD="carol-$$"
SCIM_TOKEN=$(openssl rand -hex 32)
AUTHENTIK_TOKEN=$(openssl rand -hex 32)
# As addSsoProvider names it, so authentik can hold the redirect address before the provider exists.
PROVIDER_ID="sso-$(printf '%s' "$SSO_DOMAIN" | openssl dgst -sha256 | sed 's/^.* //' | cut -c1-16)"
CALLBACK="https://localhost/eigen/auth/sso/callback/$PROVIDER_ID"
# Where a sign-in starts and ends, as Space's login page sends it.
LOGIN_PAGE=https://localhost/space/login

# browser <curl args…>: curl as one person's browser, its cookies in $BROWSER_JAR, reaching Caddy and authentik at the
# addresses the API and authentik hand out, so Origin and every redirect are what a real browser sees.
browser() {
    curl -sk --max-time 30 --connect-to "localhost:443:127.0.0.1:$PORT_HTTPS" \
        --connect-to "authentik:9000:127.0.0.1:$PORT_AUTHENTIK" -b "$BROWSER_JAR" -c "$BROWSER_JAR" "$@" || true
}

# sso_sign_in <authentik username> <password>: in a fresh browser, from Eigen's start through authentik's login to
# Eigen's callback. Sets AUTHORIZE (the address the start answered), RETURN (where authentik sent the browser back) and
# LANDED (where Eigen's callback sent it on); each stays empty once a step before it failed.
sso_sign_in() {
    local flow query executor
    BROWSER_JAR=$(mktemp "$SCRATCH/browser.XXXXXX")
    RETURN=''
    LANDED=''
    AUTHORIZE=$(browser -X POST -H 'Content-Type: application/json' -H 'Origin: https://localhost' \
        -d "{\"providerId\":\"$PROVIDER_ID\",\"callbackURL\":\"$LOGIN_PAGE\",\"errorCallbackURL\":\"$LOGIN_PAGE\"}" \
        https://localhost/eigen/auth/sign-in/sso | sed -n 's/.*"url":"\([^"]*\)".*/\1/p')
    if [ -z "$AUTHORIZE" ]; then return 0; fi
    # A browser without a session goes to authentik's login flow, whose page drives the flow executor's JSON API: the
    # identification stage, then the password stage. Stage shapes as authentik 2026.8.7 answers them.
    flow=$(browser -o /dev/null -w '%{redirect_url}' "$AUTHORIZE")
    query=${flow#*\?}
    executor="http://authentik:9000/api/v3/flows/executor/$(printf '%s' "$flow" | sed -n 's#.*/if/flow/\([^/?]*\)/.*#\1#p')/"
    browser -G --data-urlencode "query=$query" "$executor" >/dev/null
    browser -L -H 'Content-Type: application/json' -d "{\"component\":\"ak-stage-identification\",\"uid_field\":\"$1\"}" \
        "$executor" >/dev/null
    if ! browser -L -H 'Content-Type: application/json' -d "{\"component\":\"ak-stage-password\",\"password\":\"$2\"}" \
        "$executor" | grep -q '"component": "xak-flow-redirect"'; then
        return 0
    fi
    # Signed in at authentik, the authorize address passes the implicit-consent flow and returns with a code.
    RETURN=$(browser -o /dev/null -w '%{redirect_url}' "$AUTHORIZE")
    case "$RETURN" in https://localhost/*) LANDED=$(browser -o /dev/null -w '%{redirect_url}' "$RETURN") ;; esac
}

# user_row <email>: the owner's row of that account in the Admin user list, or nothing.
user_row() { api GET /settings/users | awk '{ gsub(/\},\{"id"/, "}\n{\"id\""); print }' | grep -F "\"email\":\"$1\"" || true; }

# authentik <method> <path> [json]: the body of a call on authentik's API as its admin, on one line without spaces after
# colons, or nothing when it refused.
authentik() {
    curl -sf --max-time 60 -X "$1" -H "Authorization: Bearer $AUTHENTIK_TOKEN" -H 'Content-Type: application/json' \
        ${3:+-d "$3"} "http://127.0.0.1:$PORT_AUTHENTIK/api/v3$2" | tr -d '\n' | sed 's/": /":/g' || true
}

# authentik_person <username>: makes that person on $SSO_DOMAIN, in the group whose people SCIM sends; prints
# authentik's id of them.
authentik_person() {
    authentik POST /core/users/ \
        "{\"username\":\"$1\",\"name\":\"$1\",\"email\":\"$1@$SSO_DOMAIN\",\"groups\":[\"$GROUP_ID\"]}" |
        sed -n 's/^{"pk":\([0-9]*\).*/\1/p'
}

# Every SCIM request authentik sent so far, as "METHOD path status" lines. The proxy writes a line only after it
# answered, so a caller waits a moment first.
scim_requests() {
    dc logs --no-log-prefix scim-log 2>/dev/null |
        sed -n 's/.*"method":"\([A-Z]*\)".*"uri":"\([^"]*\)".*"status":\([0-9]*\).*/\1 \2 \3/p' || true
}

# full_sync: runs authentik's full SCIM sync and waits until it is done. Sets SYNCED to the requests that came meanwhile.
full_sync() {
    local seen
    # authentik starts full syncs of its own once the provider is there, and skips one that overlaps another.
    syncs_done
    seen=$(scim_requests | wc -l)
    authentik POST "/tasks/schedules/$SCHEDULE_ID/send/" >/dev/null
    syncs_done
    sleep 2
    SYNCED=$(scim_requests | tail -n "+$((seen + 1))")
}

# syncs_done: waits until authentik has run a full sync and none is waiting or running.
syncs_done() {
    local states started=$SECONDS
    until states=$(authentik GET "/tasks/tasks/?actor_name=$SYNC_ACTOR&page_size=100" | grep -o '"state":"[^"]*"') &&
        ! printf '%s\n' "$states" | grep -qv '"done"'; do
        if [ $((SECONDS - started)) -ge 300 ]; then abort "authentik's full SCIM sync did not finish within 5 minutes"; fi
        sleep 2
    done
}

# joined <email>: whether that account is a member without a password.
joined() { user_row "$1" | grep '"role":"member"' | grep -q '"twoFactor":"sso"'; }

# deactivated_by_put <email> <id>: waits up to a minute until authentik's PUT for that account is answered with 200 and
# the account is deactivated.
deactivated_by_put() {
    for _ in $(seq 1 30); do
        if printf '%s\n' "$(scim_requests)" | grep -qxF "PUT /scim/v2/Users/$2 200" &&
            user_row "$1" | grep -q '"deactivatedAt":[^n]'; then
            return 0
        fi
        sleep 2
    done
    return 1
}

# The value of one query parameter of a URL, percent-decoded.
query_param() {
    local value
    value=$(printf '%s' "$1" | tr '?&' '\n\n' | sed -n "s/^$2=//p" | head -n 1)
    printf '%b' "${value//%/\\x}"
}

scratch_init sso
new_install "eigentestsso$$"
write_override
free_port PORT_AUTHENTIK
# The API resolves through Unbound, the way its DNS check reaches a TXT record. In this harness's override only: an
# install keeps Docker's resolver for the API.
awk '{ print } /^  eigen-api:$/ { print "    dns: [\"${EIGEN_UNBOUND_IP}\"]" }' "$INSTALL/docker-compose.override.yml" \
    >"$SCRATCH/override.yml"
cat "$SCRATCH/override.yml" >"$INSTALL/docker-compose.override.yml"
printf 'EIGEN_SSO_PRIVATE_ORIGINS=http://authentik:9000\nEIGEN_SCIM_TOKEN=%s\n' "$SCIM_TOKEN" >"$INSTALL/.env.production"
chmod 600 "$INSTALL/.env.production"

header "Installing edge,mail,spam"
run_setup "$SCRATCH/setup.log" --user "$(id -u):$(id -g)" --yes --domain localhost --mail --mail-domain eigen.test \
    --contact-email admin@eigen.test --no-proxy --no-relay

# What authentik holds: the OIDC provider with a strict redirect address, its application, a person on the provider's
# domain and one off it. SCIM has an application of its own, bound to one group, so it sends only the people a probe
# puts there, and its group mapping skips every group.
cat >"$SCRATCH/authentik-blueprint.yaml" <<EOF
version: 1
metadata:
  name: Eigen harness
entries:
  - model: authentik_providers_oauth2.oauth2provider
    id: provider
    identifiers: { name: eigen }
    attrs:
      authorization_flow: !Find [authentik_flows.flow, [slug, default-provider-authorization-implicit-consent]]
      invalidation_flow: !Find [authentik_flows.flow, [slug, default-provider-invalidation-flow]]
      client_type: confidential
      client_id: $CLIENT_ID
      client_secret: $CLIENT_SECRET
      grant_types: [authorization_code]
      redirect_uris:
        - { matching_mode: strict, url: "$CALLBACK", redirect_uri_type: authorization }
      signing_key: !Find [authentik_crypto.certificatekeypair, [name, authentik Self-signed Certificate]]
      property_mappings:
        - !Find [authentik_providers_oauth2.scopemapping, [managed, goauthentik.io/providers/oauth2/scope-openid]]
        - !Find [authentik_providers_oauth2.scopemapping, [managed, goauthentik.io/providers/oauth2/scope-email]]
        - !Find [authentik_providers_oauth2.scopemapping, [managed, goauthentik.io/providers/oauth2/scope-profile]]
  - model: authentik_core.application
    identifiers: { slug: eigen }
    attrs: { name: Eigen, provider: !KeyOf provider }
  - model: authentik_core.user
    identifiers: { username: carol }
    attrs: { name: Carol, email: carol@$SSO_DOMAIN, password: $MEMBER_PASSWORD }
  - model: authentik_core.user
    identifiers: { username: dave }
    attrs: { name: Dave, email: dave@elsewhere.test, password: $MEMBER_PASSWORD }
  - model: authentik_providers_scim.scimmapping
    id: no-groups
    identifiers: { name: eigen-no-groups }
    attrs: { expression: raise SkipObject }
  - model: authentik_providers_scim.scimprovider
    id: scim
    identifiers: { name: eigen-scim }
    attrs:
      url: http://scim-log:8080/scim/v2
      token: $SCIM_TOKEN
      exclude_users_service_account: true
      property_mappings:
        - !Find [authentik_providers_scim.scimmapping, [managed, goauthentik.io/providers/scim/user]]
      property_mappings_group: [!KeyOf no-groups]
  - model: authentik_core.group
    id: people
    identifiers: { name: eigen-people }
  - model: authentik_core.application
    id: scim-app
    identifiers: { slug: eigen-scim }
    attrs: { name: Eigen SCIM, backchannel_providers: [!KeyOf scim] }
  - model: authentik_policies.policybinding
    identifiers: { target: !KeyOf scim-app, order: 0 }
    attrs: { group: !KeyOf people }
EOF
# The API has no access log, so authentik reaches it through a Caddy that does.
cat >"$SCRATCH/scim-log.Caddyfile" <<EOF
{
	auto_https off
}
:8080 {
	log {
		output stdout
		format json
	}
	reverse_proxy eigen-api:8000
}
EOF
chmod 644 "$SCRATCH/scim-log.Caddyfile"
cat >>"$INSTALL/docker-compose.override.yml" <<EOF
  authentik-db:
    image: postgres:16-alpine
    environment: { POSTGRES_USER: authentik, POSTGRES_PASSWORD: authentik, POSTGRES_DB: authentik }
    tmpfs: [/var/lib/postgresql/data]
    networks: [eigen]
  authentik:
    image: $AUTHENTIK_IMAGE
    command: allinone
    depends_on: [authentik-db]
    environment:
      AUTHENTIK_SECRET_KEY: "$(openssl rand -hex 32)"
      AUTHENTIK_BOOTSTRAP_TOKEN: "$AUTHENTIK_TOKEN"
      AUTHENTIK_POSTGRESQL__HOST: authentik-db
      AUTHENTIK_POSTGRESQL__USER: authentik
      AUTHENTIK_POSTGRESQL__PASSWORD: authentik
      AUTHENTIK_POSTGRESQL__NAME: authentik
    ports: ["127.0.0.1:$PORT_AUTHENTIK:9000"]
    networks: [eigen]
  scim-log:
    image: $EIGEN_FRONTEND_IMAGE
    command: caddy run --config /etc/scim-log/Caddyfile --adapter caddyfile
    volumes: ["$SCRATCH/scim-log.Caddyfile:/etc/scim-log/Caddyfile:ro"]
    networks: [eigen]
EOF
dc up -d authentik-db authentik scim-log >"$SCRATCH/authentik-up.log" 2>&1 || {
    sed 's/^/    /' "$SCRATCH/authentik-up.log"
    abort "authentik did not start"
}

ADMIN_EMAIL=alice@eigen.test
BASE="https://localhost:$PORT_HTTPS/eigen"
JAR="$SCRATCH/session"
if ! create_admin "$SCRATCH/setup.log" "probe-$RUN-password"; then
    abort "the setup link made no $ADMIN_EMAIL who signs in"
fi

# Its first start migrates its database, then applies its own blueprints in no fixed order. So ours goes in once the login
# flow is there, and authentik refuses it whole while a flow or a mapping it names is missing.
started=$SECONDS
until authentik GET /flows/instances/default-authentication-flow/ | grep -q '"slug":' &&
    curl -s --max-time 60 -H "Authorization: Bearer $AUTHENTIK_TOKEN" -F "file=@$SCRATCH/authentik-blueprint.yaml" \
        "http://127.0.0.1:$PORT_AUTHENTIK/api/v3/managed/blueprints/import/" | grep -q '"success": *true'; do
    if [ $((SECONDS - started)) -ge 600 ]; then
        dc logs --tail=30 authentik 2>&1 | sed 's/^/    /' || true
        abort "authentik did not take the blueprint within 10 minutes"
    fi
    sleep 3
done
ok "authentik is up and took the blueprint after $((SECONDS - started))s"

##############################################################################
header "Probe 1 — the owner adds authentik for $SSO_DOMAIN and proves the domain through Unbound"
##############################################################################
added=$(api POST /settings/sso/providers \
    "{\"domain\":\"$SSO_DOMAIN\",\"issuer\":\"http://authentik:9000/application/o/eigen/\",\"clientId\":\"$CLIENT_ID\",\"clientSecret\":\"$CLIENT_SECRET\"}")
step=$(api GET "/settings/sso/providers/$PROVIDER_ID/dns-record")
record_name=$(printf '%s' "$step" | sed -n 's/.*"name":"\([^"]*\)".*/\1/p')
record_value=$(printf '%s' "$step" | sed -n 's/.*"value":"\([^"]*\)".*/\1/p')
# A check before the record is refused, and must not keep the missing record from the check after it.
early=$(curl -sk -o /dev/null -w '%{http_code}' -b "$JAR" -X POST -H 'Content-Type: application/json' \
    -H 'Origin: https://localhost' -d '{}' "$BASE/settings/sso/providers/$PROVIDER_ID/dns-record/check" || true)
dc exec -T -u 0 -e DOMAIN="$SSO_DOMAIN" -e NAME="$record_name" -e VALUE="$record_value" unbound sh -c '
printf "server:\n    local-zone: \"%s.\" static\n    local-data: '"'"'%s. TXT \"%s\"'"'"'\n" "$DOMAIN" "$NAME" "$VALUE" \
    >>/etc/unbound/unbound.conf && kill -HUP 1' >/dev/null 2>&1 || true
for _ in $(seq 1 20); do
    if dc exec -T unbound drill @127.0.0.1 TXT "$record_name" 2>/dev/null | grep -qF "\"$record_value\""; then break; fi
    sleep 1
done
proven=$(api POST "/settings/sso/providers/$PROVIDER_ID/dns-record/check" '{}')
if ! printf '%s' "$added" | grep -qF "\"providerId\":\"$PROVIDER_ID\""; then
    fail "the add answered '$added'"
elif ! printf '%s' "$added" | grep -qF "\"redirectUrl\":\"$CALLBACK\""; then
    fail "the provider's redirect address is not $CALLBACK: '$added'"
elif [ "$record_name" != "_eigen-$PROVIDER_ID.$SSO_DOMAIN" ] || [ -z "$record_value" ]; then
    fail "the DNS step answered '$step'"
elif [ "$early" != 409 ]; then
    fail "the check before $record_name was in Unbound answered $early, not 409"
elif ! printf '%s' "$proven" | grep -q '"domainVerified":true'; then
    fail "with $record_name in Unbound the check answered '$proven'"
else
    ok "added with the redirect address $CALLBACK; refused before $record_name was in Unbound, then it proved $SSO_DOMAIN"
fi

##############################################################################
header "Probe 2 — carol@$SSO_DOMAIN signs in through Caddy and authentik and becomes a member"
##############################################################################
sso_sign_in carol "$MEMBER_PASSWORD"
carol_session=$(browser https://localhost/eigen/auth/get-session)
carol_id=$(printf '%s' "$carol_session" | grep -o '"userId":"[^"]*"' | head -n 1 | cut -d'"' -f4 || true)
calendar=$(browser -o /dev/null -w '%{http_code}' "https://localhost/eigen/calendar/$carol_id/event-range/1802131200/1802304000")
carol_row=$(user_row "carol@$SSO_DOMAIN")
if [ -z "$AUTHORIZE" ]; then
    fail "the sign-in start answered no authorize address"
elif [ -z "$RETURN" ]; then
    fail "authentik's login as carol did not finish (authorize address $AUTHORIZE)"
elif [ "$LANDED" != "$LOGIN_PAGE" ]; then
    fail "the callback $RETURN sent the browser to '$LANDED', expected $LOGIN_PAGE"
elif ! printf '%s' "$carol_session" | grep -qF "\"email\":\"carol@$SSO_DOMAIN\""; then
    fail "the session after the callback is '$carol_session'"
elif [ "$calendar" != 200 ]; then
    fail "carol's session reads her calendar with $calendar, expected 200"
elif ! printf '%s' "$carol_row" | grep -q '"role":"member"' || ! printf '%s' "$carol_row" | grep -q '"sso":"linked"'; then
    fail "the owner's user list shows carol as '$carol_row', expected a linked member"
else
    ok "the callback sent carol on to $LOGIN_PAGE, her session reads her calendar, and she is a linked member"
fi

##############################################################################
header "Probe 3 — authentik sent the browser back to the provider's own callback, and the shared one is closed"
##############################################################################
redirect_uri=$(query_param "$AUTHORIZE" redirect_uri)
shared=$(browser -o /dev/null -w '%{http_code}' "https://localhost/eigen/auth/sso/callback?code=probe&state=probe")
if [ "$redirect_uri" != "$CALLBACK" ]; then
    fail "the authorize address names the redirect address '$redirect_uri', expected $CALLBACK"
elif [ "${RETURN%%\?*}" != "$CALLBACK" ]; then
    fail "authentik sent the browser back to '$RETURN', expected $CALLBACK"
elif [ "$shared" != 404 ]; then
    fail "/eigen/auth/sso/callback answered $shared, expected 404"
else
    ok "authentik matched $CALLBACK strictly and returned there; /eigen/auth/sso/callback → 404"
fi

##############################################################################
header "Probe 4 — a person off $SSO_DOMAIN is refused onto the login page, which loads"
##############################################################################
sso_sign_in dave "$MEMBER_PASSWORD"
page=''
if [ -n "$LANDED" ]; then page=$(browser -o /dev/null -w '%{http_code} %{content_type}' "$LANDED"); fi
if [ -z "$RETURN" ]; then
    fail "authentik's login as dave did not finish (authorize address '$AUTHORIZE')"
elif [ "${LANDED%%\?*}" != "$LOGIN_PAGE" ]; then
    fail "the callback sent dave to '$LANDED', expected $LOGIN_PAGE"
elif [ "$(query_param "$LANDED" error)" != address_off_domain ]; then
    fail "the callback sent dave to '$LANDED', expected error=address_off_domain"
elif [ "${page%%;*}" != "200 text/html" ]; then
    fail "the login page $LANDED answered '$page', expected 200 and an HTML page"
elif [ -n "$(user_row dave@elsewhere.test)" ]; then
    fail "the refused sign-in made an account for dave@elsewhere.test"
else
    ok "the callback sent dave to $LOGIN_PAGE with error=address_off_domain, the page loads, and no account was made"
fi

##############################################################################
header "Probe 5 — erin and frank join authentik's group and become members, and a second full sync writes nothing"
##############################################################################
SCHEDULE_ID=$(authentik GET "/tasks/schedules/?actor_name=$SYNC_ACTOR" | first_id)
GROUP_ID=$(authentik GET '/core/groups/?name=eigen-people' | grep -o '"pk":"[^"]*"' | head -n 1 | cut -d'"' -f4 || true)
if [ -z "$SCHEDULE_ID" ] || [ -z "$GROUP_ID" ]; then
    abort "authentik has no full SCIM sync ('$SCHEDULE_ID') or no group eigen-people ('$GROUP_ID')"
fi
erin_pk=$(authentik_person erin)
frank_pk=$(authentik_person frank)
full_sync
# authentik goes through the logging proxy, so the address an operator enters is checked here.
public=$(curl -sk --max-time 30 -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $SCIM_TOKEN" \
    "$BASE/scim/v2/ServiceProviderConfig" || true)
full_sync
# A read that fails ends the sync before it compares anybody. authentik sends a new person at once too, so a PUT for an
# answer it did not like may come before the second sync.
unexpected=$({ printf '%s\n' "$SYNCED" | grep -v '^GET .* 200$'; scim_requests | grep '^PUT '; } || true)
if ! joined "erin@$SSO_DOMAIN" || ! joined "frank@$SSO_DOMAIN"; then
    fail "erin and frank are not both members without a password: $(scim_requests | tr '\n' ';')"
elif ! printf '%s\n' "$SYNCED" | grep -q '^GET /scim/v2/Users'; then
    fail "the second full sync never reached Eigen: '$SYNCED'"
elif [ -n "$unexpected" ]; then
    fail "authentik sent people again though nothing changed, or a read failed: $unexpected"
elif [ "$public" != 200 ]; then
    fail "/eigen/scim/v2/ServiceProviderConfig answered $public through Caddy, expected 200"
else
    ok "erin and frank became members without a password, and two full syncs sent neither again; /eigen/scim/v2 answers through Caddy"
fi

##############################################################################
header "Probe 6 — erin disabled and frank deleted in authentik are deactivated, and no group was written"
##############################################################################
erin_put="PUT /scim/v2/Users/$(user_row "erin@$SSO_DOMAIN" | first_id) 200"
frank_delete="DELETE /scim/v2/Users/$(user_row "frank@$SSO_DOMAIN" | first_id) 204"
authentik PATCH "/core/users/$erin_pk/" '{"is_active":false}' >/dev/null
authentik DELETE "/core/users/$frank_pk/" >/dev/null
# Eigen answers either request only once the person is deactivated.
for _ in $(seq 1 30); do
    sent=$(scim_requests)
    if printf '%s\n' "$sent" | grep -qxF "$erin_put" && printf '%s\n' "$sent" | grep -qxF "$frank_delete"; then break; fi
    sleep 2
done
if ! printf '%s\n' "$sent" | grep -qxF "$erin_put" || ! printf '%s\n' "$sent" | grep -qxF "$frank_delete"; then
    fail "authentik did not send both '$erin_put' and '$frank_delete': $(printf '%s' "$sent" | tr '\n' ';')"
elif ! user_row "erin@$SSO_DOMAIN" | grep -q '"deactivatedAt":[^n]'; then
    fail "erin is still active after the PUT"
elif ! user_row "frank@$SSO_DOMAIN" | grep -q '"deactivatedAt":[^n]'; then
    fail "frank is still active after the DELETE, or the account is gone"
elif printf '%s\n' "$sent" | grep '/scim/v2/Groups' | grep -qv '^GET '; then
    fail "authentik wrote a group: $(printf '%s\n' "$sent" | grep '/scim/v2/Groups' | tr '\n' ';')"
else
    ok "a PUT deactivated erin and a DELETE deactivated frank, whose account stayed; authentik wrote no group"
fi

##############################################################################
header "Probe 7 — erin enabled again stays deactivated, and a disable after an admin's Reactivate reaches Eigen"
##############################################################################
erin_id=$(user_row "erin@$SSO_DOMAIN" | first_id)
# erin_set <true|false>: sets erin's state in authentik and waits up to a minute for the PUT that brings it.
erin_set() {
    local before
    before=$(scim_requests | grep -cxF "$erin_put" || true)
    authentik PATCH "/core/users/$erin_pk/" "{\"is_active\":$1}" >/dev/null
    for _ in $(seq 1 30); do
        sleep 2
        if [ "$(scim_requests | grep -cxF "$erin_put" || true)" -gt "$before" ]; then return 0; fi
    done
    return 1
}
if ! erin_set true; then
    fail "authentik sent no PUT when erin was enabled again"
elif ! user_row "erin@$SSO_DOMAIN" | grep -q '"deactivatedAt":[^n]'; then
    fail "enabling erin in authentik reactivated her in Eigen"
elif ! api PUT "/settings/user/$erin_id/active" '{"active":true}' | grep -q '"success":true' ||
    user_row "erin@$SSO_DOMAIN" | grep -q '"deactivatedAt"'; then
    fail "the admin's Reactivate did not bring erin back"
elif ! erin_set false; then
    fail "authentik sent no PUT for erin disabled after Reactivate"
elif ! user_row "erin@$SSO_DOMAIN" | grep -q '"deactivatedAt":[^n]'; then
    fail "erin is still active after the second disable"
else
    ok "enabling erin left her deactivated, and the disable after Reactivate deactivated her again"
fi

##############################################################################
header "Probe 8 — grace's address changes before her first sign-in, and disabling her ends the account she uses"
##############################################################################
grace_pk=$(authentik_person grace)
henry_pk=$(authentik_person henry)
# Before the sync, so no task for her is left to race the one that brings her new address.
authentik POST "/core/users/$grace_pk/set_password/" "{\"password\":\"$MEMBER_PASSWORD\"}" >/dev/null
# Once it is done authentik has linked both; an address changed earlier would come in her first POST.
full_sync
grace_old=$(user_row "grace@$SSO_DOMAIN" | first_id)
henry_id=$(user_row "henry@$SSO_DOMAIN" | first_id)
grace_put="PUT /scim/v2/Users/$grace_old 404"
authentik PATCH "/core/users/$grace_pk/" "{\"email\":\"grace-new@$SSO_DOMAIN\"}" >/dev/null
for _ in $(seq 1 30); do
    sent=$(scim_requests)
    grace_new=$(user_row "grace-new@$SSO_DOMAIN" | first_id)
    if [ -n "$grace_new" ] && printf '%s\n' "$sent" | grep -qxF "$grace_put"; then break; fi
    sleep 2
done
sso_sign_in grace "$MEMBER_PASSWORD"
grace_user=$(browser https://localhost/eigen/auth/get-session | grep -o '"userId":"[^"]*"' | head -n 1 | cut -d'"' -f4 || true)
authentik PATCH "/core/users/$grace_pk/" '{"is_active":false}' >/dev/null
if [ -z "$grace_old" ]; then
    fail "the full sync made no account for grace: $(printf '%s' "$sent" | tr '\n' ';')"
elif ! printf '%s\n' "$sent" | grep -qxF "$grace_put"; then
    fail "authentik did not send '$grace_put': $(printf '%s' "$sent" | tr '\n' ';')"
elif [ -z "$grace_new" ] || [ "$grace_new" = "$grace_old" ]; then
    fail "after the 404 authentik made no second account at grace-new@$SSO_DOMAIN ('$grace_new'): $(printf '%s' "$sent" | tr '\n' ';')"
elif [ -z "$RETURN" ]; then
    fail "authentik's login as grace did not finish (authorize address '$AUTHORIZE')"
elif [ "$grace_user" != "$grace_new" ]; then
    fail "grace's sign-in landed on '$LANDED' as account '$grace_user', expected $grace_new, which SCIM made"
elif ! deactivated_by_put "grace-new@$SSO_DOMAIN" "$grace_new"; then
    fail "disabling grace did not deactivate $grace_new: $(user_row "grace-new@$SSO_DOMAIN"); $(scim_requests | tr '\n' ';')"
elif grace_session=$(browser https://localhost/eigen/auth/get-session) && [ "$grace_session" != null ]; then
    fail "grace's browser is still signed in after the disable: '$grace_session'"
else
    ok "a 404 made authentik create grace again at her new address, she signed in to that account, and the disable ended it and her session"
fi

##############################################################################
header "Probe 9 — henry gets a new address and is disabled in one change, and is deactivated"
##############################################################################
authentik PATCH "/core/users/$henry_pk/" "{\"email\":\"henry-new@$SSO_DOMAIN\",\"is_active\":false}" >/dev/null
if [ -z "$henry_id" ]; then
    fail "the full sync made no account for henry: $(scim_requests | tr '\n' ';')"
elif ! deactivated_by_put "henry@$SSO_DOMAIN" "$henry_id"; then
    fail "henry's PUT did not deactivate $henry_id: $(user_row "henry@$SSO_DOMAIN"); $(scim_requests | tr '\n' ';')"
elif [ -n "$(user_row "henry-new@$SSO_DOMAIN")" ]; then
    fail "the disable made an account for henry at his new address: $(user_row "henry-new@$SSO_DOMAIN")"
else
    ok "one PUT with a new address and active false deactivated henry and made no second account"
fi

##############################################################################
header "Result"
##############################################################################
probe_summary
