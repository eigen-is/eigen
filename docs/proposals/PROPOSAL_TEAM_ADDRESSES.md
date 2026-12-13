# Proposal: Team mail addresses

This proposal gives a team its own mail address, such as `marketing@example.com`. Mail to it reaches every member, the way a mail group does, and a team with an open address is the organizer when its calendar invites someone from outside Eigen. Today a team has no address. So nobody can write to a team, and an outside guest's answer to a team event never reaches the event.

**Status:** phase 1 is being built ([#35](https://github.com/eigen-is/eigen/issues/35)), and its first part, the address table, the owner function and the Admin switches, is built on this branch. The attendee rule it needs is built ([The attendee rule ships first](#the-attendee-rule-ships-first), [CALENDAR.md](../CALENDAR.md#a-mailed-invitation-acts-only-for-a-home-it-lists)). Teams are described in [ORGANISATIONS-AND-TEAMS.md](../ORGANISATIONS-AND-TEAMS.md), mail in [MAIL.md](../MAIL.md), invitations in [CALENDAR.md](../CALENDAR.md). [ROADMAP.md](../ROADMAP.md) tracks the work in the mail pack.

> **TLDR:** A team address is optional and off by default. An org admin turns it on in the team's settings in Admin and picks a free address on the server's mail domain. Addresses live in one small table in `users3.db`, which maps an address to the team that owns it, so personal aliases can join it later. Postfix expands a team address itself: it asks the API who is behind it, live, and delivers to each member as if the sender had written to them. Once on, anyone can write to the address. A second switch, Internal only, refuses mail from outside, and everyone with a mailbox on the server can still write to it. Only a team with an open address organizes its calendar's events, so a guest's REPLY comes back to the team event. Phase 1 is receive-only. Phase 2 lets members of a team with the grant send as it, through the same Postfix lookup. Neither phase needs a new DKIM key. Phase 1 is M, phase 2 is S–M.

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

### A team address is off until an admin turns it on

Most teams need no address, and every address is one more way in for mail. So a team has none by default. In the team's settings in Admin a "Mail address" switch works like the Calendar switch: off for every team, and turning it on shows the address field and the Internal only switch. Save needs a free address. The switch shows only when hosted mail is on, since without it nothing delivers to the address.

The default team, which every new user joins, is a team like any other. An admin who wants `all@` turns it on, and most likely turns on Internal only.

### An address is a row in one address table

Addresses live in a new table in `users3.db`, `mail_address`, keyed by the address. Postfix looks an address up on every message, so the answer must come from one server-wide index, and a team's `settings.json` lives in its own Home. A table rather than a `team.email` column, because personal aliases ([ROADMAP.md](../ROADMAP.md), the mail pack) need the same table: an alias is a row that points at a user. With one table they need no second migration and no second place that says who owns an address. The table is created in setup's DDL and at boot for existing servers.

A row names its owner in one of two columns, `team_id` or `user_id`, with a `CHECK` that exactly one is set. Phase 1 fills only `team_id`. Two columns rather than one owner id such as `team_<id>`, so the schema itself says which kind owns a row and can't hold both or neither. A third column, `internal_only`, is off by default ([Internal only refuses mail from outside](#internal-only-refuses-mail-from-outside)). The owner columns are declared as foreign keys, as `team_member`'s are, but `users3.db` runs with SQLite's foreign keys off, so no cascade fires: a team's delete removes its rows in `teardownTeamData` (`apps/api/src/lib/team/delete-team.ts`), and a user's in the user delete hook. The owner function treats a row whose owner is gone as free, so a missed cleanup never routes mail to nobody. A user's own address stays on `user.email`, and role addresses stay in config, so the table holds only the addresses beyond those.

An org admin sets the address and the flag through one new route behind `requireTeamAdmin`, `PUT /team/:ownerId/address`. better-auth's own team routes never touch the table, so only that route writes it. An empty address deletes the row, which turns the address off and frees it, so there is no `DELETE` route. Admin reads both from `GET /team/:ownerId/settings`, whose answer adds them to the settings members may read. They stay out of the stored `TeamSettings`, so nothing writes them to the file.

A team has one address. Changing it frees the old one at once. Accepted: an outside guest's reply to the old address bounces. Keeping old addresses as rows of the team, as Google and Microsoft 365 do, is one added column. Reopen if teams rename their addresses.

### One function says who owns an address

A local part on the mail domain belongs to one user, one team or one role, never two, and a reserved name belongs to nobody. One function answers "who owns this address": a team, a user, a role, or free, checked in that order. Every check goes through it, in both directions: setting a team address, creating or renaming a user, the username validator, and the Postfix lookup, and delivery uses the same order. A team row comes first because an account can still end up beside one: a sign-up racing the admin's save, a build from before the table during a rollback, or a per-home restore, which checks in `authRowsToRestore` and inserts later in `restoreAuthRows`. `mailboxDeliver` finds a user before anything else today, so without that order such an account would quietly take the team's mail. An account made before any row, such as an existing `admin@`, still blocks a team, since no row exists then. `stampForAddress` gives a former member's stamp for an address they once held, so the team check runs before it too.

Accepted: an account that clashes with a team address can still send as it, because `sender_login.regexp` matches the login. The clash needs a race, a rollback or a restore. Reopen if the sender-login map moves to the listener in phase 2.

Accepted: an org that runs `sales@` as a shared account can't turn it into a team address. An account's address can't change, and deleting the account deletes its mailbox. The help article says to move the mail out over IMAP first, and PR 1 adds a [ROADMAP.md](../ROADMAP.md) row for turning such an account into a team address.

### Reserved names are refused on the server

`user.create.before` in `auth.ts` refuses every name in `RESERVED_USERNAMES` (`packages/lib/src/validation/username.ts`) for a new account on the mail domain, through a check that file exports. Today it refuses only the role addresses, so a direct API call can create `admin@` and `reserved-addresses.test.ts` pins that as allowed; the test is reversed. The check is not `validateUsername`, whose format rules would refuse some SSO addresses. Admin's Add user and the waitlist already refuse these names, so one list holds everywhere.

The list splits in two. `support`, `help`, `info`, `contact` and `security` are refused for users but an org admin may give them to a team, since they are the addresses teams want most. The role parts and the names certificate authorities mail to prove a domain (`admin`, `administrator`, `webmaster`, `hostmaster`, `postmaster`) stay blocked for everyone, with the infrastructure names. Both sets are named in `username.ts`.

Accepted: a first SSO sign-in as a reserved name on the mail domain, such as `info@` or `test@`, is refused. A login system rarely holds such an account. Reopen if a server's users meet it.

### Postfix expands a team address

Postfix can expand a group itself with `virtual_alias_maps`, or the API can do it in the delivery route.

| | Fan-out in the delivery route | Postfix `virtual_alias_maps` over a `socketmap:` the API answers |
|---|---|---|
| Where membership comes from | The `team_member` rows, read per message | The same rows, read per message through the lookup |
| A member leaves | Takes effect on the next message | Takes effect on the next message |
| Retry | One call for all members, inside the 30 s limit of `eigen-deliver`. A failure or a large team redelivers to every member already done | Each member is its own recipient, queued and retried alone |
| A member addressed twice (on Cc, or in two teams) | Two copies | One copy, with `enable_original_recipient = no` |
| Unknown recipient | Accepted, then bounced | Refused while the sender is still connected, so no bounce goes to a forged sender |
| Phase 2 | Needs the lookup anyway, for send-as | The lookup exists |

Postfix does it. It removes the retry duplicates and the timeout at their cause, a large team costs nothing extra, and the lookup it adds is the one phase 2 needs. A socketmap request names its map, so one listener answers the expansion, the recipient checks and, in phase 2, the sender logins and the team Bcc. The listener is one internal port the API opens with `Bun.listen`, its first raw TCP listener, guarded by the peer address as `/internal/auth/verify` is (`isIpTrusted`) and not published in compose. Postfix's `tcp:` table is simpler to speak, but its man page says not to use it "for security critical purposes", and who gets a team's mail is one.

A prototype on our Postfix 3.7 showed the parts hold. An address that lists itself in its own expansion is delivered to once and not expanded again. With Postfix's default `enable_original_recipient = yes`, cleanup drops a repeated recipient only when its original recipient matches too, so a member on Cc of a team mail, or in two teams, gets two copies; `no` gives one. `virtual_mailbox_maps` over the same socketmap refuses an unknown address at RCPT with `550 5.1.1`. Which address a member's copy came through doesn't matter ([The attendee rule ships first](#the-attendee-rule-ships-first)), so `eigen-deliver` keeps its one argument.

The expansion lists only members with a mailbox here (`isHostedAddress`), as the role fan-out does, so guests are skipped. A team with none counts as empty, and its mail goes to the org admins, as the role addresses do, rather than bouncing a customer's message. Admin flags a team that has an address and no members. An open address also lists itself, so its own delivery reaches the team Home for calendar replies ([The team Home acts on REPLY only](#the-team-home-acts-on-reply-only)). Each member gets the usual new-mail notification, because the copy is an ordinary delivered message, and mail they already got stays theirs after they leave, as with a mailing list.

Accepted: while the API is down, Postfix answers 4xx at RCPT and the sender's server retries on its own schedule. Today Postfix accepts the mail and queues it itself. Every recipient lookup goes through the listener. Reopen if API restarts delay mail noticeably.

`docker/test-mail-hardening.sh` runs against the real listener: an outsider reaching an open address and every member getting it; an outsider refused by an internal-only address with `5.7.1` and by an unknown one with `5.1.1`; a colleague outside the team reaching an internal-only address through submission and the web app; one copy for a member on Cc and for a member of two teams.

### An address is open, unless the admin makes it internal only

Once on, anyone can write to a team address, like any other address. The spam filter, when it runs, files spam in each member's Junk and refuses nothing ([MAIL.md](../MAIL.md#rspamd-scores-only-what-other-servers-send-on-port-25)). An open address is what `support@` needs, and it is the only kind that lets an outside guest answer a team event.

Accepted: on an open address, every guest's reply to a team event lands in every member's inbox too, as well as on the team event. Reopen if teams find it noisy.

### Internal only refuses mail from outside

The Internal only switch closes the address to mail from outside. On port 25 a recipient check asks the listener, and an internal-only address answers `550 5.7.1` with a plain sentence, such as "This address only takes mail from inside the organization". The sender's own server bounces it, so we send no bounce, and a customer who replies to all on a mail that had `sales@` on Cc knows why.

The check sits after `reject_unauth_destination` in `smtpd_recipient_restrictions`, so it only sees our own domain. `permit_mynetworks` comes before it, so the web app's mail, which the API sends to `postfix:25` without logging in, passes. Submission on 587 and 465 has its own restriction list, so a logged-in sender passes too. So everyone with a mailbox on this server can write to an internal-only address, in the team or not. A members-only check would need the sender as well as the recipient, which a socketmap lookup doesn't carry: a Postfix policy service, a second cleanup and a second smtpd for the API, for little gain. The hint under the switch says who can write.

Accepted: an outsider can tell an internal-only address exists. Names like `sales@` are easy to guess, and the address takes no outside mail. Reopen if servers want hidden addresses.

### The attendee rule ships first

`processInboundImip` (`apps/api/src/lib/calendar/imip.ts`) used to file a REQUEST for any recipient, and a CANCEL only checked the organizer. Team mail would have broken both. A REQUEST to `sales@` would have filed on every member's calendar as an event nobody can answer, since `rsvp` takes an answer only from an attendee who is the acting user. And when an organizer invites `alice@` and `sales@`, then removes `sales@`, the CANCEL lists only `sales@`; Postfix expands it to Alice, and her own invitation would have been deleted while she is still invited.

So a REQUEST acts only when it lists the Home as an attendee, and a CANCEL is skipped when it lists attendees and none of them is the Home. RFC 5546 asks a CANCEL for the whole event to list the attendees, but its table allows none, so a CANCEL that lists nobody still acts. Both use `isAttendee`, the check `rsvp` makes. With that rule, a member's copy of team mail is checked like any other mail.

It changes every user's calendar, so it ships as its own small PR before phase 1, with [CALENDAR.md](../CALENDAR.md) and the changelog. The Mail card (`calendar-invite-widget.tsx`) stops offering "View in Calendar" and "Not spam adds it to your calendar" for an invitation that won't file. An invitation that doesn't name you, such as a forwarded one or one sent to an outside mailing list you're on, stays a mail. You could never answer it anyway.

Accepted: copies filed before the rule from an invitation that doesn't name you stop updating and are never cancelled. Updating existing copies would put the check in two places for a rare case. Reopen if users report stale events.

Accepted: a CANCEL for the whole event that lists some guests but not you leaves your copy. RFC 5546 allows a CANCEL to list some, and senders list all. Reopen if a calendar sender is found that lists some.

### The team Home acts on REPLY only

An open address delivers once to the team Home. That delivery stores no message and runs `processInboundImip`, with the verdict from `verifyImipSender`. `isAttendee` never matches an empty address, and the team's synthetic user has none, so a REQUEST never files there and a CANCEL finds nothing to remove. What acts is a REPLY, which must reach the Home whose calendar holds the event, and that is the team's. The sender check in `processInboundImip` exempts REPLY, so it needs no team address.

`processInboundImip` takes a `Home` and uses only its calendar and its address, so a `TeamHome` fits. A team calendar that is off throws 404 from the `calendar` getter of `TeamHome`, and the delivery logs it. The team Home's delivery keeps the spam check `Mail.mailboxDeliver` applies, so marked mail runs no iMIP. Postfix redelivering a message runs the REPLY again, which sets the same PARTSTAT.

Accepted: a REPLY rspamd held in Junk is lost. Not spam runs the invitation on the Home of the member who moved it, which does not hold the team event. Routing the rescue to the team Home would trust a `Delivered-To` header a member can rewrite over IMAP, a new path for a rare case. Reopen if guests' replies go missing in practice; the simpler fix then is to apply a verified REPLY on the team Home at delivery whatever the spam verdict, since it only sets an existing guest's PARTSTAT.

### A team with an open address organizes its events

On a team Home with an open address, `organizerOf` names the team address for an event that has no organizer yet, so `keepOrganizers` writes it when the event first gets guests. Every message after it, invite, update, removal and cancel, names and sends from the team. The relay copy for an Eigen attendee names it too, so the attendee sees the team, not whichever member saved. The stored line carries the team's reference as its stamp, so `withTodaysAddress` resolves the team's address today, and a changed address is used on the next message.

A team with an internal-only address, or none, keeps today's behaviour: the member who first adds guests organizes. A guest's reply to an internal-only address would be refused, so naming it would lose every answer. Accepted: for those teams an outside guest's reply is still lost, as today. Reopen if teams want replies without opening their address.

The synthetic user's email stays empty, and `TeamHome` carries the address as its own field. `home.user.email` means "the owner's own address" to `isInvitationFromOthers`, the REPLY lookup and the web app's hook. A team calendar answers that question with Eigen's organizer stamp, because an event a member writes from a CalDAV client carries the member's address ([CALENDAR.md § An attendee may re-alarm a copy and nothing more](../CALENDAR.md#an-attendee-may-re-alarm-a-copy-and-nothing-more)). Filling `user.email` would switch the team calendar to the address rule, and every such event would lock.

Events the team already organizes keep the team as organizer when the address goes off or becomes internal only. After it goes off, `propagateInvitation` sends nothing more to outside guests and logs it, as `propagateCancellation` does today for an organizer with no address; this guard is new, since `withTodaysAddress` keeps the stored address when the stamp resolves to nobody. After it becomes internal only, guests' replies to it are refused. Admin warns about both before it saves. Accepted: such events stop mailing outside guests, or stop taking their replies. Reopen if admins turn addresses off with live events.

Accepted: an event that had guests before the team got an open address keeps its member as organizer, since the line is written once. Its outside guests' replies stay lost. Rewriting the line would show each guest a second organizer for the same event. Reopen if teams ask for their old events to move over.

A team address typed as a guest or a share target is refused with its own message, since a team can't be shared with by address yet.

Sending needs nothing new. `sendsAsThemselves` lets any address on the mail domain go out as itself when hosted mail is on, and OpenDKIM signs for the whole domain, so the From is DKIM-aligned at the guest.

### Replies land in each member's inbox, not a shared one

Each member gets a copy in their own inbox. It is what a mail group does, and it reuses everything that exists. A shared team inbox needs a Maildir in `TeamHome`, an ACL on Mail routes that are `requireSelf` today ([MAIL.md § Mail is personal and sits behind a swappable store](../MAIL.md#mail-is-personal-and-sits-behind-a-swappable-store)) and a Dovecot shared namespace: its own proposal. The phase 2 Bcc to the team is the first step toward one. If a team needs shared read state, an archive for new members or "who answered", build the shared inbox rather than another patch on copies. With the address table, that changes where an address delivers, not the address model.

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

## Personal aliases join the same table

**Replaced by [PROPOSAL_MAIL_ALIASES.md](PROPOSAL_MAIL_ALIASES.md)**, which gives teams and people extra addresses in this table. What is below about SSO and changing an address is not part of it.

An admin gives a user more addresses. Postfix delivers them to that user, who may also send as them.

- **An alias is a `mail_address` row** with `user_id` set where a team's row sets `team_id`, plus a column that says who proved it: `admin`, or `sso:<providerId>`. That column is a migration.
- **It is on a member domain and unique** against every `user.email` and team address, because `addressOwner` (`apps/api/src/lib/user/address-owner.ts`) answers for all of them. It reads only team rows today; aliases become one more source in it, not a second function.
- **The main address stays in better-auth's `user.email`**, never copied.
- **With SSO**, the provider's `sub` binds the login to the id. When it sends a new address for the same `sub`, the new one becomes `user.email` and the old one an alias proved by `sso:<providerId>`.
- **An admin's address change is that same step**, and so is a domain move, for every account at once, after the new domain is a member domain. [IDENTITY.md](../IDENTITY.md#an-address-cannot-change) lists what still breaks on a change.

## Size and risk

| Work | Delivers | Size |
|---|---|---|
| **The attendee rule**, first, built by us | The REQUEST and CANCEL rule in `processInboundImip`, the Mail card, CALENDAR.md, the changelog, tests | S |
| **Phase 1, PR 1** | The address table with `internal_only`, the one address-owner function and its checks, the reserved names on the server, the route and the Admin switches, the socketmap listener with the expansion and recipient checks, the Postfix settings, hardening-script cases, tests | M, with PR 2 |
| **Phase 1, PR 2** | An open address listing itself, REPLY on the team Home, the team as organizer with its stamp, the guard when an address goes off, the guest and share refusal, tests | |
| **Phase 2** | The send-as grant, the sender-login and Bcc maps on the same listener, the composer's From picker and the server check, the sendable-address list in `isInvitationFromOthers` and the self-check | S–M |

The seams where this can go wrong:

- **ACL.** Only an org admin sets an address, makes it internal only, or grants send-as (`requireTeamAdmin`). Only a member of a team with the grant sends as it, and never a guest. The lists are computed on the server from `team_member` and the address table, and every use of them, the composer's pick included, is checked there.
- **The listener.** It decides who gets a team's mail and, in phase 2, who may send as it. It answers on the internal network only. A listener that is down defers mail; the sending server retries.
- **Cross-home relay.** Postfix delivers to each member in its own call, so with Homes on several processes each delivery reaches one Home, and Postfix's retry covers a crash ([SCALABILITY.md](../SCALABILITY.md)).
- **Persisted formats.** One new table in `users3.db`. New events of a team with an open address store the team address as organizer in their iCal data; no schema changes in `calendar.db` or `mail.db`.
- **Spam.** An open address multiplies each spam message by the team's size. The address is off until an admin turns it on, Internal only closes it, and rspamd files what gets through in Junk ([MAIL.md](../MAIL.md#rspamd-scores-only-what-other-servers-send-on-port-25)).

## Testing

- A REQUEST that doesn't list the Home as an attendee files nothing; a CANCEL that lists attendees but not the Home removes nothing; a CANCEL that lists nobody still removes the copy.
- A message to an open team address lands in each current member's INBOX once, skips guests and former members, and reaches the team Home once. A team without members with a mailbox sends it to the org admins.
- A member on Cc of a team mail, and a member of two addressed teams, gets one copy.
- A message from outside to an internal-only address is refused with `5.7.1`; one from a colleague outside the team, through the web app or submission, lands with every member.
- A mail to an unknown name on the mail domain is refused at RCPT with `5.1.1`.
- An outside guest's REPLY to an event of a team with an open address updates the team event, and the same REPLY delivered twice leaves it unchanged.
- An outside REQUEST to the team address lands in members' inboxes and files no event anywhere. With the team calendar off, the mail still lands.
- A new event of a team with an open address and an outside guest names the team as organizer, and deleting it mails the guest a CANCEL whose From and `ORGANIZER` are the team address. After the address changes, the next message names the new one. With the address internal only or off, a new event names the member who first adds guests, and a team-organized event sends nothing to outside guests once the address is off.
- A team address can't be set to a user's address, a role address, a reserved name or another team's, and a user can't be created or renamed to a team's address. A team may take `support`; a user may not, through Admin, the API or a first SSO sign-in.
- An empty address in `PUT /team/:ownerId/address` frees the address.
- A team address typed as a guest or a share target is refused.
- Phase 2: a member of a team with the grant submits as the team on 587 and 465; a non-member, a team without the grant and a member removed from the team are refused. A send as the team reaches every member. An event a member's CalDAV client writes with the team as organizer stays editable.
