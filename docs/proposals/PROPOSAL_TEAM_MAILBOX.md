# Proposal: A team's mail is off, a copy to every member, or a mailbox of its own

This proposal lets an org admin choose one of three kinds of mail for a team: none, a copy of each message to every member, or a mailbox of the team's own that its members read and answer from together. It also gives the Mail app an account switcher, so a member moves between their own mail and their team's, and an account at another mail provider can join that switcher later.

**Status:** not built. "Copy to every member" exists as team addresses ([PROPOSAL_TEAM_ADDRESSES.md](PROPOSAL_TEAM_ADDRESSES.md), [ORGANISATIONS-AND-TEAMS.md](../ORGANISATIONS-AND-TEAMS.md#a-teams-mail-address-is-a-row-in-users3db)). This proposal replaces that proposal's phase 2, sending as a group. Mail is described in [MAIL.md](../MAIL.md).

> **TLDR:** A team's mail is one choice with three values, stored on the team's row in the address table. **Off**: no row, no address. **Copy to every member**: mail to the team's address lands as a copy in each member's own inbox, and members answer as themselves. **Team mailbox**: mail to the team's address lands in the team's own mailbox, which every member opens in the Mail app and answers from as the team. A team mailbox is nothing special in the code: a team's Home builds its `Mail` with the same line a user's Home does, and a route opens the Home its URL names for its owner or, for a team, its members, as Drive and Calendar already do. You always write from the account you are in, so there is no From picker and no grant to send as anyone.

## Words

A **Home** is the server-side object that holds one owner's data: a user's or a team's files, calendar and mail. Its owner id names it: the user id, or `team_<id>` for a team ([ORGANISATIONS-AND-TEAMS.md](../ORGANISATIONS-AND-TEAMS.md#an-owner-id-says-which-kind-of-home-it-names)). A Home holds its services as optional parts (`apps/api/src/lib/home/home.ts`): a user's Home builds mail, calendar and notifications, a team's builds its calendar when the team's calendar is on.

A **mail account** is one Home's mail: one address with its folders, Inbox, Sent, Drafts and the rest. In the code and API "mailbox" already means a folder (`/mail/:ownerId/mailbox/:mailboxPath`), so the Mail app's code says "account" for the whole thing. The UI says "team mailbox", the word people use.

## Why three, and why these three

Teams use a shared address in two ways. Some want everyone to see a message: `board@`, `all@`, a project list. Others want a message handled once, by whoever picks it up: `support@`, `sales@`, `info@`. The first is a copy to every member, the second a team mailbox. Every large suite offers both.

| Suite | Copies to each member | One mailbox the team works from |
|---|---|---|
| Microsoft 365 | Distribution list | Shared mailbox |
| Zoho Mail | Email group | Shared mailbox |
| Google Workspace | Google Group | Collaborative Inbox (a mode of a group), or a delegated account |
| Proton | Group | None; users ask for one |

Google's Collaborative Inbox is a group with a queue bolted on: it has no shared Sent folder and lives outside Gmail, and it is the option people complain about most. Microsoft's shared mailbox is a real account that shows up in Outlook beside your own, and it is the one people like. So a team mailbox here is a real account in the Mail app, not a group with extras.

A group that also lets members send as the team would be a third, worse thing. An answer sent as the team from a member's own account lands in that member's Sent only, so nobody else sees it, and two members answer the same customer. Patching that needs a copy to the team, a From picker and rules for which address is whose. **A team that wants to answer as the team takes a team mailbox.** Copy to every member stays receive-only.

## What a user sees

### The admin chooses in the team's settings

In Admin, a team's address section becomes one choice:

| Choice | Mail sent to the team's address |
|---|---|
| Off | There is no address |
| Copy to every member | Each member gets a copy in their own inbox and answers from their own address |
| Team mailbox | Lands in the team's mailbox, which every member opens in Mail and answers from as the team |

With either of the last two the admin picks the address, and Internal only refuses mail from other servers, as it does today. The choice shows only while hosted mail is on. Switching between the last two keeps the address, so senders notice nothing.

Turning a team mailbox off, or switching it to copies, keeps its mail on disk out of sight, as a team calendar that is turned off keeps its events. Turning the mailbox on again shows it as it was. Deleting the team deletes its mailbox with its files.

Who is in the team decides who opens the mailbox, and a new member sees everything it received before they joined. Org admins get no way in because they are admins: an admin who needs to read `support@` joins the team, where everyone can see it.

### A member switches accounts at the top of the sidebar

A member with more than one account sees a switcher at the top of the Mail sidebar, above Compose. It shows the account on screen, and opens a list of every account with its address and inbox unread count:

```
  ┌───────────────────────────────┐
  │ Reinder  reinder@example.com ▾│
  └───────────────────────────────┘
     Reinder   reinder@example.com   12
     Sales     sales@example.com      3
     Support   support@example.com
```

One account is on screen at a time, and the folders below the switcher are that account's. A member with one account, which is most people, sees no switcher at all. A member whose own address lives at another provider, and who has no mailbox here, gets the Mail app for their teams' mailboxes alone.

The URL names the account, so a link to a message in Sales opens Sales, and the browser's back button moves between accounts as between folders.

There is no From picker. The account on screen is the account you write from: a new message in Sales goes out as `sales@`, and a reply goes out from the account the message is in. The composer shows the From line as the account's name and address, so nobody writes as the team without seeing it. A member who wants to answer a Sales customer personally forwards the message to their own account and answers there.

### A team mailbox is shared all the way

Read state, flags, folders, drafts and Sent belong to the mailbox, not to the person, because they are the team Maildir's own. When Anna opens a message it is read for Bram too, and Sent shows every answer the team gave. New mail in a team mailbox raises its unread count in the switcher, live, and rings no bell: a busy `support@` would ring every member for every message.

Accepted: there is no per-person read state and no record of which member sent an answer. Both need a store of their own beside the Maildir, and every IMAP client would show the shared state anyway. Reopen if teams ask who answered or who read.

Accepted: a draft saves whole, so two members editing the same draft overwrite each other's text, as two tabs of one person do today. Reopen if teams lose text this way.

### An invitation to the team is mail

An invitation sent to a team mailbox's address shows in the mailbox as a message and files nothing in the team's calendar. A team answering as one attendee needs one answer for many people, and Google and Microsoft don't offer it either. A team whose address takes mail from outside organizes its calendar's events, in either mode ([#52](https://github.com/eigen-is/eigen/pull/52) builds this for copies to every member). A guest's REPLY to such an event reaches the team's Home like any other mail to it, and acts on the team's calendar there, as a REPLY to a user acts on theirs.

### Mail apps on a phone or a desktop

A member adds the team mailbox to their phone or Thunderbird as an account of its own. The login is the team's address and the password is one of the member's own app passwords, so the server knows which member signs in. It works while they are in the team. Sending from that account goes out as the team, because the login is the team's address and Postfix lets a login send as itself.

## How it works in the code

### The team's address row holds the choice

The `mail_address` table in `users3.db` already maps an address to the team or user that owns it, and Postfix's lookup reads it on every message. Its row gets one flag, `mailbox`:

| Choice | Address row | The team's owner has an address | The team's Home builds a `Mail` |
|---|---|---|---|
| Off | none | no | no |
| Copy to every member | `mailbox = 0` | yes | no |
| Team mailbox | `mailbox = 1` | yes | yes |

`PUT /team/:ownerId/address` takes the flag beside the address and Internal only. A change closes the loaded team Home, as a drive's change does, so the next request builds it from the new row.

### A team's owner carries the team's address

A Home knows its owner as `home.user`, written for people. A team's Home gets a stand-in built by `getSyntheticTeamUser`: the team's owner id, its name, and today an empty address. That stand-in carries the team's address from its row whenever the team has one, in either mode, so a team has an address the way a person does, in the one place every reader already looks. An address change or a switch of mode closes the loaded team Home, and the next request builds it with the new owner.

A team's Home builds its `Mail` with the line the user's Home uses, in team mailbox mode only, as it builds its calendar only while the team's calendar is on. `Mail` doesn't change: `hasMailbox`, the From line and `MaildirStore` keep reading `home.user.email`, which for a team is its address on this server.

### Team checks say "team", not "no address"

Three places in the calendar read the empty address as "this is a team" without saying so. Each asks outright instead, through an `isTeamOwnerId` beside `parseOwnerId` in `packages/lib/src/types/owner.ts`:

- `organizerOf` in `invite-propagation.ts` names the Home's owner as organizer when it has an address, and otherwise the member who saved. A team organizes when its address takes mail from outside, and a team with an internal-only address leaves it to the member. That is [#52](https://github.com/eigen-is/eigen/pull/52)'s rule, which then needs no `teamAddress` of its own.
- `processInboundImip` in `imip.ts` acts on a REPLY to a team's own events and on no REQUEST or CANCEL on a team's Home. Today only the empty address, which matches no attendee, keeps them out.
- Its check for the owner's own mail coming back now holds for a team too, as it should: a team's own invitation that returns is not acted on.

No other code reads a Home owner's address for a team: contacts and backup snapshots run for user Homes only, and a calendar event is the owner's by Eigen's stamp, not by address.

### `Mail` asks its Home, and is told who acts

Two more places assume a Home's owner is a person:

- `Mail` raises and clears its new-mail notification on `home.notifications`, which a team Home doesn't have. It goes through the Home instead, through `Home.notify` and a sibling that clears, which do nothing on a Home without notifications, as for everything else.
- A send shares linked files with its recipients as `home.user`, and an attachment comes from or goes to `home.user`'s Drive. For a team those are the member, so the methods that do this take the acting user, as `SharedDrive` pairs a Home with the user acting on it.

### A route opens the Home its URL names

Every mail route is `/mail/:ownerId/...`, but today each checks `requireSelf` and `requireMailbox` and then opens the signed-in user's mail through `getMailClient(user)`, whatever the URL names. One function replaces the three: `openMail(user, ownerId)` checks that the user is the owner or a member of that team, opens the Home the owner id names, and answers 403 when the Home has no mailbox. A guest is never a member. The check is the rule Drive (`SharedDrive.isEffectiveOwner`) and Calendar (`apps/api/src/lib/calendar/get-calendar.ts`) each apply on their own today, moved to `access.ts` so all three share it. Membership is read on every request, so a member who leaves loses the mailbox on their next click.

Search takes a team's owner id for mail only, through the same function. Sending needs no check of its own: From is the Home owner's address, so a member sends as the team only from inside the team's account.

### Delivery asks who owns the address

`addressOwner` answers who owns an address, and both delivery paths use it. Postfix's lookup (`lookupRecipient`) answers "a mailbox" for a team with the flag and expands only a team without it to its members. `mailboxDeliver`, which today looks up a user, opens the owner's Home and calls its `Mail` the way it calls a user's. The spam verdict, Junk and the calendar check therefore run for a team's mail as for a person's. Postfix's configuration doesn't change.

A team mailbox counts against the team Home's storage, the same budget its files use, since a Home's size already counts its mail.

### Live updates reach members the way team files do

A browser tab holds one event stream, to its user's own Home. A team's file changes already reach its members over that stream: the team Home relays its events to each member's loaded Home (`broadcastToOwnerAndMembers` and `loadedReaders`, in `apps/api/src/lib/drive/sse-events.ts`). Mail does the same, so those two helpers move to `apps/api/src/lib/home/home-relay.ts`, beside what they call. A mail event gains the owner id, as Drive's and Calendar's events carry one, so a tab knows which account changed. The stream route doesn't change. A team Home has no stream of its own, so `openMail` starts its folder watch.

### IMAP logs in as the mailbox's address

Dovecot asks the API whether a login and password are good, through `/internal/auth/verify`. The rule becomes one sentence: the login names the mailbox, and the password proves you may open it. For a person's address that is today's check. For a team's, a new `verifyMailLogin` beside `verifyProtocolAuth` accepts an app password whose maker is a current member who is not deactivated. `verifyProtocolAuth` stays as it is, so CalDAV, CardDAV and WebDAV logins don't change. The answer names the mailbox's folder, and `eigen-checkpassword` uses it instead of building `/data/home/<userId>`, since a team lives under its own path. Postfix's rule that a login sends only as itself holds unchanged, because the login is the team's address.

`kickImap` takes an address. A team's address is kicked when a member leaves, when a member is deactivated, when the choice changes, and when the team is deleted or restored. Dovecot's configuration doesn't change: no shared namespaces and no ACL plugin.

Accepted: kicking a team's address disconnects every member's mail app from it, since they all log in as the same address, and the others reconnect on their own. Reopen if teams notice the reconnects.

### The Mail app reads the account from the URL

The URL becomes `/$ownerId/$mailbox?mailId=…`, the owner id first as Drive's and Chat's are. It takes the first segment, which today is a filter type that is always `box`. `/` opens your first account's inbox and keeps its search params, and an old `/box/…` link redirects the same way.

A `MailAccountProvider` at the root of the app reads the owner id from the URL and gives `useMailAccount()`: the owner id, the name and the address. The mail hooks in `packages/lib/src/core/mail/` read the account from there instead of from the signed-in user. Their caches are already keyed by owner id. The account's address, not the user's, drives the composer's From line and the reply-all filter that leaves out your own address. Outside the Mail app, in Contacts for example, the account is your own. The live-update handler takes the event's owner id.

`useMailAccounts()` lists your accounts for the switcher: your own when you have a mailbox here, then each team with a mailbox, from `GET /home/:ownerId/my-teams`, whose teams gain their mailbox address. "Has a mailbox", which decides whether you see the Mail app at all, becomes "has any account".

### Room for an account at another provider

[PROPOSAL_EXTERNAL_MAIL_PROVIDER.md](PROPOSAL_EXTERNAL_MAIL_PROVIDER.md) plans an `ImapStore` that reads a mailbox at another provider, under the same `Mail` class. In this design such an account is one more entry in `useMailAccounts()` and one more id `openMail` resolves. The switcher, the URL and the hooks take it as they are. That proposal still decides how an account beside a Home's own is named, and nothing is built for it here.

## What this replaces and changes

- **Phase 2 of team addresses**, members sending as a group, with its grant, its copy to the team and its From picker, is dropped.
- **Two written rules change.** MAIL.md's "every user route is `requireSelf`" becomes "a route opens the Home its URL names, for its owner or a member". ORGANISATIONS-AND-TEAMS.md's team Home that builds drive and calendar only builds mail too.
- `teamMailboxes` in `apps/api/src/lib/team/team-address.ts` returns the members' addresses. It is renamed `teamMemberAddresses`, so nobody reads it as a team's mailbox.

## Size and order

| Step | What | Size |
|---|---|---|
| 1 | The team's owner carries its address; `isTeamOwnerId` in the three calendar checks; `Mail` asks its Home for notifications and takes the acting user | S, no change a user sees |
| 2 | The team Home builds its `Mail`; `openMail` and the shared member check on the mail and search routes | S |
| 3 | The `mailbox` flag, the Admin choice, the lookup and `mailboxDeliver` through `addressOwner` | S–M |
| 4 | The owner id on mail events and the relay to members | S |
| 5 | `verifyMailLogin`, the folder in the verify answer, kicks by address | S–M |
| 6 | The URL, `MailAccountProvider`, the hooks and the switcher | M |
| 7 | MAIL.md, IMAP.md, ORGANISATIONS-AND-TEAMS.md, the help center, the changelog, `docker/test-mail-hardening.sh` | S |

Together M–L, in about four pull requests: steps 1, 2 and 4; step 3; step 5; step 6. Step 1 can merge alone. Until step 5 ships, a team mailbox works in the web app only.

The one item that needs the owner's yes is the `mailbox` column, a migration. The `mail_address` table is not in a release yet, so the column goes into its `CREATE TABLE`, plus an `ALTER TABLE` in `ensureAuthSchemaColumns` for servers that run develop. The alternative, the choice in the team's `settings.json`, needs no migration, but Postfix's lookup would open a team Home for every message, and the facts about one address would live in two places. No route and no package is added. The verify answer gains a field, so the API and Dovecot images update together.

## Testing

- A message to a team mailbox's address lands once, in the team's mailbox, and in no member's own inbox. A message to a copy-to-members address lands in each member's inbox.
- A member reads and answers in the team's mailbox. The answer goes out from the team's address and files in the team's Sent, and another member sees the message read and the answer in Sent.
- A non-member, a guest, an org admin outside the team and a member who just left get 403 on every mail route for the team's owner id, and the leaver's stream stops carrying the team's events.
- Turning a mailbox off and on again keeps its mail. Switching it to copies keeps the address, and the next message goes to the members.
- A REQUEST to a team mailbox files nothing in the team's calendar.
- `docker/test-mail-hardening.sh`: a member logs in to IMAP as the team's address with their app password and submits as the team; after they leave or are deactivated, the login is refused and their open session is cut.
