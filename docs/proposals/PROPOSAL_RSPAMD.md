# Proposal: rspamd phase 3, rejection at the door and training from mail clients

Eigen's mail server runs rspamd, a spam filter, as a Postfix milter on port 25. Delivery files the mail it marks in Junk, and Report spam and Not spam in the web app teach it. How that works is in [MAIL.md § rspamd scores only what other servers send on port 25](../MAIL.md#rspamd-scores-only-what-other-servers-send-on-port-25) and the sections after it. This proposal covers what is still open: rejecting the worst spam at SMTP time, learning from moves made in a mail client over IMAP, and a few smaller choices. All of it is gated on scores measured in production, and all of it is optional.

**Status:** not built, not estimated. It ships, if at all, after the filter has run on real servers. [ROADMAP.md](../ROADMAP.md) row "rspamd sidecar + spam learn-loop".

## What phase 3 adds

| Part | Scope | Result |
|---|---|---|
| **SMTP-time rejection** | Set rspamd's `reject` action (`docker/rspamd/local.d/actions.conf`) at a score chosen from measured production scores: a config change, rolled back by turning it off. | The worst spam is refused at the door and never stored. |
| **Training from mail clients** | A Dovecot IMAPSieve hook that runs `rspamc learn_spam` or `learn_ham` when a client moves a message into or out of Junk. | Report spam in Thunderbird or Apple Mail teaches the filter too. |
| **ARC signing and DKIM in one place** | Move outbound DKIM signing from OpenDKIM into rspamd and add ARC signing. | One daemon fewer in the Postfix container and key rotation rspamd automates, at the cost of a DNS selector migration. |
| **Greylisting revisited** | Decide on greylisting once the real spam volume is known. | rspamd's cheapest strong measure, if its delay is worth it. |

## What each part must respect

- **A rejected message is lost.** Rejection is off today because a rejected false positive is never stored, so it can neither be rescued from Junk nor teach the filter ([MAIL.md](../MAIL.md#rspamd-scores-only-what-other-servers-send-on-port-25)). A good mail lost is worse than spam let through, so the reject score sits well above anything measured on wanted mail, and the GTUBE rejection stays off.
- **The IMAPSieve hook holds the same rule the API holds:** into Junk learns spam, Junk to the INBOX learns ham, and any other move, such as Junk to Trash, teaches nothing ([MAIL.md § A move across the Junk boundary teaches rspamd](../MAIL.md#a-move-across-the-junk-boundary-teaches-rspamd)).
- **A dragged message never reaches the API.** A client's move goes through Dovecot straight to the Maildir, so the hook runs in the Dovecot container and reaches rspamd's controller with `RSPAMD_PASSWORD`. The controller stays on the Docker network only ([MAIL.md § Only rspamd's controller is on the network, behind a password](../MAIL.md#only-rspamds-controller-is-on-the-network-behind-a-password)), so the hook needs a way to reach it and the password.
- **iMIP reads only the topmost `Authentication-Results` with our authserv-id.** ARC signing in rspamd must not add an `Authentication-Results` on top of OpenDKIM's, or it hides ours ([CALENDAR.md § Inbound iMIP acts only on a sender our own MTA verified](../CALENDAR.md#inbound-imip-acts-only-on-a-sender-our-own-mta-verified)).
- **Greylisting delays a first message by minutes**, which reads as lost mail on a small server.

## Verification gate

`docker/test-mail-hardening.sh` gains a probe for each part that lands:

- With rejection on, a message above the reject score is refused with a 5xx, one below it lands in Junk, and port 25 keeps accepting with rspamd stopped or hung.
- A move into Junk in an IMAP client raises the spam learn count, a move from Junk to the INBOX raises the ham count, and a move from Junk to Trash teaches nothing.
- With ARC signing on, a DKIM-signed invitation from another domain still reaches the calendar.

## Open questions

1. **Admin surface.** Is SSH-tunnel access to the rspamd web UI enough, or does the Admin app show scoring stats one day?
2. **Per-user statistics.** One classifier serves the whole server, so one user's Report spam affects everyone's scores. rspamd supports statistics per user, if a server's users disagree on what spam is.

## Reference

- rspamd: [rspamd.com](https://rspamd.com/), [controller learn API](https://rspamd.com/doc/architecture/protocol.html), [statistics](https://rspamd.com/doc/configuration/statistic.html)
- Prior art for the IMAP learn loop: Mailcow's Dovecot IMAPSieve to `rspamc` pipeline
