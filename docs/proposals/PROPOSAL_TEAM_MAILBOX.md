# Proposal: A team's mail is off, a copy to every member, or a mailbox of its own

This proposal lets an org admin choose one of three kinds of mail for a team: none, a copy of each message to every member, or a mailbox of the team's own that its members read and answer from together. It also gives the Mail app an account switcher, so a member moves between their own mail and their team's, and an account at another mail provider can join that switcher later.

**Status:** being built on `feat/team-mailbox`. "Copy to every member" exists as team addresses ([PROPOSAL_TEAM_ADDRESSES.md](PROPOSAL_TEAM_ADDRESSES.md), [ORGANISATIONS-AND-TEAMS.md](../ORGANISATIONS-AND-TEAMS.md#a-teams-mail-address-is-a-row-in-users3db)), and [#52](https://github.com/eigen-is/eigen/pull/52) lets a team with an open address organize its calendar's events. This proposal builds on the first, takes #52's calendar side with its organizing moved onto the team mailbox, and replaces the team-addresses proposal's phase 2, sending as a group. Mail is described in [MAIL.md](../MAIL.md).

> **TLDR:** A team's mail is one choice with three values, stored on the team's row in the address table. **Off**: no row, no address. **Copy to every member**: mail to the team's address lands as a copy in each member's own inbox, and members answer as themselves. **Team mailbox**: mail to the team's address lands in the team's own mailbox, which every member opens in the Mail app and answers from as the team. One sentence holds the model together: **only a team mailbox receives, keeps, sends or organizes anything.** Copy to every member stays what it is today, a rewrite in Postfix's lookup whose mail never reaches the team's Home. A team organizes its calendar's events with outside guests only with a mailbox, as the mailbox's address, and a guest's answer lands in the mailbox and acts on the team's calendar. Internal only belongs to copy mode alone, since a mailbox that writes to the world must hear its answers. A team mailbox is nothing special in the code: every team's Home builds a `Mail` as a user's Home does, which opens a mailbox only in mailbox mode, and a mail route opens the Home its URL names for its owner or, for a team, its members, as Drive and Calendar already do. You always write from the account you are in, so there is no From picker and no grant to send as anyone.

## Words

A **Home** is the server-side object that holds one owner's data: a user's or a team's files, calendar and mail. Its owner id names it: the user id, or `team_<id>` for a team ([ORGANISATIONS-AND-TEAMS.md](../ORGANISATIONS-AND-TEAMS.md#an-owner-id-says-which-kind-of-home-it-names)). A Home holds its services as optional parts (`apps/api/src/lib/home/home.ts`): a user's Home builds mail, calendar and notifications, and a team's builds its drive and its calendar, whose getter answers 404 while the team's calendar is off.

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

A group that also lets members send as the team would be a third, worse thing. An answer sent as the team from a member's own account lands in that member's Sent only, so nobody else sees it, and two members answer the same customer. Patching that needs a copy to the team, a From picker and rules for which address is whose. **A team that wants to answer as the team takes a team mailbox.** Copy to every member stays receive-only, and only the members receive: the team itself gets nothing.

## What a user sees

### The admin chooses in the team's settings

In Admin, a team's address section becomes one choice:

| Choice | Mail sent to the team's address |
|---|---|
| Off | There is no address |
| Copy to every member | Each member gets a copy in their own inbox and answers from their own address |
| Team mailbox | Lands in the team's mailbox, which every member opens in Mail and answers from as the team |

With either of the last two the admin picks the address. Internal only, which refuses mail from other servers as it does today, shows under Copy to every member alone. It exists so that one outside message can't become a copy in every member's inbox, and a mailbox keeps one copy. A mailbox also writes to people outside, so it must take their answers, as a person's address does. Switching an internal-only team to a mailbox turns Internal only off, and Admin says so before saving. The choice shows only while hosted mail is on. Switching between the last two keeps the address, so senders notice nothing.

Turning a team mailbox off, or switching it to copies, keeps its mail on disk out of sight, as a team calendar that is turned off keeps its events, and it still counts toward the team's storage. Admin says so before saving. Turning the mailbox on again shows it as it was. Deleting the team deletes its mailbox with its files. Admin also says when a team mailbox has no members, since its mail then reaches nobody.

Who is in the team decides who opens the mailbox, and a new member sees everything it received before they joined. Org admins get no way in because they are admins: an admin who needs to read `support@` joins the team, where everyone can see it. The owner can still read it in the team's backup archive, as they can every Home's data.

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

Accepted: there is no per-person read state and no record of which member sent an answer. Per-person read state needs a store of its own beside the Maildir, and every IMAP client would show the shared state anyway. Who sent an answer from the web app could be one header kept only in the Sent copy, as `X-Eigen-Replied-To` is kept today. Reopen if teams ask who answered or who read.

Accepted: a draft saves whole, so two members editing the same draft overwrite each other's text, as two tabs of one person do today, and two members can still answer the same customer until one of them sends. Reopen if teams lose text this way.

Accepted: any member can delete a message for good, and nothing records who did. Reopen if teams need a trail.

### An invitation to the team is mail

An invitation sent to a team mailbox's address shows in the mailbox as a message and files nothing in the team's calendar, and its card in Mail doesn't offer to open it in Calendar. A team answering as one attendee needs one answer for many people. A team with a mailbox organizes its calendar's events as the mailbox's address. A guest's REPLY to such an event lands in the mailbox like any other mail, and acts on the team's calendar there, as a REPLY to a user acts on theirs. A team in copy mode, or with no address, leaves its events to the member who first adds guests, as today, and a guest's answer reaches that member. A copy-mode address doesn't organize, because its mail never reaches the team's Home.

### Mail apps on a phone or a desktop

A member adds the team mailbox to their phone or Thunderbird as an account of its own. The login is the team's address and the password is one of the member's own app passwords, so the server knows which member signs in. The account password doesn't open it: only an app password names the member, and the help article says so. It works while they are in the team. Sending from that account goes out as the team, because the login is the team's address and Postfix lets a login send as itself.

## How it works in the code

### The team's address row holds the choice

The `mail_address` table in `users3.db` already maps an address to the team or user that owns it, and Postfix's lookup reads it on every message. Its row gets one flag, `mailbox`:

| Choice | Address row | Postfix's lookup delivers to | The team's `Mail` has a mailbox | The team organizes events with outside guests |
|---|---|---|---|---|
| Off | none | nobody: an unknown address | no | no |
| Copy to every member | `mailbox = 0`, Internal only on or off | the members' own addresses | no | no |
| Team mailbox | `mailbox = 1`, Internal only off | the team's mailbox | yes | yes, as the mailbox's address |

Internal only stays its own flag on the row, set only beside `mailbox = 0`, so a row has three states and the choice four with no row. `PUT /team/:ownerId/address` takes the flag beside the address and Internal only, and refuses Internal only on a mailbox. A change of mode closes the loaded team Home, as a drive's change does, because the mail store decides once, when it opens, whether there is a mailbox. A change of address needs no close, since the address is read on each call.

The column needs the owner's yes. The `mail_address` table is in no tagged release, but installs that run the `:main` images have it, so the column goes into its `CREATE TABLE` in `ensureAuthSchemaColumns` and is added by an `ALTER TABLE` there like every other column. The alternative, the choice in the team's `settings.json`, needs no migration, but Postfix's lookup would open a team Home for every message, and the facts about one address would live in two places.

### The team's address lives on the team's Home, not on its stand-in user

A Home knows its owner as `home.user`, written for people. A team's Home gets a stand-in from `getSyntheticTeamUser`, with an empty address, and it keeps it: the calendar reads `home.user.email` as the owner's own identity in several places, such as the REQUEST and CANCEL checks in `imip.ts`, the invitation card's "for you" (`calendarPersonOf` in `Mail.messageGet`), `keepOwnAnswer` and the `selves` list in `propagateInvitation`. With an empty identity a REQUEST never files on a team Home and the card never says "for you", which is what this proposal wants, with no team check of its own.

The team's address comes from `TeamHome.teamAddress` instead, which reads the row on each call and answers none once hosted mail is off or the domain changed ([#52](https://github.com/eigen-is/eigen/pull/52)).

One getter on `Home` is new: the address its mail account has, a user's own, or the team's address in mailbox mode and none otherwise. `Mail` reads it where it reads `home.user.email` today: `hasMailbox`, the welcome mail, the From line (`writeDraft`, `messageSend`) and `MaildirStore.init`. `organizerOf` reads it too, in place of its `organizerHome.user.email`: a person organizes as themselves, a team as its mailbox's address, and a team without a mailbox leaves its events to the member who adds guests. One getter answers both the From line and the organizer, so a team never organizes from an address that keeps nothing, or from a dead one. This replaces #52's rule, that a team organizes while its address is open. A team out of mailbox mode then takes the no-mailbox path `MaildirStore` already has for a user whose address is elsewhere: no Maildir and no index, while `Home.dataSize` still counts the mail kept on disk.

### `Mail` asks its Home, and is told who acts

`Mail` assumes in a few places that its Home's owner is the person acting. Each changes once:

- **Notifications.** `Mail.init`'s new-mail notification calls `home.notifications.persist`, and `readNotificationOnceInboxRead` calls `markReadByTag`, both of which throw 404 on a team Home, inside the store's callbacks. A 404 makes `eigen-deliver` exit with a permanent failure, so Postfix would bounce a message that was already stored. Both go through the Home: `Home.notify`, which already does nothing on a Home without notifications, and a sibling that clears.
- **The welcome mail.** `Mail.init` drops `welcomeMail` into a new Maildir. A team mailbox gets none.
- **The acting user.** `Mail.messageSend` shares linked files with its recipients as `home.user` (`grantAccessForReferences`), which for a team is the stand-in, so it takes the acting member, as `SharedDrive` pairs a Home with the user acting on it. The attachment helpers (`attachFromDrive`, `saveAttachmentsToDrive`) already open the drive as the signed-in user and only gain the owner id.
- **The upload limit.** `getMailUploadMaxSize(user.id)` checks the member's budget while the bytes go to the team. It checks the account owner's budget.

### A route opens the Home its URL names

Every mail route is `/mail/:ownerId/...`, but today each checks `requireSelf` and `requireMailbox` and then opens the signed-in user's mail through `getMailClient(user)`, whatever the URL names. One function replaces the three: `resolveMail(user, ownerId)`, named as `resolveCalendar` and `resolveContacts` are, checks that the user is the owner or a member of that team, opens the Home the owner id names, and answers 403 when the Home has no mailbox. Your own id is a string compare, so browsing your own mail costs nothing more. A guest is refused a team's mail outright. Membership is read on every request, so a member who leaves loses the mailbox on their next click.

`resolveMail` lives in the mail domain, in a new `apps/api/src/lib/mail/get-mail.ts` beside `get-calendar.ts` and `get-contacts.ts`, and joins the files `scripts/check-home-imports.ts` allows. Only the plain member check moves to `access.ts`, because nothing under `lib/auth/` may open a Home. Drive (`SharedDrive.isEffectiveOwner`) and Calendar (`apps/api/src/lib/calendar/get-calendar.ts`) each apply that check on their own today, and all three then share it. Every mail route goes through `resolveMail`, with a test per route, since one route left on the old check would read the wrong account.

Search takes a team's owner id for mail only, through the same function. Sending needs no check of its own: From is the account's address, so a member sends as the team only from inside the team's account.

### Delivery asks who owns the address

`addressOwner` answers who owns an address, and both delivery paths use it. Postfix's lookup (`lookupRecipient`) answers:

- **Team mailbox**: the `mailbox` map says yes, and there is no expansion.
- **Copy to every member**: as today, the `alias` map lists the members, or the org admins when the team has none, whether the address is open or internal only. The address doesn't list itself, so copy-mode mail never reaches the team's Home.

`mailboxDeliver` opens the owner's Home through `addressOwner` ([#52](https://github.com/eigen-is/eigen/pull/52)). A Home whose `Mail` has a mailbox stores the message, so the spam verdict, Junk and the calendar check run for a team mailbox as for a person. A team Home without one answers 404, as an unknown address does, and `eigen-deliver` turns that into a bounce. Postfix's configuration doesn't change.

Accepted: a message held in Postfix's deferred queue while the team switches from a mailbox to copies, or to off, bounces back to its sender, since the team's Home no longer has a mailbox. A switch the other way delivers the held copies to the members. Nothing is dropped without the sender hearing. Reopen if a switch is ever made under load.

### A team mailbox counts against the team's home-data budget

Mail counts toward a Home's home-data budget (`getHomeDataQuotaState` in `apps/api/src/lib/config/enforcement.ts`), not toward a drive's. A team is in no teams, so its budget is the server's per-user default and no setting raises it ([QUOTA.md](../QUOTA.md#teams-can-only-raise-a-limit)). Delivery is never refused for size, but an import and a draft with attachments are, once the budget is full. A mailbox kept on disk after the team leaves mailbox mode still counts, since every team Home builds its `Mail` and `Home.dataSize` asks it.

Accepted: a busy `support@` shares the per-user default with its calendar. Reopen with a team-level limit if teams fill it.

### Live updates reach members the way team files do

A browser tab holds one event stream, to its user's own Home. A team's file changes already reach its members over that stream: the team Home tells each member's loaded Home through `broadcastToOwnerAndMembers` and `loadedReaders` (`apps/api/src/lib/drive/sse-events.ts`). Those helpers stay where they are, since the relay knows no team rule ([SCALABILITY.md](../SCALABILITY.md#every-cross-home-call-goes-through-the-relay)). A mail event gains the owner id, as Drive's and Calendar's events carry one, so a tab knows which account changed.

`Mail` relays as `Drive` does. Each place that emits mail events already holds its batch as a list, such as the store's callbacks, `messagesMove`, `messagesDelete` and `emitFlagsChanged`, so it asks `loadedReaders` once per batch and sends the batch to the owner and the loaded members. A bulk change names up to 10,000 messages, so a batch above a few dozen messages sends one event that the account changed, which refetches its lists, for every account and not only a team's, as Contacts sends one `contacts:changed`. Mark all read in an `all@` mailbox with 50 members online is then 50 sends, not 500,000. The size is measured before it lands, with a list scrolled deep, so a person's own bulk change is no slower than its patches today.

The switcher's unread counts come from `GET /mail/:ownerId/mailboxes`, which answers each folder's unread count already, once `resolveMail` lets a member in, and the mail event handlers keep them live by owner id. Mail asks for the other accounts after its first paint, so a member's own inbox loads first. The stream route doesn't change. A team Home has no stream of its own, so `resolveMail` starts its folder watch.

Accepted: nothing holds a team Home while a member has its inbox open, so after 30 minutes without a request it closes, and a change another member makes from a mail app shows at the next click rather than live. Reopen if teams notice.

### IMAP logs in as the mailbox's address

Dovecot asks the API whether a login and password are good, through `/internal/auth/verify`. The rule becomes one sentence: the login names the mailbox, and the password proves you may open it. For a person's address that is today's check. For a team's, a new `verifyMailLogin` beside `verifyProtocolAuth` accepts an app password whose maker is a current member who is not deactivated, and refuses while the team's Home is shut for a restore or a deletion (`refuseShutHome`). A team login takes app passwords only, which `verifyProtocolAuth` checks before its failure limit, so no stale phone can lock the team out; a failed team login counts per IP only. `verifyProtocolAuth` stays as it is, so CalDAV, CardDAV and WebDAV logins don't change. The answer names the mailbox's folder relative to the data root, because the API and Dovecot mount it at different paths, and `eigen-checkpassword` uses it instead of building `/data/home/<userId>`. Postfix's rule that a login sends only as itself holds unchanged, because the login is the team's address.

Ending a member's access ends their team sessions too. `kickImap(user)` kicks the user's own address and the address of every team mailbox they are in, even when the user's own address is not hosted here, which today makes it return early. So every place that ends a person's access covers the team logins with no change at the call site: an app password deleted or turned off, a changed password and two-factor turned on (the `after` hook in `auth.ts`), an admin's or the CLI's password reset and a promotion to admin (`revokeSignIns`), Admin's Sign out everywhere and Deactivate, and a user deleted, which kicks before its memberships go. A `kickAddress` ends every session on one team mailbox: when a member leaves, when the mode changes, when the address changes (the old address), and when the team is deleted or restored.

Accepted: restoring one member's home (`replaceHomeFolder`) also disconnects every team mailbox that member is in, since it kicks the member; the others reconnect on their own. Nothing runs today when a member leaves a team, so an `afterRemoveTeamMember` hook joins `organizationHooks` in `auth.ts`. No shared namespaces and no ACL plugin. Every member logs in as the same Dovecot user, so Dovecot's limit of connections per user and IP (`mail_max_userip_connections`, 10 by default) would cut off an office behind one address with a few desktop mail apps. So `dovecot.conf` raises that limit, and the harness opens more sessions on one team mailbox than the default allows.

Accepted: kicking a team's address disconnects every member's mail app from it, since they all log in as the same address, and the others reconnect on their own. Reopen if teams notice the reconnects.

A team mailbox is written by several people's mail apps and the web app at once, where [IMAP.md](../IMAP.md) was written for one owner's devices, so the races it describes between Eigen and Dovecot come more often. The Docker mail harness runs two mail apps and the web app on one team mailbox before this step lands.

### The Mail app reads the account from the URL

The URL becomes `/$ownerId/$mailbox?mailId=…`, the owner id first as Drive's and Chat's are. It takes the first segment, which today is a filter type that is always `box`. `/` opens your first account's inbox and keeps its search params, and an old `/box/…` link redirects the same way.

A `MailAccountProvider` at the root of the app reads the owner id from the URL and gives `useMailAccount()`: the owner id, the name and the address. The mail hooks in `packages/lib/src/core/mail/` read the account from there instead of from the signed-in user. Their caches are already keyed by owner id. The account's address, not the user's, drives the composer's From line and the reply-all filter that leaves out your own address. Outside the Mail app, in Contacts for example, the account is your own. The live-update handler takes the event's owner id.

`useMailAccounts()` lists your accounts for the switcher: your own when you have a mailbox here, then each team with a mailbox, from `GET /home/:ownerId/my-teams`, whose teams gain their mailbox address. "Has a mailbox", which decides whether you see the Mail app at all, becomes "has any account".

### Room for an account at another provider

[PROPOSAL_EXTERNAL_MAIL_PROVIDER.md](PROPOSAL_EXTERNAL_MAIL_PROVIDER.md) plans an `ImapStore` that reads a mailbox at another provider, under the same `Mail` class. In this design such an account is one more entry in `useMailAccounts()` and one more id `resolveMail` resolves. The switcher, the URL and the hooks take it as they are. That proposal still decides how an account beside a Home's own is named, and nothing is built for it here.

## More cases, each accepted

- Accepted: on the default team, a mailbox shows every new user all of its history, as on any team.
- Accepted: a renamed team keeps its old From name until its Home next opens.
- Accepted: in copy mode a member who writes to their own team's address gets the message back in their inbox, since the expansion names every member and doesn't know the sender.

## What this replaces and changes

- **Phase 2 of team addresses**, members sending as a group, with its grant, its copy to the team and its From picker, is dropped.
- **Written rules that change:**
  - MAIL.md's "every user route is `requireSelf`" becomes "a route opens the Home its URL names, for its owner or a member", and its Accepted line on rescuing Junk names "anyone but the user can move messages in their mailbox" as its trigger, which a team mailbox meets.
  - ORGANISATIONS-AND-TEAMS.md's team Home that builds drive and calendar only builds mail too.
  - SSE.md's "a mail event goes only to the owner's own stream" covers a team's members.
  - QUOTA.md's home-data budget counts a team's mailbox.
  - CALENDAR.md's "a team has no address" and its line that phase 2 of team addresses brings a team's members to a team's address on an event.
  - BACKUP.md's "a team home has no IMAP login", in both places, and the comment in `apps/api/src/lib/backup/restore.ts` that says so.
  - IMAP.md's "A sign-out ends the open IMAP sessions" and ARCHITECTURE.md's "Ending access" row, which gain the team logins.
- `teamMailboxes` in `apps/api/src/lib/team/team-address.ts` returns the members' addresses. It is renamed `teamMemberAddresses`, so nobody reads it as a team's mailbox.

## Size and order

| Step | What | Size |
|---|---|---|
| 1 | The `mailbox` flag; every team Home builds `Mail`; `Mail` asks its Home for notifications, skips the welcome mail for a team, takes the acting user and meters the account; the account-address getter; `resolveMail` and the shared member check on the mail and search routes; the lookup's mailbox answer. The Admin choice stays hidden | M |
| 2 | The calendar side of #52, cherry-picked and fixed: `organizerOf` reads the account-address getter, a team's stamp on the organizer line, a member's own copy of her team's event, Copy emails on a team line | M |
| 3 | The owner id on mail events, the relay to members per batch and the "account changed" event, the unread counts; the URL, `MailAccountProvider`, the hooks and the switcher; **the Admin choice** | M–L |
| 4 | `verifyMailLogin`, the folder in the verify answer, `kickImap` over a member's team mailboxes, `kickAddress`, the `afterRemoveTeamMember` hook | S–M |

Each step carries its docs, help-center articles, changelog entry and `docker/test-mail-hardening.sh` cases. The Admin choice ships with the switcher, so no admin can turn on a mailbox before members have a screen to read it. All four steps ship in one release, so a team's event never keeps a member as its organizer for want of step 2, and no team switched to a mailbox loses the members who read it only on their phones. From [#52](https://github.com/eigen-is/eigen/pull/52), step 1 takes delivery asking `addressOwner`, and step 2 the calendar side. Its copy-mode address that lists itself and its delivery branch that acts on a calendar part and stores nothing are dropped. More than one address for a team mailbox, and personal aliases, come after this.

The one item that needed the owner's yes is the `mailbox` column (given 13 December 2026). No route and no package is added. The verify answer gains a field, so the API and Dovecot images update together.

## Testing

- A message to a team mailbox's address lands once, in the team's mailbox, and in no member's own inbox. A message to a copy-to-members address lands in each member's inbox and opens no team Home.
- A team mailbox organizes an event as its own address, and a guest's REPLY lands in the mailbox and updates the team's event. A copy-mode team leaves the event to the member who adds guests.
- `PUT /team/:ownerId/address` refuses Internal only on a mailbox. A delivery to a team Home without a mailbox answers 404, and `eigen-deliver` bounces it.
- A member reads and answers in the team's mailbox. The answer goes out from the team's address and files in the team's Sent, and another member sees the message read and the answer in Sent.
- A non-member, a guest, an org admin outside the team and a member who just left get 403 on every mail route for the team's owner id, and the leaver's stream stops carrying the team's events.
- A new team mailbox has no welcome mail, and a delivery to it raises no notification and doesn't fail.
- Turning a mailbox off and on again keeps its mail, and the hidden mail still counts toward the team's storage. Switching it to copies keeps the address, and the next message goes to the members.
- A REQUEST to a team mailbox files nothing in the team's calendar, and its card offers no Calendar link.
- Mark all read on a large team mailbox with several members online sends each member's Home one event.
- `docker/test-mail-hardening.sh`: a member logs in to IMAP as the team's address with their app password and submits as the team; after they leave, are deactivated or delete that app password, the login is refused and their open session is cut; two mail apps and the web app write one team mailbox at once.
