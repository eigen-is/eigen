# Proposal: rspamd sidecar, inbound spam filtering and mark-as-spam training

This proposal adds a spam filter to Eigen's own mail server. Today every message that arrives from the internet lands in the inbox, and Report Spam only moves a message to Junk, which teaches nothing. The design adds rspamd, a spam filter that runs as its own container beside Postfix. It scores what arrives on port 25, and it learns from Report Spam and a new Not spam button.

**Status:** phase 0 is built: rspamd scores port 25, with Valkey as its store, in the `spam` profile, which setup adds with mail unless the operator answers no ([MAIL.md](../MAIL.md#rspamd-scores-only-what-other-servers-send-on-port-25)). Phases 1 to 3 are not built. Tobias reviewed the design against `develop` in [issue #18](https://github.com/eigen-is/eigen/issues/18) and tested rspamd 4.3.1 with Valkey. [§ The owner's rulings](#the-owners-rulings) lists what the owner ruled on 1 December 2026. It ships in the release after 0.5.0. [ROADMAP.md](../ROADMAP.md) keeps its row, as the cheaper route to what [PROPOSAL_STALWART_MAIL.md](PROPOSAL_STALWART_MAIL.md) was meant to solve.

## In short

- rspamd runs as a Postfix milter (a filter Postfix calls for each message) in the `spam` compose profile, beside `mail`. It scans port 25 only, so authenticated submission (465 and 587) and mail the API sends are never scored. A dead or hung rspamd delays a session by seconds, then mail flows unscored, as today.
- rspamd keeps what it learns in Valkey, the BSD-licensed fork of Redis. Both are Eigen images, pinned and released like the other five, which an update from an older launcher pulls too. Valkey keeps its data in a named Docker volume, outside backups.
- The verdict travels in an Eigen-owned `X-Eigen-Spam` header. Postfix strips that header from inbound mail before rspamd adds it, so a sender cannot forge it. `Mail.mailboxDeliver` routes on it only on a server with `RSPAMD_URL` set.
- Training intent is explicit. The move API gains a `train: 'spam' | 'ham'` field, set by Report Spam, a new Not spam button and the undo slot. The server never guesses intent from folders. Autolearn from very sure scores runs beside it, so the statistics can start on a small server.
- An invitation in Junk does not touch the calendar. Not spam runs it again, and the invitation code already drops what is not newer than the copy it holds, so no table is needed.
- v1 only classifies. SMTP-time rejection stays off until real scores were measured.
- About 4 to 6 working days for phases 0 to 2.

## Goals

1. **Spam lands in Junk, not INBOX.** Today every inbound message goes to INBOX. There is no scoring anywhere in the pipeline.
2. **Inbound authentication checks.** SPF, DKIM and DMARC are checked on arrival. Rejection of the worst scores at SMTP time is a later, gated step. v1 only classifies, so a false positive can always be rescued from Junk.
3. **The filter learns from users.** Report Spam trains the statistics, and Not spam and undo untrain them. The intent travels with the request from end to end.
4. **Zero change without the sidecar.** A server without the sidecar, such as one whose operator turned the spam filter off at setup, or with rspamd down, delivers exactly as today. That holds for forged spam headers too. Two layers hold this: Postfix strips inbound copies of the verdict header, and the API ignores the header unless `RSPAMD_URL` is set.

## Non-goals

- **JMAP, server-side mail search, Sieve scripting.** That is the Stalwart proposal ([PROPOSAL_STALWART_MAIL.md](PROPOSAL_STALWART_MAIL.md)). This proposal stays on the Maildir, Dovecot and Postfix stack.
- **Replacing OpenDKIM.** Outbound DKIM signing stays in the Postfix container. rspamd can sign DKIM and ARC, which is an open question, not v1.
- **Per-user statistics.** One classifier for the whole server in v1 ([§ Risks](#risks-and-caveats)).
- **Training from IMAP clients.** Dragging mail to Junk in Thunderbird moves the file through Dovecot and never reaches the API. Catching that needs an IMAPSieve hook in the Dovecot container (phase 3, optional).

## Current state

Full architecture in [IMAP.md](../IMAP.md) and [MAIL.md](../MAIL.md). The facts that drive this design:

- **Inbound**: internet → Postfix (:25) → pipe transport `eigen-deliver` (`docker/postfix/eigen-deliver`) → `POST /mail/deliver/:to` (`apps/api/src/routes/mail.ts`) → `Mail.mailboxDeliver` (`apps/api/src/lib/mail/mail-domain.ts`). That last step always appends to `MAILBOX_INBOX`.
- **Outbound from the API uses the same listener.** `sendMail` relays through `SMTP_HOST=postfix` port 25 (`createTransport` in `apps/api/src/lib/mailer/mailer.ts`). Port 25 carries both internet mail and Eigen's own outbound, so the design must exempt the latter.
- **Submission listeners inherit milters.** `submission` (587) and `smtps` (465) are separate `smtpd` services in `docker/postfix/master.cf.template` with no `-o smtpd_milters` override. A global milter change starts to filter authenticated clients too.
- **Report Spam is a plain folder move.** `handleReportSpamByIds` (`apps/mail/src/components/mail/hooks/use-mail-actions.ts`) → `PUT /mail/:ownerId/message/move` → `Mail.messageMove` → Maildir rename and DB update. The button shows in every mailbox except Junk, Trash and Sent included (`onReportSpam` in `apps/mail/src/components/mail/email-detail.tsx`). The folder-picker move to Junk already toasts "Reported as spam" (`moveEmailByIdOnly` in `use-mail-actions.ts`).
- **Undo is a replayed move.** The single-slot undo (`z` or the toast) records `{from, to}` and moves the message back. It carries no intent. "Undo a spam report from Trash" and "delete spam" are both `Junk → Trash` on the wire, so folder moves alone cannot say what the user meant.
- **iMIP runs only at delivery.** `processInboundImip` has one call site, `mailboxDeliver`. Our own OpenDKIM's `Authentication-Results` header must show a DKIM pass aligned with the From domain (`verifyImipSender` in `apps/api/src/lib/mail/imip-auth.ts`). Only then does it act. The calendar drops an invitation that is not newer than the copy it holds ("nothing newer to apply" in `apps/api/src/lib/calendar/invitations.ts`).
- **Junk is already a standard mailbox**: in `STANDARD_MAILBOXES` (`packages/lib/src/constants/mailboxes.ts`), mapped to IMAP `\Junk` (`docker/dovecot/dovecot.conf`), left out of search (`SEARCH_EXCLUDED_MAILBOXES` in `apps/api/src/lib/mail/maildb.ts`).
- **Milter support exists**: OpenDKIM at `inet:127.0.0.1:8891` with `milter_default_action = accept` (`docker/postfix/main.cf.template`). But the OpenDKIM-failure fallback runs `sed -i '/milter/d'` (`docker/postfix/entrypoint.sh`), which also deletes any rspamd milter line. The fallback must become targeted.
- **The subnet and its gateway.** `./eigen setup` writes `EIGEN_SUBNET` and `EIGEN_UNBOUND_IP`, with no default in compose. `mynetworks` and OpenDKIM's `InternalHosts` render from `EIGEN_SUBNET`: loopback plus the subnet minus its gateway. The entrypoint learns the gateway from the default route ([MAIL.md](../MAIL.md#submission-is-held-to-the-logins-own-address)). Under Docker Desktop, and under rootless Docker with its default `builtin` port driver, every client of a published port arrives from that gateway.
- **A recursive resolver already runs**: `unbound` in the `mail` profile, which Postfix uses through `dns:`. Blocklist lookups are refused or answered wrongly through public resolvers such as 8.8.8.8, which is the usual pain point of an rspamd install. Here it is already solved.
- **Every image is Eigen's own.** A release install gets only the launcher and the Compose files (`write_bundle` in `./eigen`), never `docker/`. So no config can be mounted from the repo. `./eigen` pins, pulls, updates and rolls back the images in `IMAGES`, which a test keeps equal to `IMAGE_NAMES` in `apps/api/src/lib/config/release.ts`. `publish.yml` builds each one in its matrix.
- **New-mail notifications** fire in the `received` store callback (`Mail.init` in `mail-domain.ts`) for every new message, whatever its mailbox.

## Design

### 1. Containers

Built in phase 0, and described in [MAIL.md § rspamd scores only what other servers send on port 25](../MAIL.md#rspamd-scores-only-what-other-servers-send-on-port-25) and the sections after it. Where the build differs from the design that stood here:

- Postfix, not rspamd, keeps Eigen's own mail from rspamd: a client map (`smtpd_milter_maps`) gives the subnet, minus its gateway, OpenDKIM alone. So no `want_spam` rule is needed, and the app's sends never wait for a hung or restarting rspamd. rspamd's one settings rule turns off the address checks for the subnet, whose only mail it sees is the gateway's.
- Postfix reaches the milter on a socket in a volume only the two share, and the milter scans itself, with no other scanner. Valkey joins no network and listens on a socket in a volume only rspamd shares.
- The controller takes `RSPAMD_PASSWORD` in plain from its environment, since a hash made at start would show on a command line.
- The GTUBE rejection is off, and `local_addrs` is loopback only, in `override.d`.
- The autolearn thresholds and their reason: [MAIL.md § Autolearn takes only clear cases](../MAIL.md#autolearn-takes-only-clear-cases).

### 2. Postfix wiring

Built in phase 0: [MAIL.md § Only rspamd writes the spam verdict](../MAIL.md#only-rspamd-writes-the-spam-verdict) and [§ A dead or hung rspamd costs seconds, never mail](../MAIL.md#a-dead-or-hung-rspamd-costs-seconds-never-mail). The OpenDKIM endpoint is one parameter, `dkim_milters`, which the submission services and the client map use and the OpenDKIM fallback empties.

### 3. Junk routing in `mailboxDeliver`

The one real code change on the inbound path. Delivery bypasses Dovecot's LDA (pipe to HTTP), so no Sieve step can file spam, and the API routes it. `mailboxDeliver` already parses the message. The parse moves up. If the server declares rspamd (`RSPAMD_URL` set), the target mailbox comes from the trusted verdict header. Without it the header is ignored, so a server without rspamd keeps today's behavior even against forged headers:

```typescript
// mail-domain.ts (sketch)
public async mailboxDeliver(message: Buffer, receivedAt?: Date): Promise<string> {
    const parsed = parseMail(message);
    // parseHeaders decodes X-Eigen-Spam into a typed field: the parser exposes no raw header map
    const isSpam = rspamdEnabled() && parsed.spam;
    const uniqueId = await this.store.append(isSpam ? MAILBOX_JUNK : MAILBOX_INBOX, message, { receivedAt });
    // iMIP only for mail in INBOX, reusing `parsed`
    return uniqueId;
}
```

**An invitation in Junk waits for Not spam.** Mail routed to Junk does not reach `processInboundImip`, so calendar spam stays out of the calendar. A message can move out of Junk with `train: 'ham'` ([§ 4](#4-the-learn-loop-explicit-intent-not-folder-inference)). Then `messageMove` reads its raw file and runs `verifyImipSender` on its stored headers, as delivery does. If it carries a calendar part, `messageMove` runs `processInboundImip`. It needs no table and no MailDB migration. The calendar already drops an invitation that is not newer than the copy it holds, so running one twice changes nothing. A test proves that before anything relies on it: Not spam twice on one invitation gives one event, and an old REQUEST after an update changes nothing. If it does not hold, the fallback is a small `imip_pending` table in MailDB v8. Delivery writes a row for an invitation routed to Junk, and a run or a delete clears it.

Accepted: a user reports an invitation from INBOX as spam, deletes its event, and then clicks Not spam. The event comes back. A move out of Junk through the folder picker sends no `train`, so it does not run the invitation.

**Notification suppression.** The `received` callback (`Mail.init` in `mail-domain.ts`) skips `notifications.persist` for messages that arrive in Junk. The `MAIL_RECEIVED` SSE still fires, so the Junk count updates.

### 4. The learn loop: explicit intent, not folder inference

Folder moves cannot say what the user meant. Report Spam is offered from every mailbox except Junk, Trash included. So "undo a report that started in Trash" and "delete spam" are the same `Junk → Trash` move. The undo slot replays moves without knowing why. So the intent travels with the request:

- `PUT /mail/:ownerId/message/move` gains an optional `train?: 'spam' | 'ham'` field. The server trains on that field alone, and never guesses.
- The browser sets it. `handleReportSpamByIds` sends `'spam'`. The folder-picker move to Junk, which the UI already labels "Reported as spam", sends `'spam'`. A new Not spam button in the Junk view moves to INBOX with `'ham'`. The `Undoable` slot records the opposite value, so `z` and toast-undo reverse the training exactly, from any mailbox. `Junk → Trash` sends nothing: deleting spam is not a ham signal.
- `train: 'ham'` out of Junk also runs a held invitation ([§ 3](#3-junk-routing-in-mailboxdeliver)).

On the server, training runs after the move and apart from it:

```typescript
// mail-domain.ts (sketch)
async messageMove(messageId: string, targetMailbox: string, train?: 'spam' | 'ham'): Promise<void> {
    // ... existing lookup + canonicalisation ...
    await this.store.move(messageId, targetMailbox);
    this.emit(SSEventType.MAIL_MOVED, { messageId, mailbox: email.mailbox, toMailbox: targetMailbox });
    if (train) this.trainSpamFilter(messageId, train); // void async chain, fully caught
}
```

`trainSpamFilter` reads the raw message by id, so its new location is fine, and posts it, inside one caught chain. A read failure, a network failure or an rspamd error only ever writes a log line, and never blocks or fails the move.

A new `apps/api/src/lib/mail/rspamd.ts` holds the small HTTP client (`POST ${RSPAMD_URL}/learnspam` or `/learnham`, the raw RFC 822 body, a plaintext `Password` header):

- **No-op without `RSPAMD_URL`.** Servers without the sidecar are unaffected.
- **Two refusals are success.** HTTP 208 (`has been already learned as spam, ignore it` in `stat_process.c`): the learn cache dedupes a repeat by message hash. And the refusal for a message that rspamd already puts in that class with high confidence (`already in class ham; probability 99.05%`). Other failures (auth, transport, config) are logged.
- **A class flip needs no unlearn call.** The learn cache sees a learn of the opposite class. It unlearns the old class and learns the new one in one step. Undo and redo therefore end on the user's last intent.

### 5. Config: one credential lifecycle

Two API env vars: `RSPAMD_URL` (`http://rspamd:11334`, also the routing gate of phase 1) and `RSPAMD_PASSWORD`. Phase 0 built the password: `configureEntries` makes it once, `.env.example` describes it in prose, rspamd gets it as `RSPAMD_PASSWORD` and the subnet as `RSPAMD_SUBNET`, and its entrypoint refuses to start without it ([MAIL.md § Only rspamd's controller is on the network, behind a password](../MAIL.md#only-rspamds-controller-is-on-the-network-behind-a-password)). Phase 1 adds `RSPAMD_URL`, and both reach the API. What is left:

| Touchpoint | Change |
|---|---|
| `apps/api/src/cli/configure.ts` | If absent, `configureEntries` also sets `RSPAMD_URL=http://rspamd:11334`. `./eigen update` runs `configure --backfill`, which only appends missing keys. |
| `.env.example` | `RSPAMD_URL` beside the password's prose. |
| `docker-compose.yml` | `eigen-api` gets `RSPAMD_URL` and `RSPAMD_PASSWORD`. |

**Frozen-format impact: none.** The added headers live in the message file like any other header. No MailDB migration, no Yjs root, drive value or MIME constant changes.

## Phased rollout

| Phase | Scope | Result |
|---|---|---|
| **0: sidecar, observe only** | The `rspamd` and `valkey` Eigen images and their release wiring (`IMAGES`, `IMAGE_NAMES`, the `publish.yml` matrix). Milter wiring with per-milter timeouts and the submission and smtps overrides. The `X-Eigen-Spam` strip and stamp, the client map that keeps Eigen's own mail from rspamd, the gateway rule, the targeted OpenDKIM fallback. Greylisting off, reject off. The `RSPAMD_PASSWORD` lifecycle, since the image refuses to start without it. No change to how the API handles mail. | SPF, DKIM and DMARC checked. Scores visible as headers in delivered mail. No change a user sees. Fail-open measured. |
| **1: Junk routing** | `RSPAMD_URL` (compose and backfill), the `mailboxDeliver` gate and header check, no iMIP for mail in Junk, notification suppression. | Spam lands in Junk. The fix a user sees. |
| **2: learn loop** | `rspamd.ts`, `train` through the move API, the browser's intent callsites and the Not spam button. The opposite intent in undo, the invitation run on Not spam. | Report Spam trains the filter, undo untrains it, and a rescued invitation reaches the calendar. |
| **3: rejection and polish (gated, optional)** | SMTP-time `reject` after measured production scores: a config flip, rolled back by turning it off. Dovecot IMAPSieve to `rspamc` for IMAP moves, ARC signing, greylisting revisited. | Rejection of the worst spam at the door. Training from outside IMAP clients. |

Phases 1 and 2 ship in one release, so an invitation in Junk always has its way back. Phases 0 to 2 take about 4 to 6 working days, Tobias's estimate, not a measurement. The new images and their release wiring are most of the difference from the first estimate of 2 to 3 days.

## Verification gate

Unit tests around `mailboxDeliver` alone are not enough. The change spans container startup, SMTP policy, untrusted parsing, undo, the calendar and the update scripts. Each phase lands with its part of:

- The pinned images build, and rspamd's config check passes.
- A forged `X-Eigen-Spam` or `X-Spam-Status` delivered with rspamd healthy, stopped, and hung (listening but silent) never routes to Junk. The worst SMTP delay stays within the milter timeouts, and port 25 keeps accepting.
- With `RSPAMD_URL` unset, the API ignores a forged header.
- Authenticated submission on 465 and 587 is never scanned or rejected. API mail is delivered and unscored on the subnet setup chose.
- A sender that arrives from the gateway is not judged by SPF or IP blocklists.
- A DKIM-signed invitation still reaches the calendar with rspamd running.
- Inbox and Junk routing, the SSE and count refresh, and no notification for Junk.
- Learn spam, a repeat learn (208, success), the high-confidence refusal (success), a learn of the opposite class, a wrong password (refused).
- Report Spam and undo from every mailbox that shows the button, Trash included, send the matching train and untrain pair.
- A read failure, a controller failure and a move failure each leave the move intact. Training never blocks a user action.
- An invitation in Junk has no calendar effect. Not spam gives exactly one event, and Not spam again after another trip through Junk adds none. An old REQUEST after an update changes nothing.
- Valkey keeps what it learned across a restart.
- Fresh setup, a flag-driven `./eigen setup`, the `./eigen update` backfill and a setup rerun all end with the same non-empty `RSPAMD_PASSWORD` in `.env.production`.
- An OpenDKIM startup failure leaves rspamd filtering active.

## Risks and caveats

- **Statistics cold start.** The statistics stay off until 200 learns per class. Rules (blocklists, SPF and DMARC failures, heuristics) work from day one, which is most of the win. Autolearn fills both classes on a small server.
- **False positives.** With `add_header` at 6, greylisting off and rejection off, v1 loses nothing. At worst a good mail sits in Junk until rescued, which also trains the filter the right way. Users must know to look in Junk.
- **One classifier for the server.** One user's spam vote affects everyone's scores. Fine at today's scale. If that changes, rspamd supports per-user statistics.
- **IMAP moves do not train** until phase 3.
- **Valkey is a new stateful service** outside backups. Losing it means learning again, not losing data.
- **Footprint.** Measured by Tobias: rspamd 372 MB unpacked and 145 MB RAM idle, Valkey 84 MB and 5 MB. Two more containers, in the `spam` profile.

## Open questions

1. **Greylisting.** Revisit once the real spam volume is known? It is rspamd's cheapest strong measure, but the delay confuses new users.
2. **DKIM consolidation.** Move outbound DKIM signing (and add ARC) from OpenDKIM into rspamd later? One less daemon in the Postfix container and automated key rotation, but a DNS selector migration. Not part of v1.
3. **Admin surface.** Is SSH-tunnel access to the rspamd web UI enough, or does the Admin app show scoring stats one day?

## The owner's rulings

From 1 December 2026, on Tobias's review in [issue #18](https://github.com/eigen-is/eigen/issues/18):

- [x] A new Eigen image for rspamd, `FROM rspamd/rspamd:4.3.1` pinned by digest. Not postscreen: it cannot learn and rejects at the door.
- [x] Valkey, not Redis, as an Eigen image like unbound (`alpine:3.22` and `apk add valkey`, or `FROM valkey/valkey:9.2.1-alpine`). Its data in a named volume, outside backups.
- [x] No `imip_pending` table and no MailDB v8. Not spam runs the invitation again, after a test proves that a second run changes nothing. If it changes something, the table is the fallback.
- [x] The `train` field on `PUT /mail/:ownerId/message/move`.
- [x] One shared classifier for v1.
- [x] Autolearn on for both classes with strict thresholds, beside the explicit training.
- [x] rspamd's `authentication-results` routine off in v1.
- [x] An rspamd rule turns off the IP-based checks for the subnet's gateway.
- [x] It ships in a 0.5.x, after 0.5.0 is tagged.

## Reference

- Mail architecture: [IMAP.md](../IMAP.md), [MAIL.md](../MAIL.md)
- Stalwart proposal, the expensive path this replaces for spam: [PROPOSAL_STALWART_MAIL.md](PROPOSAL_STALWART_MAIL.md)
- rspamd: [rspamd.com](https://rspamd.com/), [proxy and milter worker](https://rspamd.com/doc/workers/rspamd_proxy.html), [controller learn API](https://rspamd.com/doc/architecture/protocol.html), [statistics](https://rspamd.com/doc/configuration/statistic.html), [settings module](https://docs.rspamd.com/configuration/settings), [milter_headers](https://docs.rspamd.com/modules/milter_headers)
- Postfix: [MILTER_README](https://www.postfix.org/MILTER_README.html) (per-milter timeouts, `default_action`), [cleanup(8)](https://www.postfix.org/cleanup.8.html) (header_checks before milters)
- Licences: [Redis](https://redis.io/legal/licenses/), [Valkey](https://github.com/valkey-io/valkey)
- Prior art for the move-triggered learn loop: Mailcow's Dovecot IMAPSieve to `rspamc` pipeline

The upstream facts come from the rspamd and Postfix docs of 13 August 2026. Tobias tested them again on rspamd 4.3.1 on 26 November 2026: the 208 reply, the high-confidence refusal, `min_learns` 200 and Valkey 9.2.1. The 208 is in `src/libstat/stat_process.c` (read on 1 December 2026).
