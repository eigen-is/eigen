# Proposal: Extra addresses for a team or a person

This proposal lets an org admin give a team or a person extra mail addresses. Mail to `contact@`, `privacy@` and `press@` can then land in the `support@` team mailbox, and mail to `jo@` in the mailbox of `johanna@`.

**Status:** proposed, nothing is built. It comes after the team mailbox ([PROPOSAL_TEAM_MAILBOX.md](PROPOSAL_TEAM_MAILBOX.md)) and replaces the personal aliases part of [PROPOSAL_TEAM_ADDRESSES.md](PROPOSAL_TEAM_ADDRESSES.md#personal-aliases-join-the-same-table). Asked for in [#35](https://github.com/eigen-is/eigen/issues/35). Mail is described in [MAIL.md](../MAIL.md).

> **TLDR:** A team and a person each have one main address and any number of extra ones. **Mail to an extra address goes wherever mail to the main address goes.** Signing in, writing mail and organizing events stay with the main address. Postfix rewrites an extra address, as it already rewrites a team's address to its members, so delivery doesn't change. Extra addresses are rows in the address table that exists, with one new column. Teams come first, because they need little more than that. People come second, because an outside invitation to an extra address must reach their calendar. Writing mail from an extra address is a third step.

## What a user sees

An admin opens a team or a person in Admin, and adds or removes extra addresses in one list. An address that is in use is refused, and so are the names nobody may have, such as `admin@` and `webmaster@`, because certificate authorities mail them to prove who owns a domain. The list shows only where there is a main address on this server: not for a guest, a person whose mail lives elsewhere, or a team whose mail is off.

Mail to an extra address shows up like any other mail. A message sent to both the main and an extra address arrives once.

Only an admin adds an address, because an address speaks for the organization. A useful case is a leaver: once the account is deleted, its address can become a colleague's extra address.

An extra address is not a secret. A colleague who types `jo@` in a share dialog sees Johanna and her main address, and an answer shows the main address until step 3.

## The model

### An extra address is a row with a mark

The `mail_address` table in `users3.db` maps an address to a team or a user. Today it holds team rows only, one per team. One new column, `alias`, marks a row as extra. A team's unmarked row is its main address and alone holds the `mailbox` and `internal_only` choices. A person's main address stays in `user.email`, so every row with a `user_id` is marked. The address is the table's primary key, so no address has two owners. A unique index allows one unmarked row per team.

### `addressOwner` answers for it

`addressOwner` says who owns an address. For an extra address it gives the same owner as for the main one, with a team's `mailbox` and `internalOnly` from the team's unmarked row, and it says what the main address is.

When an address is both a person's main address and somebody's extra address, the main address wins. The checks below prevent that, but an older build during a rollback doesn't know them, and then an account must keep its own mail.

### Postfix rewrites it

Postfix asks the API's `alias` map about every recipient (`lookupRecipient`). For an extra address of a mailbox the answer is the main address. For one of a team whose mail is copied, the answer is the members, as for the team's main address. Postfix drops duplicates by the final address. So `eigen-deliver`, `mailboxDeliver` and the Maildir never see an extra address, and Internal only holds for the extra addresses without more code.

Accepted: after the rewrite nothing says which address a message was sent to. Its To or Cc line usually does, but not for Bcc or a mailing list. Without the rewrite a message to two addresses of one mailbox would arrive twice.

## Step 1: teams

This is what #35 asks for.

- **One save.** `PUT /team/:ownerId/address` and the team's settings answer gain a list of extra addresses, so there is no new route, and the mode and the list are saved together. Switching between a mailbox and copies keeps the list. Turning the team's mail off removes it.
- **Both team functions assume one row.** `getTeamAddress` reads the team's first row, and `setTeamAddress` deletes all of them on every save. Both must look at the unmarked row, and a save updates that row in place.
- **An address in use is refused both ways.** `setTeamAddress` already asks `addressOwner`. The account hook and a restore already refuse a team's address, so they refuse its extra ones too.
- **Signing in stays with the main address.** `verifyMailLogin` must refuse an extra one, which it would otherwise accept.
- **Reply all leaves the extra addresses out**, or an answer to a mail for `press@` goes to `press@` again. `MyTeam` carries them to the Mail app.
- **The calendar needs nothing.** An invitation to a team stays a plain message, whichever address it was sent to, and a team still organizes as its main address.

## Step 2: people

The address part is small: one admin route beside the other `/settings/user/:userId` routes, and the same list in Admin. The person's own list travels in an answer the Mail app already loads, for reply all. The account hook must learn to refuse an extra address itself, since it leaves a taken address to better-auth, which knows main addresses only.

The work is in the places that compare with `user.email` instead of asking who owns an address. They need one function beside `addressOwner`: does this person hold this address now?

| Place | What goes wrong without it |
|---|---|
| `processInboundImip` | An outside invitation to `jo@` doesn't match Johanna's main address, so it never reaches her calendar |
| `summarizeCalendarInvite` | The card on that mail says the invitation is for somebody else |
| `answerOrganizer` | Her answer goes out as `johanna@`, whom the organizer never invited |
| `acceptStamp` | Splitting a series or moving an event with `jo@` on it is refused |

For the first two, the guest line gets the person's stamp as it comes in, the mark that says which member a line is ([CALENDAR.md](../CALENDAR.md#a-person-stamp-belongs-to-its-address-in-the-whole-event)). The calendar compares stamps from there on, so updates, single dates and cancellations follow.

**The answer uses the address on the line, but only while the person still holds it.** Once `jo@` has passed to Bob, Johanna's late answer goes out from her main address, or it would speak for Bob. This answer is the one thing Eigen sends from an extra address before step 3.

Accepted: a phone that moves an event to another calendar strips the stamps, so an extra address on it is looked up again and may name its new holder. The same holds for a deleted member's address today.

## Step 3: writing from an extra address

The composer gets a From choice, and an answer starts with the extra address on the To or Cc line, else the main one. The API checks that the account holds the address. Postfix takes any address on the mail domain from the API, so the web app needs nothing there. A mail app does: `sender_login.regexp` only lets a login send as itself, so it becomes a lookup.

Until then `support@` answers a mail to `press@` as `support@`. Google and Microsoft also deliver first and make sending a choice of its own.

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
| 2 | A person's list, its route, invitations | M |
| 3 | From choice, the API's check, Postfix's sender lookup | S–M |

Each step carries its docs, help articles and tests. The migration in step 1 and the route in step 2 each need the owner's yes before they are built.

Open question for the owner: does step 3 wait until somebody asks, or come right after step 1 for teams? `press@` answering as `support@` is fine for some teams and odd for others.
