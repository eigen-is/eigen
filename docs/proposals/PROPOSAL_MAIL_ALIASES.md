# Proposal: Extra addresses for a team or a person

This proposal lets an org admin give a team or a person extra mail addresses. Mail to `contact@`, `privacy@` and `press@` can then land in the `support@` team mailbox, and mail to `jo@` in the mailbox of `johanna@`.

**Status:** step 1 (teams) is built, steps 2 and 3 are proposed. It builds on a team's mail as it is today ([ORGANISATIONS-AND-TEAMS.md](../ORGANISATIONS-AND-TEAMS.md#a-teams-mail-is-off-a-copy-to-every-member-or-a-mailbox)). Asked for in [#35](https://github.com/eigen-is/eigen/issues/35). Mail is described in [MAIL.md](../MAIL.md).

> **TLDR:** A team and a person each have one main address and up to 30 extra ones. **Mail to an extra address goes wherever mail to the main address goes.** Signing in and organizing events stay with the main address. Postfix rewrites an extra address, as it already rewrites a team's address to its members, so delivery doesn't change. Extra addresses are rows in the address table that exists, with one new column. Teams come first, because they need little more than that. Writing mail from an extra address comes second, so `press@` can answer as `press@`. People come third, because an outside invitation to an extra address must reach their calendar.

## What a user sees

An admin opens a team or a person in Admin, and adds or removes extra addresses in one list. An address that is in use is refused, and so are the names nobody may have, such as `admin@` and `webmaster@`, because certificate authorities mail them to prove who owns a domain. A person may have `info@` or `contact@`, which nobody can pick as a username: an admin chooses it and can take it back, and in a small organization that mail often belongs to one person. The list shows only where there is a main address on this server: not for a guest, a person whose mail lives elsewhere, or a team whose mail is off.

Mail to an extra address shows up like any other mail. A message sent to both the main and an extra address arrives once.

Only an admin adds an address, because an address speaks for the organization. A useful case is a leaver: once the account is deleted, its address can become a colleague's extra address.

An extra address is not a secret. A colleague who types `jo@` in a share dialog sees Johanna and her main address.

## The model

### An extra address is a row with a mark

The `mail_address` table in `users3.db` maps an address to a team or a user. Today it holds team rows only, one per team. One new column, `alias`, marks a row as extra. A team's unmarked row is its main address and alone holds the `mailbox` and `internal_only` choices. A marked row stores both as off, and nothing reads them there. A person's main address stays in `user.email`, so every row with a `user_id` is marked. The address is the table's primary key, so no address has two owners. A unique index allows one unmarked row per team.

An extra address may hold what an account's address on the mail domain may: letters, digits, dots, hyphens and underscores (`isSsoAddress`), minus the names reserved for everyone (`reservedLocalPart`). One new check in `username.ts` says so, for the Admin form and the server, with no minimum length, since an SSO account has none. The checks for a username and for a team's address refuse an underscore, and then the address of a leaver who signed in through SSO, such as `anna_b@`, could not pass to a colleague.

### `addressOwner` answers for it

`addressOwner` says who owns an address. For an extra address it gives the same owner as for the main one, with a team's `mailbox` and `internalOnly` from the team's unmarked row, and it says what the main address is.

A main address beats an extra one. So `addressOwner` looks for a team's main address first, then an account, then an extra address, and a team's main address still beats an account, as today. An account must keep its own address: if the extra one won, its holder, a team or a colleague, would get that person's mail.

Accepted: an extra address that is also an account's address does nothing until an admin removes it or the account is deleted, and nobody is told. The checks prevent it, so it takes a sign-up in the same moment as the admin's save or, for a person's extra address, an account made by an older build after a rollback. Reopen if one turns up.

### Postfix rewrites it

Postfix asks the API's `alias` map about every recipient (`lookupRecipient`). For an extra address of a mailbox the answer is the main address. For one of a team whose mail is copied, the answer is the members, as for the team's main address. Postfix drops duplicates by the final address. So `eigen-deliver`, `mailboxDeliver` and the Maildir never see an extra address, and Internal only holds for the extra addresses without more code.

Accepted: after the rewrite nothing says which address a message was sent to. Its To or Cc line usually does, but not for Bcc or a mailing list. Without the rewrite a message to two addresses of one mailbox would arrive twice.

Accepted: after a rollback the older build takes every team row for a main address. Mail to an extra address of a team mailbox then reaches the members as copies, Internal only doesn't hold for the extra addresses, and saving the team's address deletes them. A person's extra address is refused. Nothing that arrived is lost. Reopen if a release has to be rolled back on servers that use extra addresses.

## Step 1: teams

This is what #35 asks for.

- **One save, which sends only what changed.** `PUT /team/:ownerId/address` gains an optional `aliases: { add, remove }`, and the team's settings answer gains the list, so there is no new route. A share sends its changes the same way ([ACL.md](../ACL.md#acl-route)), so two admins can't undo each other's extra addresses, and an Admin tab from before the update removes nothing. Adding an address the team has, or removing one it doesn't have, does nothing.
- **The mode doesn't touch the list.** Switching between a mailbox and copies keeps the extra addresses. Turning the team's mail off removes them, and Admin says so before the save.
- **Both team functions assume one row.** `getTeamAddress` reads the team's first row, and `setTeamAddress` deletes all of them on every save. Both must look at the unmarked row. In one transaction a save removes extra addresses, updates the main row in place, then adds. A main address that is still one of the team's extra ones is refused.
- **An address in use is refused both ways.** `setTeamAddress` already asks `addressOwner`, and the refusal names the address. The account hook and a restore already refuse a team's address, so they refuse its extra ones too.
- **Signing in stays with the main address.** `verifyMailLogin` must refuse an extra one, which it would otherwise accept.
- **Reply all in a team mailbox leaves the extra addresses out**, or an answer to a mail for `press@` goes to `press@` again. `MyTeam` carries them to the Mail app.
- **The security log names them.** `team.address-changed` gets the extra addresses the save added and removed, also when nothing else changed and when the team's mail is turned off. Otherwise an admin could point a leaver's address at anyone, themselves included, without a trace.
- **A team has at most 30**, counted after the save.
- **The calendar needs nothing.** An invitation to a team stays a plain message, whichever address it was sent to, and a team still organizes as its main address.

## Step 2: writing from an extra address

In a team mailbox the composer gets a From choice. An answer starts with the extra address when only that one is on the To or Cc line, else with the main one. A team on copies writes nothing as the team, so it gets no choice.

- **The API checks the address.** A draft's From is pinned to the mailbox's main address today (`writeDraft`). It may then be any address `addressOwner` gives to this mailbox at that moment, and the send checks again. Reading the table alone would let a team send as a colleague whose account has the same address.
- **A mail app needs a lookup.** Postfix takes any address on the mail domain from the API, but on submission `sender_login.regexp` only lets a login send as itself. It becomes a fourth map of the same listener, which asks `addressOwner` too and answers with the main address of the mailbox.

Until then `support@` answers a mail to `press@` as `support@`. Google and Microsoft also deliver first and make sending a choice of its own.

## Step 3: people

The address part is small: one admin route beside the other `/settings/user/:userId` routes, and the same list in Admin. The person's own list travels in an answer the Mail app already loads, for reply all and the From choice. The account hook must learn to refuse an extra address itself, since it leaves a taken address to better-auth, which knows main addresses only. The route takes the same `add` and `remove`, has the same cap and writes its own security log line. It takes a removal with hosted mail off too, as clearing a team's address does, or an address left from before would keep an account of that name from being made.

The work is in the places that compare with `user.email` instead of asking who owns an address. They ask `addressOwner` and compare the account's id.

| Place | What goes wrong without it |
|---|---|
| `processInboundImip` | An outside invitation to `jo@` doesn't match Johanna's main address, so it never reaches her calendar |
| `processInboundImip`, its check for the user's own mail | An invitation Johanna sent from `jo@` in a mail app that comes back to her turns her own event into a copy of somebody else's |
| `summarizeCalendarInvite` | The card on that mail says the invitation is for somebody else |
| `answerOrganizer` | Her answer goes out as `johanna@`, whom the organizer never invited |
| `acceptStamp` | Splitting a series or moving an event with `jo@` on it is refused |
| `propagateInvitation` | Replacing `jo@` by `johanna@` on an event sends her the new invitation and then deletes her copy, because it finds removed guests by address. A guest is removed only when no line left names the same person |

For an invitation that comes in, and for its card, the guest line gets the person's stamp as it comes in, the mark that says which member a line is ([CALENDAR.md](../CALENDAR.md#a-person-stamp-belongs-to-its-address-in-the-whole-event)). The calendar compares stamps from there on, so updates, single dates and cancellations follow.

**The answer uses the address on the line, but only while the person still holds it.** Once `jo@` has passed to Bob, Johanna's late answer goes out from her main address, or it would speak for Bob.

`messageGet` stays as it is: it shows a sender as a member for a main address only. A row has no date, so a leaver's old mail would otherwise show the colleague who has the address now.

Accepted: a phone that moves an event to another calendar strips the stamps, so an extra address on it is looked up again and may name its new holder. The same holds for a deleted member's address today.

Accepted: an outside organizer who takes `jo@` off an event and leaves `johanna@` on it may send a cancellation for `jo@`, and that removes her copy. The organizer's next update brings it back. Reopen if it happens.

## Removing, deleting and restoring

Mail to a removed address is refused, and the address is free for anyone. Deleting a person or a team does the same for theirs. A restore from a home's backup brings no extra addresses back, so the admin adds them again.

## Alternatives

- **Extra addresses for mailboxes only.** It sounds simpler, but it needs a rule for a team that switches to copies: its addresses must go, and their mail bounces. Following the main address needs no rule.
- **A table of its own.** Then no single key guards against an address with two owners.
- **No rewrite, and let delivery find the owner.** It keeps the address a message was sent to, but a message to two addresses of one mailbox arrives twice.
- **Tags, such as `jo+shop@`.** A different wish: addresses a person makes up without an admin.

## Not now

Changing a main address. The old one could stay behind as an extra address, but [other things break too](../IDENTITY.md#an-address-cannot-change) when an address changes. A column that says who proved an address, an admin or a sign-in provider, belongs to that work.

## Size and order

| Step | What | Size |
|---|---|---|
| 1 | The column and index, the lookup, a team's list in Admin, reply all | S–M |
| 2 | From choice, the API's check, Postfix's sender lookup | S–M |
| 3 | A person's list, its route, invitations | M |

Each step carries its docs, help articles and tests. The migration in step 1 and the route in step 3 each need the owner's yes before they are built.
