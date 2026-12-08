# Proposal: Team mail addresses

This proposal gives a team its own mail address, such as `marketing@example.com`. Mail to it reaches every member, the way a mail group does, and the team calendar uses it as the organizer when it invites someone from outside Eigen. Today a team has no address. So nobody can write to a team, and an outside guest's answer to a team event never reaches the event.

**Status:** not built. Teams are described in [ORGANISATIONS-AND-TEAMS.md](../ORGANISATIONS-AND-TEAMS.md), mail in [MAIL.md](../MAIL.md), invitations in [CALENDAR.md](../CALENDAR.md). [ROADMAP.md](../ROADMAP.md) tracks the work in the mail pack.

> **TLDR:** An org admin gives a team an address on the server's mail domain. Addresses live in one small table in `users3.db`, which maps an address to the team that owns it, so personal aliases can join it later. Postfix expands a team address itself: it asks the API who is behind it, live, and delivers to each member as if the sender had written to them, plus one delivery to the team Home for calendar replies. A team address takes mail from members only, unless the admin opens it to everyone. Phase 1 is receive-only, and the team calendar names the address as `ORGANIZER` on new events with outside guests, so a guest's REPLY comes back to the team event. Phase 2 lets members of a team with the grant send as it, through the same Postfix lookup. Neither phase needs a new DKIM key. Phase 1 is M, phase 2 is S–M.

## The problem

- **Nobody can write to a team.** An org that wants `sales@` makes a user account and shares its password, or does without. Mail has one mailbox per user and none per team, and a mail client may only send as its own login.
- **An outside guest's answer is lost.** A member invites a customer to an event on the team calendar. The invitation names that member as organizer, so the customer's reply goes to the member. The member's own calendar does not hold the event, so the reply matches nothing and is dropped. The team event keeps showing the customer as not answered.
- **One member is the organizer for good.** The first member whose save gives an event guests is written into it as its organizer. Updates and the CANCEL go out under that member's name, even after they leave the team.

## What exists today

| Piece | Where | State |
|---|---|---|
| Mailboxes | `docs/MAIL.md`, the opening | One per user. No team and no guest has one |
| Team Home | `TeamHome` in `apps/api/src/lib/home/team-home.ts` | Builds drive and calendar only, no `Mail` |
| Team Home's user | `getSyntheticTeamUser` in `team-home.ts` | Synthetic, with the team name and an empty email |
| Team row | the `team` table in `apps/api/auth-schema.ts` | Id, name, org, member count. No address. The schema is created by setup's DDL (`apps/api/src/lib/setup/setup.ts`), and additive columns at boot by `ensureAuthSchemaColumns` |
| Accepted recipients | `virtual_mailbox_domains` and `virtual_transport` in `docker/postfix/main.cf.template` | Every local part on the mail domain, with no recipient map. `eigen_destination_recipient_limit = 1` pipes each recipient alone to `eigen-deliver` (the `eigen` service in `docker/postfix/master.cf.template`), whose `D` flag prepends `Delivered-To:` |
| Unknown recipient | `docker/postfix/eigen-deliver` | Accepted first, then the API's 404 becomes `EX_NOUSER`, a bounce to the sender, who may be forged |
| Delivery call | `eigen-deliver` | One `curl` per recipient with `--max-time 30`. Anything but 2xx, 400, 404 or 413 defers, and Postfix retries |
| Delivery fan-out | `mailboxDeliver`, `apps/api/src/lib/mail/mail.ts` | A user gets the bytes. A role address (`postmaster`, `abuse`, `noreply`) goes to every org admin, one after another in one call. A throw partway makes Postfix redeliver to all of them |
| Junk | `Mail.mailboxDeliver`, `apps/api/src/lib/mail/mail-domain.ts` | A message rspamd marked lands in Junk and runs no iMIP. Not spam (`afterMove`) runs it later, on the Home of the member who moved it ([MAIL.md § Not spam lets through the invitation delivery held back](../MAIL.md#not-spam-lets-through-the-invitation-delivery-held-back)) |
| Reserved addresses | `ROLE_MAILBOX_LOCAL_PARTS` and `RESERVED_USERNAMES`, `packages/lib/src/validation/username.ts`; `isRoleAddress`, `apps/api/src/lib/config/server-config.ts` | `user.create.before` in `auth.ts` refuses role addresses only. `RESERVED_USERNAMES` (`admin`, `support`, `security` and more) is checked by `validateUsername`, which only setup and the waitlist call |
| Submission | `docker/postfix/sender_login.regexp`, enforced by `reject_authenticated_sender_login_mismatch` on the `submission` and `smtps` services | An identity map: the login must equal `MAIL FROM` |
| API outbound | `sendsAsThemselves` and `buildMailOptions`, `apps/api/src/lib/mailer/mailer.ts` | Any address on the mail domain goes out as itself when hosted mail is on. Otherwise mail goes out "via" the system sender |
| DKIM | the OpenDKIM config in `docker/postfix/entrypoint.sh` | One key signs for the whole mail domain |
| Stored organizer | `keepOrganizers` in `apps/api/src/lib/ical/ical-component.ts` | Writes `ORGANIZER` once, when an event first gets guests: the line the file holds, else the saver's. Removed when the last guest goes |
| Outbound organizer | `organizerOf` and `withTodaysAddress` in `apps/api/src/lib/calendar/invite-propagation.ts` | The stored line, else the Home's user, else the acting member. On a team Home that is the acting member. The address follows the organizer's stamp, so a member's renamed address is used |
| Outbound CANCEL | `propagateCancellation`, `invite-propagation.ts` | Skipped and logged only for an organizer with no address |
| Inbound REPLY | `processInboundImip`, `apps/api/src/lib/calendar/imip.ts` | Looks the UID up in the receiving Home's own calendar, so a REPLY that lands in a member's Home misses a team event. Safe to run twice: a REPLY sets a PARTSTAT |
| Inbound verdict | `verifyImipSender`, `apps/api/src/lib/mail/imip-auth.ts` | An aligned `dkim=pass` under our own authserv-id |
| "Is this someone else's invitation" | `isInvitationFromOthers`, `packages/lib/src/core/calendar/calendar-utils.ts` | With an owner address, compares `ORGANIZER` to it. Without one, as on a team Home, reads Eigen's organizer stamp |
| Team settings in Admin | `apps/admin/src/components/admin/team-settings-section.tsx` | Calendar toggle and member access, avatar |

## Phase 1: a receive-only group address

### An address is a row in one address table

Addresses live in a new table in `users3.db`, `mail_address`, keyed by the address. Postfix looks an address up on every message, so the answer must come from one server-wide index, and a team's `settings.json` lives in its own Home. A table rather than a `team.email` column, because personal aliases ([ROADMAP.md](../ROADMAP.md), the mail pack) need the same table: an alias is a row that points at a user. With one table they need no second migration and no second place that says who owns an address. The table is created in setup's DDL and at boot for existing servers.

A row names its owner in one of two columns, `team_id` or `user_id`, with a `CHECK` that exactly one is set. Phase 1 fills only `team_id`. Two columns rather than one owner id such as `team_<id>`, so the schema itself says which kind owns a row and can't hold both or neither. They are declared as foreign keys, as `team_member`'s are, but `users3.db` runs with SQLite's foreign keys off, so no cascade fires: a team's delete removes its rows in `teardownTeamData` (`apps/api/src/lib/team/delete-team.ts`), and a user's in the user delete hook. The owner function treats a row whose owner is gone as free, so a missed cleanup never routes mail to nobody. A user's own address stays on `user.email`, and role addresses stay in config, so the table holds only the addresses beyond those.

A local part on the mail domain belongs to one user, one team or one role, never two, and a reserved name belongs to nobody. One function answers "who owns this address": a user, a team, a role, reserved, or free. Every check goes through it, in both directions: setting a team address, creating or renaming a user, the username validator, and the Postfix lookup. `mailboxDeliver` finds a user before anything else, so a user created later with a team's address would take the team's mail. `stampForAddress` gives a former member's stamp for an address they once held, so the team check runs before it.

Reserved names split in two. `support`, `help`, `info`, `contact` and `security` are refused for users but an org admin may give them to a team, since they are the addresses teams want most. The role parts and the names certificate authorities mail to prove a domain (`admin`, `administrator`, `webmaster`, `hostmaster`, `postmaster`) stay blocked for everyone, with the infrastructure names. Both sets are named in `username.ts`.

An org admin sets the address through a new route behind `requireTeamAdmin`, such as `PUT /team/:ownerId/address`. better-auth's own team routes never touch the table, so only that route writes it.

### Postfix expands a team address

Postfix can expand a group itself with `virtual_alias_maps`, or the API can do it in the delivery route.

| | Fan-out in the delivery route | Postfix `virtual_alias_maps` over a `socketmap:` the API answers |
|---|---|---|
| Where membership comes from | The `team_member` rows, read per message | The same rows, read per message through the lookup |
| A member leaves | Takes effect on the next message | Takes effect on the next message |
| Retry | One call for all members, inside the 30 s limit of `eigen-deliver`. A failure or a large team redelivers to every member already done | Each member is its own recipient, queued and retried alone |
| A member addressed twice (on Cc, or in two teams) | Two copies | Postfix drops a repeated recipient within one message |
| Inbound iMIP | Runs once, on the team Home, after the loop | The expansion lists the team address too, and that delivery runs it on the team Home |
| `Delivered-To:` | The team address | The member's address; `${original_recipient}` tells the API it came through the team |
| Unknown recipient | Accepted, then bounced | Refused while the sender is still connected, so no bounce goes to a forged sender |
| Phase 2 | Needs the lookup anyway, for send-as | The lookup exists |

The recommendation is Postfix. It removes the retry duplicates and the timeout at their cause, a large team costs nothing extra, and the lookup it adds is the one phase 2 needs. A socketmap request names its map, so one listener answers the expansion, the members-only check and, in phase 2, the sender logins and the team Bcc. The listener runs on the internal network only, guarded like `/internal/auth/verify`. Postfix's `tcp:` table is simpler to speak, but its man page says not to use it "for security critical purposes", and who gets a team's mail is one.

The cost is a Postfix change in phase 1: the `virtual_alias_maps` and recipient-check settings, `${original_recipient}` as a second argument to `eigen-deliver`, and cases in `docker/test-mail-hardening.sh`. Before building, a prototype must prove four things on our Postfix: an address that lists itself in its own expansion is delivered once and not expanded again; a recipient repeated by the expansion is delivered once; `${original_recipient}` reaches the pipe as the team address; and the members-only split works per service ([A team address takes mail from members only, unless the admin opens it](#a-team-address-takes-mail-from-members-only-unless-the-admin-opens-it)).

Guest-role users are skipped, since a guest has no mailbox. Each member gets the usual new-mail notification, because the copy is an ordinary delivered message.

### A team address takes mail from members only, unless the admin opens it

An address on a big team turns every message into one per member, so an open address is an all-staff spam pipe. Google Groups and Microsoft 365 groups take mail from members by default, and so does Eigen. The admin opens an address to everyone on purpose, for an address like `support@`. The default team, which every new user joins, can never be opened.

Members send through submission or the web app, outsiders through port 25. So the split is per Postfix service: the port 25 service has its own cleanup, whose expansion asks the listener under a second map name. For a closed address that map answers the team address alone, so outside mail reaches only the team Home. There a verified iMIP REPLY to a team event is applied, because a guest of a team event must be able to answer, and any other message is refused. A refusal after Postfix accepted the mail is a bounce from us, so the prototype also tries refusing it at the end of the SMTP session, where the sender's own server bounces it.

### Inbound iMIP runs on the team Home only

A member's copy arrives with the team as `${original_recipient}`, and the API files it with the invitation scan off. The team Home's own delivery stores no message and runs `processInboundImip`, with the verdict from `verifyImipSender`. Scanning in every member's Home would file one copy per member, and each would answer the organizer on its own.

On the team Home, phase 1 acts on REPLY and ignores REQUEST and CANCEL. A REPLY must reach the Home whose calendar holds the event, and that is the team's. A REQUEST to the team would land on the team calendar as an invitation nobody can answer: `rsvp` accepts an answer only from an attendee whose address is the acting user's. So a REQUEST to the team address is plain mail in each member's inbox, as in Google and Microsoft 365, where an outside organizer invites the members one by one. The sender check in `processInboundImip` exempts REPLY, so it needs no team address.

`processInboundImip` takes a `Home` and uses only its calendar and its address, so a `TeamHome` fits. A team calendar that is off throws 404 from the `calendar` getter of `TeamHome`, and the delivery logs it. The team Home's delivery keeps the spam check `Mail.mailboxDeliver` applies, so marked mail runs no iMIP. Postfix redelivering a message runs the REPLY again, which sets the same PARTSTAT.

Accepted: a REPLY rspamd held in Junk is lost. Not spam runs the invitation on the Home of the member who moved it, which does not hold the team event. Routing the rescue to the team Home would trust a `Delivered-To` header a member can rewrite over IMAP, a new path for a rare case. Reopen if guests' replies go missing in practice; the simpler fix then is to apply a verified REPLY on the team Home at delivery whatever the spam verdict, since it only sets an existing guest's PARTSTAT.

Accepted: a REQUEST to the team that rspamd held, rescued by a member, files on that member's own calendar. They cannot answer it, since the team is the attendee. Reopen if members report such events.

### The team calendar organizes as the team

On a team Home with an address, `organizerOf` names the team address for an event that has no organizer yet, so `keepOrganizers` writes it when the event first gets guests. Every message after it, invite, update, removal and cancel, names and sends from the team. The relay copy for an Eigen attendee names it too, so the attendee sees the team, not whichever member saved. The stored line carries the team's reference as its stamp, so `withTodaysAddress` resolves the team's address today, and a changed address is used on the next message.

The synthetic user's email stays empty, and `TeamHome` carries the address as its own field. `home.user.email` means "the owner's own address" to `isInvitationFromOthers`, the REPLY lookup and the web app's hook. A team calendar answers that question with Eigen's organizer stamp, because an event a member writes from a CalDAV client carries the member's address ([CALENDAR.md § An attendee may re-alarm a copy and nothing more](../CALENDAR.md#an-attendee-may-re-alarm-a-copy-and-nothing-more)). Filling `user.email` would switch the team calendar to the address rule, and every such event would lock.

Accepted: an event that had guests before the team got an address keeps its member as organizer, since the line is written once. Its outside guests' replies stay lost. Rewriting the line would show each guest a second organizer for the same event. Reopen if teams ask for their old events to move over.

A team address typed as a guest or a share target is refused with its own message, since a team can't be shared with by address yet.

Sending needs nothing new. `sendsAsThemselves` lets any address on the mail domain go out as itself when hosted mail is on, and OpenDKIM signs for the whole domain, so the From is DKIM-aligned at the guest.

A team address needs hosted mail. Without it, nothing delivers to the address, and outbound mail goes out "via" the system sender, which is the ROADMAP row "Eigen-to-Eigen invitations sent "via" lose their iMIP effect". So the admin field shows only when hosted mail is on, and the calendar falls back to today's behavior without it.

## Phase 2: members send as the team

### Sending as the team is a grant

Google and Microsoft 365 let a member send as a group only when an admin grants it, since `hr@` or `board@` speaks for more than one person. So each team address has a "members may send as it" setting, off by default, set by an org admin next to the address.

### Postfix asks the same listener who may send as an address

`smtpd_sender_login_maps` answers, for an envelope sender, which logins own it, and it may answer with a list. Today it is an identity regexp. Phase 2 puts the socketmap in front of it, under its own map name: a team address with the grant on answers with every member's login, anything else "not found", so the identity regexp still answers for a user's own address. Postfix takes the first map that matches, which is why the order matters. The lookup is live, so a member who leaves loses send-as on their next attempt. `docker/test-mail-hardening.sh` gains a member sending as the team, accepted, and a non-member and a team without the grant, refused.

### The composer offers the team as From

The save before a send pins From to the account ([MAIL.md § Delivery attempts every copy and retries none](../MAIL.md#delivery-attempts-every-copy-and-retries-none)). Phase 2 lets the composer pick from the user's own address and the addresses of their teams with the grant, and the server checks the pick against the same list, never trusting the draft's From. The sent copy files in the sender's own Sent. A reply to that mail comes back to the team address and so to every member.

### A send as the team is copied to the team

A member who answers a customer as `marketing@` files the answer in their own Sent only. The other members never see it, and two of them may answer the same customer. So a mail sent as a team address is also copied to that address. Postfix's `sender_bcc_maps` does this for every submission, web or mail client, with the socketmap answering a team address with itself.

### The alias question

Once a member may send as `marketing@`, their calendar app may write `ORGANIZER:mailto:marketing@…` on events in their own calendar. `isInvitationFromOthers` compares that with the member's one address, and the event locks. Phase 2 gives it the list it needs: the addresses a user may send as, their own and those of their teams with the grant. One function computes it, and it feeds the socketmap answer, the composer's picker, the server's check of the pick, `isInvitationFromOthers` and the inbound self-check. The last two run in the web app too, so the list reaches the client, for example on the session's user. Personal aliases are rows in the same table and a second source for the same function.

### A team does not answer an invitation as one attendee

An outside organizer who invites `marketing@` gets no answer from the team. The invitation is mail in each member's inbox. Google and Microsoft 365 work the same way: the organizer invites the members, and each answers as themselves. Answering as the team would need one PARTSTAT for all members, `rsvp` and the decline on delete accepting it from any editor, and REQUEST and CANCEL on the team Home. Not planned.

## Open questions

1. **What happens to an address that changes or goes?** The stored organizer follows the team's current address, so the next message uses it. An outside guest's calendar still names the old one, and a reply to it bounces. Recommendation: the old address stays a row pointing at the team, until the admin removes it, as Google and Microsoft 365 keep a renamed group's old address. A deleted team's address is free at once; reusing it sends its guests' replies to the new owner.
2. **What happens when a member leaves?** Nothing to clean up. The lookup reads the members per message, so the next message skips them, and in phase 2 their send-as ends at once. Mail they already got stays theirs, as with a mailing list. When the last member leaves, mail to the address goes to the org admins, as the role addresses do, rather than bouncing a customer's message, and Admin flags a team that has an address and no members.
3. **Do replies land in each member's inbox or in a shared one?** Each member's inbox. It is what a mail group does, and it reuses everything that exists. A shared team inbox needs a Maildir in `TeamHome`, an ACL on Mail routes that are `requireSelf` today ([MAIL.md § Mail is personal and sits behind a swappable store](../MAIL.md#mail-is-personal-and-sits-behind-a-swappable-store)) and a Dovecot shared namespace: its own proposal. The phase 2 Bcc to the team is the first step toward one. If a team needs shared read state, an archive for new members or "who answered", build the shared inbox rather than another patch on copies. With the address table, that changes where an address delivers, not the address model.
4. **Where does the setting live in the UI?** Admin, the team's settings section (`team-settings-section.tsx`), next to the team calendar toggle: the address, "anyone can write", and in phase 2 "members may send as it". Hidden when hosted mail is off. Members see the address where it acts: as the organizer on the team calendar's invitations, and in phase 2 in the From picker. The help center's team and calendar articles change in the same cycle.

## Size and risk

| Phase | Delivers | Size |
|---|---|---|
| **1** | The address table, the one address-owner function and its checks, the split reserved names, the route and the Admin field, the socketmap listener with the expansion and members-only maps, the Postfix settings and `eigen-deliver` argument, the scan split at delivery, REPLY on the team Home, the team as organizer with its stamp, the guest and share refusal, hardening-script cases, tests | M |
| **2** | The send-as grant, the sender-login and Bcc maps on the same listener, the composer's From picker and the server check, the sendable-address list in `isInvitationFromOthers` and the self-check | S–M |

The seams where this can go wrong:

- **ACL.** Only an org admin sets an address, opens it, or grants send-as (`requireTeamAdmin`). Only a member of a team with the grant sends as it, and never a guest. The lists are computed on the server from `team_member` and the address table, and every use of them, the composer's pick included, is checked there.
- **The listener.** It decides who gets a team's mail and, in phase 2, who may send as it. It answers on the internal network only. A listener that is down defers mail; Postfix retries.
- **Cross-home relay.** Postfix delivers to each member in its own call, so with Homes on several processes each delivery reaches one Home, and Postfix's retry covers a crash ([SCALABILITY.md](../SCALABILITY.md)).
- **Persisted formats.** One new table in `users3.db`. New team events with outside guests store the team address as organizer in their iCal data; no schema changes in `calendar.db` or `mail.db`.
- **Spam.** An open address multiplies each spam message by the team's size. Members-only by default limits it, and rspamd is the filter ([MAIL.md](../MAIL.md#rspamd-scores-only-what-other-servers-send-on-port-25)).

## Testing

- A message from a member to the team address lands in each current member's INBOX once, skips guests and former members, and reaches the team Home once.
- A member on Cc of a team mail gets one copy.
- A message from outside to a closed team address is refused; to an open one it lands with every member.
- A mail to an unknown name on the mail domain is refused at RCPT.
- An outside guest's REPLY to a team event updates the team event, open address or closed, and the same REPLY delivered twice leaves it unchanged.
- An outside REQUEST to the team address lands in members' inboxes and files no event anywhere. With the team calendar off, the mail still lands.
- A new team event with an outside guest names the team as organizer, and deleting it mails the guest a CANCEL whose From and `ORGANIZER` are the team address. After the address changes, the next message names the new one.
- A team address can't be set to a user's address, a role address, a reserved name or another team's, and a user can't be created or renamed to a team's address. A team may take `support`; a user may not.
- A team address typed as a guest or a share target is refused.
- Phase 2: a member of a team with the grant submits as the team on 587 and 465; a non-member, a team without the grant and a member removed from the team are refused. A send as the team reaches every member. An event a member's CalDAV client writes with the team as organizer stays editable.
