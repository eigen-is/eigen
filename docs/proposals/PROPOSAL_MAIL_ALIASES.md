# Proposal: Aliases for a person

This proposal lets an org admin give a person email aliases, as a team has them, so mail to `jo@` lands in the mailbox of `johanna@`.

**Status:** aliases for a person are proposed. They build on a team's aliases ([ORGANISATIONS-AND-TEAMS.md](../ORGANISATIONS-AND-TEAMS.md#a-teams-aliases-are-marked-rows-of-the-same-table)) and on writing from one ([MAIL.md](../MAIL.md#a-team-mailbox-is-one-mailbox-its-members-share)), which work today. Asked for in [#35](https://github.com/eigen-is/eigen/issues/35). Mail is described in [MAIL.md](../MAIL.md).

> **TLDR:** A team and a person each have one main address and up to 30 aliases. **Mail to an alias goes wherever mail to the main address goes.** Signing in and organizing events stay with the main address. Postfix rewrites an alias, as it already rewrites a team's address to its members, so delivery doesn't change. Aliases are marked rows of the address table. A person's need more than a team's, because an outside invitation to an alias must reach their calendar.

## What a user sees

An admin opens a team or a person in Admin, and adds or removes aliases in one list. An address that is in use is refused, and so are the names nobody may have, such as `admin@` and `webmaster@`, because certificate authorities mail them to prove who owns a domain. A person may have `info@` or `contact@`, which nobody can pick as a username: an admin chooses it and can take it back, and in a small organization that mail often belongs to one person. The list shows only where there is a main address on this server: not for a guest, a person whose mail lives elsewhere, or a team whose mail is off.

Mail to an alias shows up like any other mail. A message sent to both the main address and an alias arrives once.

Only an admin adds an address, because an address speaks for the organization. A useful case is a leaver: once the account is deleted, its address can become a colleague's alias.

An alias is not a secret. A colleague who types `jo@` in a share dialog sees Johanna and her main address.

## The model

### An alias is a row with a mark

The `mail_address` table in `users3.db` maps an address to a team or a user. Today it holds team rows only. Its column `alias` marks a row as an alias. A team's unmarked row is its main address and alone holds the `mailbox` and `internal_only` choices. A marked row stores both as off, and nothing reads them there. A person's main address stays in `user.email`, so every row with a `user_id` is marked. The address is the table's primary key, so no address has two owners. A unique index allows one unmarked row per team.

An alias may hold what an account's address on the mail domain may: letters, digits, dots, hyphens and underscores (`isSsoAddress`), minus the names reserved for everyone (`reservedLocalPart`). `validateAliasLocalPart` in `username.ts` says so, for the Admin form and the server, with no minimum length, since an SSO account has none. The checks for a username and for a team's address refuse an underscore, and then the address of a leaver who signed in through SSO, such as `anna_b@`, could not pass to a colleague.

### `addressOwner` answers for it

`addressOwner` says who owns an address. For an alias it gives the same owner as for the main one, with a team's `mailbox` and `internalOnly` from the team's unmarked row, and it says what the main address is.

A main address beats an alias. So `addressOwner` looks for a team's main address first, then an account, then an alias, and a team's main address still beats an account, as today. An account must keep its own address: if the alias won, its holder, a team or a colleague, would get that person's mail.

Accepted: an alias that is also an account's address does nothing until an admin removes it or the account is deleted, and nobody is told. The checks prevent it, so it takes a sign-up in the same moment as the admin's save or, for a person's alias, an account made by an older build after a rollback. Reopen if one turns up.

### Postfix rewrites it

Postfix asks the API's `alias` map about every recipient (`lookupRecipient`). For an alias of a mailbox the answer is the main address. For one of a team whose mail is copied, the answer is the members, as for the team's main address. Postfix drops duplicates by the final address. So `eigen-deliver`, `mailboxDeliver` and the Maildir never see an alias, and Internal only holds for the aliases without more code.

Accepted: after the rewrite nothing says which address a message was sent to. Its To or Cc line usually does, but not for Bcc or a mailing list. Without the rewrite a message to two addresses of one mailbox would arrive twice.

## What a person's alias takes

The address part is small: one admin route beside the other `/settings/user/:userId` routes, and the same list in Admin as a team has. The person's own list travels in an answer the Mail app already loads, for reply all and the From choice. The account hook must learn to refuse an alias itself, since it leaves a taken address to better-auth, which knows main addresses only. The route takes `add` and `remove` as a team's does ([ORGANISATIONS-AND-TEAMS.md](../ORGANISATIONS-AND-TEAMS.md#a-teams-aliases-are-marked-rows-of-the-same-table)), has the same cap of 30 and writes its own security log line. It takes a removal with hosted mail off too, as clearing a team's address does, or an address left from before would keep an account of that name from being made.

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

Accepted: a phone that moves an event to another calendar strips the stamps, so an alias on it is looked up again and may name its new holder. The same holds for a deleted member's address today.

Accepted: an outside organizer who takes `jo@` off an event and leaves `johanna@` on it may send a cancellation for `jo@`, and that removes her copy. The organizer's next update brings it back. Reopen if it happens.

## Removing, deleting and restoring

Mail to a removed address is refused, and the address is free for anyone. Deleting a person or a team does the same for theirs. A restore from a home's backup brings no aliases back, so the admin adds them again.

## Alternatives

- **Aliases for mailboxes only.** It sounds simpler, but it needs a rule for a team that switches to copies: its addresses must go, and their mail bounces. Following the main address needs no rule.
- **A table of its own.** Then no single key guards against an address with two owners.
- **No rewrite, and let delivery find the owner.** It keeps the address a message was sent to, but a message to two addresses of one mailbox arrives twice.
- **Tags, such as `jo+shop@`.** A different wish: addresses a person makes up without an admin.

## Not now

Changing a person's main address. The old one could stay behind as an alias, but [other things break too](../IDENTITY.md#an-address-cannot-change) when an address changes. A column that says who proved an address, an admin or a sign-in provider, belongs to that work.

## Size

M: a person's list in Admin, its route, and invitations, with their docs, help articles and tests. The route needs the owner's yes before it is built.
