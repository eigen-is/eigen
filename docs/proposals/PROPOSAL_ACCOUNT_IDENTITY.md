# Identity: how Eigen names people

**Status:** ruled from 27 to 30 November 2026, and built on `develop` since 30 November 2026, all but the eigen.is scripts ([5.5](#55-eigenis)). [Section 9](#9-the-owners-rulings) lists the rulings. Raised in [issue #16](https://github.com/eigen-is/eigen/issues/16). Related: [PROPOSAL_SSO.md](PROPOSAL_SSO.md), [ACL.md](../ACL.md), [STORAGE.md](../STORAGE.md), [CALENDAR.md](../CALENDAR.md), [SERVER-SETTINGS.md](../SERVER-SETTINGS.md).

The document has two parts. **Part A** is the identity change, the work for 0.5.0. **Part B** shows what can be built on top later. Part B is not part of the 0.5.0 work.

## In short

- A member is a **permanent id**. The address (anna@acme.com) is only a **property** of that member. It can change.
- Where Eigen stores "this person", it stores one string, the **reference**: the member's id, `team_<id>` for a team, or a plain email address for an outside person (a guest).
- **Members and guests never mix.** A member's address is always on a member domain. In 0.5.0 that is the server's mail domain. Every other address is a guest address. A guest never becomes a member.
- **A member's address is never used to say who someone is.** The browser sends references too. An address is translated to an id only where one comes in from outside: typed by hand, or written by a phone or a mail. A new account with an old address gets a new id, so it inherits nothing.
- A deleted member's name is kept in **one list on the server**, the former members. No file keeps its own list of names.
- **0.5.0 is a normal breaking update.** During the update every Home is converted once, with the accounts as they are at that moment. Every calendar is emptied and every sheet is deleted. Chat, comment and Stickies data from before 0.5.0 keep their addresses, except on eigen.is, where scripts run by hand convert them. A rollback after the update and a restore of an older backup are not supported.
- SSO comes after the identity change.

# Part A: the identity change (0.5.0)

## 1. The problems today

This section describes Eigen before 0.5.0. Eigen writes the address on a share, a chat message, a comment and an assignment. To check access it asks: "is this person's address on the list?" That is only right while one address is always one person.

- **Old Anna, new Anna.** Anna leaves Acme and her account is deleted. A year later a new Anna gets anna@acme.com. Eigen cannot tell them apart.
- **Sara.** Sara's address changes from sara.devries@ to sara.bakker@. Everything stored under the old address no longer points to her. (No Eigen screen can do this today. better-auth's `/admin/update-user` can.)
- **SSO makes it common.** With SSO an account is made at the first sign-in, with nobody watching. Companies reuse addresses.

What new Anna gets today:

| Where | What goes wrong today | Harm |
|---|---|---|
| Files, folders and calendars shared with old Anna | She can open them by link (`aclGrants` compares only the address). In some cases Eigen also puts them in her "Shared with me", for example when the owner changes the sharing later. | Real |
| A share made before her account existed | It waits for whoever gets the address first (`reconcileShares` runs when an account is created). | Real |
| Team chats (she joins the default team on day one) | Old Anna's messages are "hers". She can edit and delete them (`ChatRoom.editMessage`, `deleteMessage`). | Real |
| Whispers (private messages inside a chat) | She reads what old Anna sent and got (`ChatRoom.getMessagesForUser`). | Real |
| Bob clicks "Start chat" with Anna | Eigen opens Bob's old private chat with old Anna (`findChatsByMembers`). | Real |
| Notifications and "Email collaborators" | She gets text from chats where old Anna once posted. | Real |
| Comments and assignments | Old Anna's open assignments show as hers. | Misleading |
| Calendar events where old Anna was a guest | At sign-up she gets every invitation that waited for the address (`reconcileShares`), and at the organizer's next edit the event lands in her calendar (`propagateInvitation`). | Real |
| Names and photos on old content | Old messages, notifications and history rows show new Anna's name and photo (`getPublicInfo` looks up by address). | Misleading |
| SSO, when old Anna's account was never deleted | A new person with the same address can be linked to old Anna's whole account. | Real, the biggest |
| Mail to anna@acme.com | Goes to new Anna. | Correct. A mailbox is an address. |

## 2. The new system

### 2.1 The idea: a person is an id, an address is a property

This is how Bluesky does it. Slack and Google Workspace do the same.

| | Bluesky | Eigen |
|---|---|---|
| The permanent id | DID (`did:plc:ewvi…`) | the better-auth `user.id`, such as `7OEwianTfhULu6iG8wQz4G2dO5G2w0B4` |
| The changeable name | handle (`@anna.bsky.social`) | address (anna@acme.com) |
| What data stores | the DID | the id |
| Where the name becomes an id | when you type a handle | at the border |
| Does the id contain a domain? | No | No. So a domain move breaks nothing. |

**The id we already have is the person id.** It is 32 random letters and digits, made by better-auth (`generateId`). It is already the Home folder name, the `:ownerId` in every route and the key of sessions, teams and app passwords. So there is no rename and no prefix. A prefix would break `parseOwnerId` and every Home path, for nothing.

**One rule: references everywhere, also on the way in.** A picker hands the browser a reference, and the browser sends that. A name or an address is only something a screen shows, through one lookup by reference ([2.7](#27-former-members-and-how-a-person-is-shown)).

### 2.2 The reference

A reference is one short string that names who is meant. It is the only way Eigen stores a person: in a share, a message, a comment, an assignment, a mention, a history row and a notification.

| Kind | Form | Example |
|---|---|---|
| email | a valid address, lower case | `jan@other.org` |
| team | `team_` + 32 letters and digits | `team_Qk3…` |
| org | `org_` + 32 letters and digits (only as the owner of a Home) | `org_9fB…` |
| person | 32 letters and digits | `7OEwianTfhULu6iG8wQz4G2dO5G2w0B4` |

- **One parser, `parseReference` in `packages/lib/src/types/owner.ts`**, so the server and the browser use the same one. It gives one of four kinds: `person`, `team`, `org` or `email`. It asks first whether the value is a valid address, because `team_lead@other.org` is one. An address is a reference only in lower case, with no space around it. Everything else goes to `parseOwnerId` in the same file, which stays the parser for the owner of a Home.
- **An owner is always an id.** `parseOwnerId` refuses an address and the old form `external_<email>`, so neither names a Home.
- **The old form `external_<email>` is no reference.** `parseReference` refuses it, and the product does not read or write it.
- **A person id and a team id are case-sensitive** and never lowercased.
- **The reference has a type of its own**, `Reference`, so code cannot pass a plain address where a reference is expected. Only `parseReference` makes one. (Not `Ref`, which is React's.)
- **Two questions, one answer each.** The first asks whether the caller is that reference, or a member of it. `isReference` in `packages/lib/src/types/drive-access.ts` answers it, beside `aclGrants`, so the browser asks it the same way. The second asks which accounts are behind the reference now. `resolveReference` in `apps/api/src/lib/user/references.ts` answers it, and a deleted person gives none. That server module also holds the checks and the border.
- **One function turns the acting user into a reference**: a member's id, a guest's address. It is `referenceOf` in `owner.ts`, `referenceOfUser` on the server and `useMyReference` in the browser. Every writer of an author, an actor, a creator or a resolver calls it. Each such writer has a test with a guest.
- **A guest's id is never stored as a reference.** A guest also has an account id while their account exists, and it looks like a member's id. The format cannot enforce the rule, only the server can, where a reference comes in. So each such place has a test for it. `path_watchers.userId` cannot hold a guest's id: the one route that writes it refuses a guest (`requireNonGuest` in `routes/drive-sharing.ts`).

Which kind is allowed where:

| Place | person | team | email |
|---|---|---|---|
| Drive share | yes | yes | yes |
| Calendar share | yes | yes | no |
| Chat author, whisper target, comment author, card or column creator, assignee | yes | no | yes |
| The actor of a history row or a notification | yes | no | yes |
| Mention token | yes | later | yes |
| Calendar attendee and organizer (the id stamp) | yes | no | no stamp |
| Owner of a Home (`:ownerId`), which may also be `org_` | yes | yes | never |

### 2.3 What the server checks

- **A person id that is added must belong to a member who exists now**, never to a guest and never to a former member. Only a person who is added is checked this way.
- **A reference that points at something already there must be the one stored there, and is kept as it is**, a former member included: an entry in a share list, the shares a calendar save sends back, a guest already on an event, a token already in a message, the person who sent an access request. So removing a share or changing its rights takes the stored reference, never an address that is looked up again. Without this nobody could rename a calendar that is shared with a deleted member, or edit a message that mentions one.
- **An email on a member domain is never stored as it is**, with two exceptions ([2.4](#24-members-and-guests)).
- **An id from the browser is always checked and never trusted.** It grants nothing by itself: a sharer may share with any member anyway.
- **One field takes a reference or a typed address.** A value with `@` goes through the border ([2.5](#25-the-border)). A value without `@` must be a reference that passes the check. The browser sends the picker's reference when it has one. So no request shape has to change.
- **The lists that feed pickers answer references.** The people who can reach a path are `EffectiveMember`, `{ ref, read, write }`, with no address. So a reader of a path never gets the addresses of everyone else who reaches it. The members of my teams are `MyTeam.members`, `{ ref, email, name }`: the server fills in each teammate's current address. The members of a chat are `RoomMember`, which the browser builds from the readers of the chat and the lookup. Every other name, photo and address comes from the lookup.

### 2.4 Members and guests

A **member** is a person with a password or an SSO login. A **guest** is an outside person who signs in with a code sent by mail. One rule keeps them apart for good:

**Member domains and guest addresses never overlap.**

- **One function answers "is this address on a member domain?"**, and every identity question calls it. It is `isMemberDomainAddress` in `apps/api/src/lib/config/server-config.ts`, and it is synchronous. In 0.5.0 it answers for the server's mail domain (acme.com), so for now it returns `isInternalAddress`. With SSO the same function also answers yes for each domain on `memberDomains`, a list in `config.json` that only grows ([section 6](#6-sso-how-it-fits)).
- **Mail asks its own questions, in the same file.** `isInternalAddress` says which recipients this server delivers to (`lib/mail/mail-domain.ts`). It says who sends as themselves (`sendsAsThemselves` in `lib/mailer/mailer.ts`). It says whether a mail link carries the recipient's address (`buildAttachmentUrl` in `lib/mailer/mail-template.ts`). These callers stay on `isInternalAddress`, because this server does not deliver mail to an SSO provider's domain. `isHostedAddress` says whether this server keeps the address's mailbox: the mail app is on and the address is on the mail domain. `isRoleAddress` says whether an address is a role mailbox on the mail domain, for mail (`lib/mail/mail.ts`) and for identity.
- **A member's address is always on a member domain.** The screens build `username@mailDomain` (setup, the Admin app and the waitlist), and the server checks it. `user.create.before` in `lib/auth/auth.ts` refuses an address off the member domain, and a role address. Guest creation does not pass the create hook, so every account the hook sees is a member.
- **An address does not change.** `user.update.before` refuses an update whose `email` no account holds, because the hook is not told whose row changes. An update that changes only the name or the photo has no `email`, so a guest who changes their name passes. The admin role has no `set-email` right.
- **Every other address is a guest address.** A guest can never have an address on a member domain. `requestOtp` in `lib/auth/guest-auth.ts` refuses a sign-in code for an address on a member domain (SERVER-SETTINGS.md).
- **So a guest never becomes a member, and a stored email never turns into an id.** There is nothing to rewrite, ever.

The code already refuses to turn a guest account into a member (`/admin/set-role` and `/admin/update-user` in `auth.ts`). That alone does not hold, because the guest account is temporary: the cleanup deletes it and the stored address stays. Only the domain rule makes the promise true.

What the server does with an address that comes in:

1. **On a member domain:** look up the member. Found: store the id. Not found: refuse. It is never stored as an email, and nothing waits for a future account. The message tells the user what to do: "No account with this address yet. Ask an admin to create it, or share with a team."
2. **A role address** (`postmaster`, `abuse`, `noreply`) is refused with a sentence of its own (`roleAddress`). An admin cannot create such an account, so "Ask an admin to create it" is wrong there.
3. **Outside:** store the email. A stored email is a guest, always. It never matches a member and never shows a member's name or photo. So an email reference matches only a guest caller, never by comparing addresses alone.

Eigen cannot refuse an attendee line that a phone wrote, or a mail recipient. There an address on a member domain with no member gets no stamp and no access. Whether it gets mail depends on where the mail lives ([4.3](#43-who-counts-as-nobody)). On a server that hosts its own mail, Eigen never mails such an address. The web guest field refuses it with "No account with this address yet. Ask an admin to create it." (`noAccountYetGuest`), and a role address with `roleAddress`. On a server whose mail lives elsewhere, it gets the invitation by mail, as an outsider does.

Two exceptions store an own-domain address as it is. An invitation that came by mail from an own-domain address stays an invitation from outside ([4.4](#44-the-organizer-and-invitations-by-mail)). And chat, comment and Stickies data written before 0.5.0 keep the addresses they hold ([3.6](#36-data-from-before-050)). Such an address belongs to nobody. It never takes a name from a contact card or from today's holder, so old Anna's messages never show new Anna's name. It shows the name its own place gives, such as a mail header or a `CN`, else the plain address. A stored own-domain address gives no address to mail, because that mail reaches today's holder. Only an address the caller holds itself, such as a mail header's, gives one ([2.7](#27-former-members-and-how-a-person-is-shown)).

A guest still has a user row while they are active. It is only a way to sign in, and the cleanup deletes it after a long absence.

### 2.5 The border

The border is where an address comes in from outside. There it is translated, once, by the rule of [2.4](#24-members-and-guests):

- an address a person types by hand in the share dialog;
- a calendar save from a phone, and an incoming calendar reply ([section 4](#4-calendar));
- mail that gives its recipients access: the composer's access check and `grantAccessForReferences` in `lib/mail/access-grants.ts`, which both go through `Drive.checkAccessForEmails`.

**Mail keeps taking addresses**, because the recipients of a mail are addresses. Each recipient is translated: a member's address becomes the id, an outside address stays an email, and an own-domain address with no member gets no grant and shows in the composer as "no account". A signed-in member can learn this way whether an own-domain address has an account. The refusal text of the share dialog tells the same.

A whisper or emote target that someone types is not a border on the server. The message box turns it into a pick ([3.3](#33-the-message-box)), and the server takes only a reference.

### 2.6 What a Home stores

A Home is one owner's private data folder. Shares, history and notifications live there.

- **Drive shares** (`paths.acl` in `metadata.db`) name their person by a reference in `id`: `{ id: "7OEw…", read, write }` for Anna, `{ id: "jan@other.org", … }` for Jan. Calendar shares follow the same rule ([4.1](#41-shares)).
- **Adding takes a reference or a typed address. Removing a share and changing its rights take the stored reference.** The merge of a change is one function, `mergeACLDelta` in `lib/drive/acl.ts`. A remove compares exactly with the stored entries, and removing an entry that is not there does nothing. So removing "Anna Jansen (deleted)" by her stored id never touches new Anna's entry. A typed address of a member who is already listed is refused ("This person already has access"), unless the same change removes that entry.
- **A share whose person was deleted** shows as "Anna Jansen (deleted)", with a remove button. The name comes from the list of former members ([2.7](#27-former-members-and-how-a-person-is-shown)).
- **"Copy emails"** in the share dialog turns each reference into today's address through the signed-in lookup.
- **History** (`file_events`) and **notifications** each store one field, `actor`, a reference. History has no `actorUserId` or `actorEmail`, and a notification has no `actorEmail`. A team is never an actor: a share notification from a team stores no actor and keeps the team's name in its title.
- **A history row's details name people too**: who was added to or removed from a share (`acl-changed`) and who was assigned (`assigned`). These hold references. The browser decides "you" by comparing references, not addresses (`describeFileEvent`).
- **A notification's tag names a person in two cases**: the requester of an access request (`accessRequestTag`) and a mention (`chatMentionTag`). Both hold a reference.
- **A notification's stored text keeps the name it was written with**, as its title does. The server writes the name at that moment, for a person id too.
- **No mail and no bell for a reference whose account is gone.**
- **An access request remembers the requester's reference.** Opening it fills the share dialog with that reference (`shareRef=` in `resolve-link.ts`). An old request from a deleted Anna names her id, so the dialog shows "Anna Jansen (deleted)" and the share is refused. An address in its place would hand the file to the new holder of her address.
- **Accepted: an old access request can keep an address.** A request from a member deleted before 0.5.0 keeps the address at the end of its tag. The update finds nobody who holds it. If a new account gets that address and the owner opens the old request and saves the share dialog, the new account gets the share. Only the owner's own Save shares, and the dialog shows the plain address first ([NOTIFICATION-CENTER.md](../NOTIFICATION-CENTER.md)).
- **The share registry** (`eigen.db`) lists who shares with each guest address and each team. It fills "Shared with me", lets a guest sign in when sign-up is closed (`requestOtp`), and tells the mail composer's access check whether a guest still needs letting in (`needsGuestAdmission`). Every share with an email or a team writes a row, and a share with a person never does (`propagateSharedPathChange` in `lib/drive/acl-propagation.ts`). So a guest who is cleaned up and comes back finds every share made while her account existed. The registry takes only an email or `team_<id>`, and lowercases only an address.
- **Nothing waits for an account.** No share and no calendar invitation waits for an address. When a member is deleted, nothing removes registry rows by their address, because a member's address has no rows ([4.3](#43-who-counts-as-nobody)).

### 2.7 Former members and how a person is shown

**One list of former members, on the server.** When a member is deleted, the server keeps one small row in `users3.db`: the id, the name, the last address and the date. It is written in the `user.delete.after` hook in `auth.ts`, for a member only, so a delete that fails leaves no row.

- It is not the account. It cannot sign in, and it does not reserve the address, so a new Anna can get anna@acme.com.
- A guest never gets a row. A guest is an address.
- A restore that brings a member back under the same id removes their row. A restore of one Home puts the user row back with a plain insert, past every hook (`restoreAuthRows`). So that function removes the row itself, and runs the member-domain check itself.
- 0.5.0 has no way to remove a row. Forgetting a person is later work ([ROADMAP.md](../ROADMAP.md)): it must remove the row and reach the text that was written with the name in it, a notification's title, the search text, and the `CN=` on a calendar line. Without the row every lookup answers "Deleted account".
- A member deleted before 0.5.0 has no row. Their name is already gone.

**A member's address is never used to say who someone is.** It is not sent in a request, not stored, and not the question of a lookup. It still travels as something to show, to someone who is signed in: under a name in the share dialog, in the mail app, and in an invitation to an outside calendar program. The browser asks by reference and gets the address back as a property, like the name and the photo.

**Showing a person is one lookup, by reference.** The browser has one hook, `usePerson(ref, { name, avatar, email })` in `packages/lib/src/core/public/hooks/use-person.ts`, and `usePeople` for many at once. The second argument is what the caller holds itself, such as a mail header or a contact card. One function, `shownPerson`, decides what shows. Its cache key is `publicUserKeys.person`, by reference and by whether the viewer is signed in. Every person row uses one component, `UserItem`, and its siblings `UserAvatar`, `UserNameCard` and `OwnerInfoPopover`. Each takes a `reference` plus the `name`, `avatar` and `email` the caller holds. The color behind a missing photo is made from the id.

| The reference is | Shown as |
|---|---|
| the id of a member | today's name and photo |
| the id of a former member | "Anna Jansen (deleted)" |
| an id nobody knows | "Deleted account" |
| an outside email | the name on the viewer's own contact card for it, else the name the caller holds, else the address. The photo the caller holds, else the generic picture. |
| an own-domain email ([2.4](#24-members-and-guests)) | the name the caller holds, such as a mail header's or a `CN`, else the plain address. Never a card's name, never today's holder. |
| a team | the team's name |

**The lookup is two routes.** Neither takes an address as the question.

| Route | Who | Question | Answer |
|---|---|---|---|
| `POST /p/users` and `GET /p/avatar/:id`, public | anyone, a visitor on a public link included | the id of a current member or a team | the name and the photo, as a `Person` with no address. Anyone else, a guest's account id included, gets no name and a plain picture with a color made from the id. |
| `POST /users/lookup` in `routes/users.ts`, signed in | a member or a guest | a reference | `Person`. A member: the name, photo and address. A former member: the name. A team: the name and photo. An address: itself, and whether it is on a member domain. |

- `routes/users.ts` acts on no Home, so it is on the `OWNER_ID_EXEMPT` list in `scripts/check-standards.ts`.
- No route answers "who has this address?". That lookup is what puts new Anna's photo on old content.
- A former member's last address is never sent to a browser. The server reads it in one place: `getFormerMemberIdByEmail` in `lib/user/user.ts`, which stamps an address a deleted member held on a calendar line ([4.3](#43-who-counts-as-nobody)).
- A visitor sees "Deleted account" for a former member.
- A visitor on a public link reaches only what the link opens. Chat and comment threads need a sign-in. But the visitor receives the document's own content, which holds the `creator` of each card and column. So a visitor receives the address of a guest who made a card or a column. Hiding it is later work ([ROADMAP.md](../ROADMAP.md)).
- **Mail names a member sender only by the server's word.** `messageGet` in `lib/mail/mail.ts` adds `senderRef` to a message in one case. The From address is a member's today, and the message arrived (`receivedAt`) on or after that member's account was created. The reader then shows that member by reference, with their photo. Old mail from a deleted member never shows the next holder of the address. Any other sender shows as an address: the name on the reader's contact card for it, else the name in the From line. A mail notification names its sender from the From line, so it has no actor.
- **Accepted:** a forged From on the own domain shows the member, as the From line itself does. A message the user imports or appends over IMAP brings its own arrival time ([MAIL.md](../MAIL.md)).

### 2.8 Contacts

An address a user puts on a contact card is **never an identity**. That includes extra addresses on your own card. A card names only an outside email reference, and only to show a name (`findContactByEmail` in `packages/lib/src/types/contact.ts`). A member is shown by the lookup, never by a card. The user's own card, the one with a self-link, is never matched. So boss@acme.com on your own card never shows the boss under your name.

One server rule reads a card's address, and it stays: `claimsSelf` takes a new card that a device writes to the owner's own book with the owner's own address and no `X-EIGEN-ID` as the owner's own card. It compares the owner's own address within the owner's own book, so it says nothing about anyone else.

### 2.9 Guests, teams and role addresses

- **Guest (Carol, Jan):** a stored email everywhere. The cleanup may delete the user row. When the guest returns, the same address matches again. Nothing is ever rewritten.
- **Team:** `team_<id>`.
- **Role addresses** (`postmaster`, `abuse`, `noreply`): for mail delivery only. Refused as a share target, with their own sentence.

### 2.10 How each problem is solved

- **Old Anna, new Anna.** Bob shared a folder with old Anna: the entry says `id A`. Old Anna is deleted. New Anna gets anna@acme.com and `id B`. She matches nothing, and nothing is delivered to her. In team chats, old Anna's messages and whispers say `id A`: new Anna cannot read the whispers or edit the messages. They show "Anna Jansen (deleted)" from the list of former members. If Bob now types anna@acme.com in the share dialog, the border gives `id B`. That entry is right too.
- **Sara.** Her address changes. Her id does not. Shares, messages, assignments and invitations to her still point to her. Her own calendar events stay hers too, because the organizer line carries her id. **Four things still break**, so changing an address stays future work and is refused until then ([section 9](#9-the-owners-rulings)):
  - The mail and calendar apps on her phone sign in with the address.
  - Stored organizer and attendee lines still show the old address.
  - A copied line keeps its stamp only for today's holder of its address, or a deleted member who held it (`acceptStamp` in `lib/user/references.ts`). So a split or a move of an event that names Sara by her old address loses her stamp, or is refused.
  - Mail names a member sender for mail that arrived on or after the account's creation ([2.7](#27-former-members-and-how-a-person-is-shown)). It does not compare with the day the member got the address. Accepted, because no route changes an address in 0.5.0.
- **Jan the outsider.** Bob shares with jan@other.org. It is an outside address, so the entry is the address. Jan signs in with a mailed code and gets in. He is a guest, and stays one. If Acme hires Jan, he gets jan@acme.com: a new member with a new id. Nothing moves over from his guest time. Bob shares with him again.
- **Bob wants to share with a colleague who has no account yet.** The share dialog says "No account with this address yet. Ask an admin to create it, or share with a team." An admin creates the account, and from that moment Bob can share. A share with a team reaches every new member the moment they join.
- **Carol the guest.** Carol is cleaned up after months and comes back. Same address, same shares, same authorship. Every share with her address has its registry row, so "Shared with me" lists them all.
- **Bob adds people over the years.** His list holds `id A` (2025) and `id C` (2027). No dates are needed, because an id is never reused.
- **Calendar.** Bob's event has old Anna stamped with `id A`. When he edits it, or moves one occurrence, the stamp stays, and nothing goes to new Anna, no mail either. His guest list on the web shows "Anna Jansen (deleted)", so he knows to remove her.
- **An old access request.** Old Anna asked Bob for access before she left. Bob opens the notification a year later. It names `id A`, the dialog shows "Anna Jansen (deleted)", and nothing can be shared.
- **An access request from before 0.5.0.** A member deleted before the update has no id the update can find, so the request keeps her address. If new Anna gets that address and Bob saves the share dialog from the old request, new Anna gets the share. This is accepted: only Bob's own Save shares, and the dialog shows the plain address ([2.6](#26-what-a-home-stores)).
- **Bob removes old Anna from a share.** The browser sends the stored `id A`. New Anna's own entry, `id B`, is not touched.

What is **not** solved: mail to a reused address reaches the new holder (correct). A guest's mailbox that changes hands gives the new holder what was shared with it: for a guest the address is the person.

## 3. Chat, mentions, comments and Stickies

A container is a file that can travel, with its own small database: a document, a chat. A comment thread is a chat too, with its own stored versions. This chapter describes data written by 0.5.0. [3.6](#36-data-from-before-050) describes data written before it.

### 3.1 Authors, whisper targets and emote targets

- **The author of a message is a reference.** Editing and deleting a message compare the caller with it (`ChatRoom.editMessage`, `deleteMessage`).
- **A whisper's target is a reference**, and who reads a whisper is decided by references (`getMessagesForUser`). The target must be in the chat.
- **"In the chat" means read access.** A share can grant write without read. Such a person cannot read the chat, so no message names them and nothing tells them anything (`peopleInChat` in `lib/chat/chat.ts`).
- **A built-in emote stores `$key:<reference>`.** The target decides who reads "you".
- **An emote has a person or nothing after it.** A bare `/wave` is allowed and has no target. An emote with free text, such as `/wave everyone`, is refused.
- **The server takes only a reference as the target** of a whisper or an emote, never an address. `validateCommand` in `packages/lib/src/validation/command.ts` reads the target as one token, on the server and in the browser.
- **A whisper or an emote cannot be edited.** Only a plain message can, and the server answers 400 for any other type. The message menu has no Edit for one.
- **The server writes its own sentences with tokens**: the "whispers to" line and an emote. The browser shows them like any message, so the server needs no second name lookup.
- **The emote sentence is built in one place**, `emoteSentence` in `packages/lib/src/core/chat/format-preview.ts`, for the server and the browser.

### 3.2 The mention token

A mention is a token the picker inserts: `<@7OEw…>` for a member, `<@jan@other.org>` for a guest. An address in the text is never a mention.

- **A sent mention reads "@Name"**, with today's name, as in Slack. Copied as plain text it gives "@Anna Jansen". A name that is not looked up yet reads "@someone".
- **A token's address has no `<`, `>` or space.** `EMAIL_REGEX` accepts `<` and `>` inside an address, so a guest token would otherwise have two readings. The token grammar refuses them.
- **An address in a message is plain text**, when it is shown and when it is opened for editing, and notifies nobody.
- **The server checks every new token when a message is saved.** The token comes from the browser, so the server confirms that the id is a member who can read the chat, and refuses a guest's id. The check covers every way in: a typed command, an emote sent as `type: 'emote'`, a whisper sent as `type: 'whisper'`, and an edit (`editMessage`). On an edit only the tokens that are new to the message are checked. A token already in the message must equal the stored one and is kept as it is, a former member included. So a message that mentions old Anna can still be edited. An edit notifies nobody.
- Tokens are read before the text formatting, so `<…>` is not taken for a link or a tag.
- **One module finds tokens**, cuts text on a token's edge and turns a token into plain text: `packages/lib/src/validation/mention-token.ts`. No reader of message text uses an address pattern, which reads `<@jan@other.org>` as `jan@other.org>`.

### 3.3 The message box

A plain text field cannot show a pill, and nobody wants to see `<@7OEw…>` while typing. So the box is a rich input:

- **A small editor of its own**, `MessageEditor` in `packages/ui/src/components/chat/message-editor.tsx`, built from the same TipTap parts as `LightEditor`. It has three things only: text, line breaks and a mention pill. It is not `LightEditor` itself, which writes HTML, has a toolbar and has six other users. No new package.
- **The pill is a TipTap node of its own** (`mention-pill.tsx`), in a module only this editor imports. So TipTap does not land in every app's first load, and `LightEditor` can take the pill later. The pill is one unit: Backspace removes it whole. It reads "@Name", as a sent mention does.
- **The `@` picker opens wherever the caret is.** Type `@` and part of a name or an address. Tab or Enter then picks a person from the chat's members. The pill lands at the caret.
- **The target of a whisper or an emote is always a pill.** A typed full address becomes a pill, on the space after it or at the latest on Enter, by matching it against the people in this chat. With no match the box refuses, keeps the text and says why: "X is not in this chat. Pick a person from the list."
- **A sent message is edited in place, in the same box.** ArrowUp in an empty box opens your last message for editing (`use-chat-editing.ts`). Esc cancels the edit.
- **A reply in a comment thread uses the same box** (`comment-thread.tsx` renders `ChatMessageInput` and `ChatMessageList`).
- Return on a phone sends. Undo after a send does nothing.
- The stored message stays plain text with tokens.
- **A card's description is not part of this.** It is edited in `LightEditor` (`CardForm`) and stored as HTML. A mention there is later work ([ROADMAP.md](../ROADMAP.md)).

### 3.4 Every reader of message text

Every reader of message text reads tokens, and none of them reads an address in the text as a person:

| Reader | What changes |
|---|---|
| The notification text (`ChatRoom`, the first 100 characters of a message) and the `commented` preview of a history row (the server cuts 80) | One shared cut function. It cuts on a token's edge, never through one, and counts a token as ten characters. |
| `formatChatPreview` and the `commented` preview in the browser | They show the name for a token. |
| `emoteSentence` | It builds the sentence from the author's reference, with a looked-up name. |
| The "whispers to" sentence `getMessagesForUser` writes | It names the target from its reference. |
| `searchableMessageText` in `lib/chat/search-text.ts`, for the comment index and the Drive search text of a chat | It indexes the name for a token, so a search for "Anna" finds mentions of her. Chat search matches names only, the text the chat shows: a search for a member's address does not find their messages. |
| `searchComments` | It names the last author by reference (`lastAuthor`). |
| `comments.recentText` | Derived text, built with the name for each reference. |

A token counts as ten characters because a member token is 35 characters long, so three mentions would fill a notification of 100 with nothing a person reads. The server cannot count the shown characters without looking up names, and a fixed weight needs no lookup.

### 3.5 Comments, assignments and cards

- **`comments.db`**, one per document, stores references: `resolvedBy`, the last author and the `assignee`.
- **`comments.createdBy` is dropped.** The server writes it when a card's thread is created (`seedCommentRow`) and when a message is posted (`ChatRoom.postMessage`, through `ensureComment`), and nothing reads it.
- **`comment_mentions` is dropped too, with its writer.** Nothing read it.
- **The board's filters compare references**, not addresses (`matchesCommentFilter`). So "assigned to me" means the assignee is my reference.
- **A card's creator.** A card is a task on a Stickies board and a comment in every other document. Its `creator` lives inside the collaborative document, and the browser writes it. It stores a reference and is only shown (`CreatedByMeta`). The server decides nothing with it. The same holds for the `creator` on a Stickies column, which nothing reads yet. A stored `creator` that is no reference reads as no creator.
- **No container keeps a list of names.** A member's name is looked up by id. A deleted member's name comes from the server's list of former members.
- **This reverses the old rule in [STORAGE.md](../STORAGE.md)** that a container names users by email. A container names a member by id, the names come from the server, and an export carries the names with it ([Part B](#b3-noted-during-the-rulings)).

### 3.6 Data from before 0.5.0

On every install but eigen.is, chat, comment and Stickies data written before 0.5.0 keep their addresses: message authors, whisper targets, emote targets, the text of messages, the fields of `comments.db` and the card and column `creator` values. They read as if outside guests wrote them. This needs no compatibility code: an address is a valid reference of the kind email ([2.2](#22-the-reference)).

What that means in use:

- **A member cannot edit or delete their own old messages.** The author is an address, and a member never matches an email.
- **An old whisper to or from a member is read by nobody.** For the same reason.
- **An old emote's "you" is gone.** The target is an address, and no member reads it as "you".
- **An old open assignment leaves "assigned to me".** The assignee is an address, not the member's reference.
- **A leftover own-domain address shows as the plain address**, never as today's holder ([2.4](#24-members-and-guests)). So old Anna's messages never show new Anna's name.
- **An old mention is the plain address** it named, and notifies nobody.
- **An old card `creator` is lower case.** better-auth and the guest route lowercase every stored address, so a `creator` in upper case, which `parseReference` refuses, comes only from hand-edited data.
- **A guest's own old data works as before.** An outside address is a guest, and the guest still matches it.
- **Old derived text keeps what it says**: the search text, the `commented` preview, `comments.recentText` and the notification texts.

On eigen.is these fields are converted by hand after its update ([5.5](#55-eigenis)).

## 4. Calendar

**Calendars start empty at 0.5.0.** The update empties every calendar ([5.3](#53-what-the-update-deletes)), so no event from before 0.5.0 is kept, rewritten or stamped. Everything below is about events written by 0.5.0.

### 4.1 Shares

- A calendar share names its person by a reference in `targetId`, with the same rules as a Drive share ([2.6](#26-what-a-home-stores)).
- **A calendar share with an outside address is refused**, with its own sentence. A guest has no calendar, so such a share could never be used.
- The calendar's settings dialog sends the whole `shares` list with every save, a rename included. The route replaces the whole list. A share that is already on the list must equal the stored one and is kept as it is, a former member included. Only a share that is added is checked ([2.3](#23-what-the-server-checks)). So Bob can rename a calendar that is still shared with old Anna.

### 4.2 The stamp on attendee and organizer lines

- **The line stays `ATTENDEE:mailto:anna@acme.com`.** When an address is **added** to an event and a member holds it, the server adds a stamp to that line: the parameter `X-EIGEN-USER=<id>`. A stamp is an `X-EIGEN-*` fact that only the server can write. A server that adds a parameter to an attendee line is normal in the calendar standard (`SCHEDULE-STATUS`). Eigen's other stamps, such as `X-EIGEN-ORGANIZER-USER` on a guest's copy of an invitation, are whole lines.
- **The organizer line gets the same stamp.** On a team event, the organizer's stamp is the member who wrote the line. The team rule, Eigen's organizer stamp on the event (`X-EIGEN-ORGANIZER-EVENT`), stays.
- **A stamp is kept, never looked up again.** `restampResource` strips every Eigen line and parameter a client sends and copies the stored ones back. So an address that is already on the stored event keeps its stamp, and a guest already on the event is kept as it is, a former member included. Only a newly added address is looked up, so Bob's next edit never stamps new Anna.
- **A client can send a stamp for an added address.** If it names a live or former holder of the line's address, it is kept (`acceptStamp` in `lib/user/references.ts`). A split or a move copies an event's people into a new resource, so the copy keeps old Anna's stamp. On a web save a picked person that fails this check is refused (in `lib/calendar/event-input.ts`, "This person no longer has this address"). On a CalDAV save the address is looked up instead. A phone that strips the stamp on a move to another calendar loses it, and the address is looked up again. That case is a ROADMAP row.
- **Picking a person replaces a dead stamp.** When the web form sends a picked person for an address whose stored stamp names a deleted account, the picked one replaces the stamp, in one save. So Bob can pick new Anna for anna@acme.com where old Anna's stamp was. An address that comes in bare, from a phone, still inherits the stored stamp.
- **A stamp belongs to the address in the whole event, not to one occurrence.** `restampResource` matches stored stamps per occurrence. When Bob moves one occurrence of a repeating event, that occurrence is a new block with no stored stamps. So an attendee's stamp is inherited by address from any block of the stored event, and only an address the stored event does not have at all is looked up.
- **One function inherits a stamp, and every writer of an attendee or organizer line calls it.** Those lines have more writers than `restampResource` and `patchAttendees` (the web form's save): `buildVEvent` (a new event, an override, a filed copy), `followMaster`, `keepOrganizers` and `patchVEvent`, which writes the organizer line itself (a web edit, and the organizer's claim of an event in `lib/calendar/invitations.ts`). An override built from rows would otherwise lose the stamp.
- **A CalDAV save runs `restampResource` inside the write lock.** `restampResource` is synchronous, so a newly added address is looked up before it runs. The lock runs an async callback, so the lookup can run inside the lock.
- **The web form sends a reference for a picked member, and an address for a typed outsider.** The server writes `mailto:` with the member's current address, plus the stamp.
- **The event the browser gets carries references**: `organizer.ref` and `attendees[].ref` (`types/calendar.ts`). An `Organizer` also has an optional `userId`, typed `Reference`: where the answer goes, a Home or a mailbox, known only from the invitation link a guest's copy carries. That `userId` is the link, not the person, so `ref` sits beside it. `CalendarEvent.createByUserId` is a `Reference` too.
- **`X-EIGEN-ORGANIZER-USER` says where the answer goes: a Home or a mailbox.** A person or a team is a Home, answered over the relay. On a copy that came by mail it holds the sender's address as an email reference, and the answer goes by mail. `X-EIGEN-CREATED-BY` holds the same address. A mailbox has no Home, so asking for one is refused.
- **`X-EIGEN-CREATED-BY` is a reference.** Every relay field that names a member carries a reference.
- **The linked copy carries the stamps.** The copy of an event that the server writes into an attendee's Home on the same server keeps `X-EIGEN-ORGANIZER-USER` and carries the stamps of the attendees and the organizer. The first is the link to the organizer's Home (`team_<id>` on a team event). The stamps are the people. Without them Anna's own line in her copy has no stamp, and she is nobody in her own Home.
- **Nothing that leaves the Home carries a stamp**: mail, the `.ics` export and a download. The one exception is a CalDAV GET to the owner's own devices. The `.ics` export drops Eigen's lines by name, and writes a line that carries an Eigen parameter without it (`liftBlocks` in `lib/ical/blocks.ts`).

### 4.3 Who counts as nobody

- **Matching** (RSVP, invitations, decline-on-delete) uses the stamp when there is one, and the address only when there is none (an outsider or a guest). One function decides it for the server and the browser: `isAttendee` in `packages/lib/src/core/calendar/calendar-utils.ts`.
- **An own-domain address whose stamp names an account that is gone is nobody.** It gets no copy and no invitation mail. Such mail reaches the new holder of the address. The web guest list shows it as "Anna Jansen (deleted)", with a remove button, as the share list does.
- **An address a deleted member held is nobody too.** The lookup for an added address (`stampForAddress`) asks the living members first. With none it asks the former members. It stamps the id of the one who held the address last. So the line names nobody: no copy and no mail. A member deleted before 0.5.0 left no former-member row: accepted.
- **Who gets a copy and who gets mail** is written as rules in [CALENDAR.md § An invitation reaches a member as a copy and a mailbox as mail](../CALENDAR.md#an-invitation-reaches-a-member-as-a-copy-and-a-mailbox-as-mail).
- **An own-domain address that no member ever held depends on the server.** On a server that hosts its mail (`isHostedAddress`), Eigen never mails it. The web guest field refuses it with `noAccountYetGuest`, and a role address with `roleAddress` (`stampForGuest`). A line with one that a phone wrote gets no copy and no mail (`reachOf` in `lib/calendar/invite-propagation.ts`). On a server whose mail lives elsewhere, it gets the invitation by mail, as an outsider does. The company's mailboxes can sit with another provider.
- **No invitation waits for an account.** A new account gets no invitation that was sent before it existed.
- Outgoing invitation mail names the organizer by today's address (`withTodaysAddress`). An organizer whose account is gone keeps the address the file stores. An incoming reply is translated to an id on arrival.

### 4.4 The organizer, and invitations by mail

- **"Is this event mine?" compares references.** If the organizer's stamp is my id, the event is mine. An organizer without a stamp is an outsider, so the event is an invitation. A phone writes the owner's own address as organizer on every event with guests, so the address alone cannot answer it. On the server this one rule decides the write guards, delete, RSVP, `propagateWrite`, `writeOverride` and the lookup of an incoming reply.
- **The server computes the answer for the browser.** The REST event carries `CalendarEvent.invitation`, judged on the series for an override. `edit-event-dialog.tsx`, `event-detail.tsx`, `useCanReschedule` and `getInviteStatus` read it. The browser has no rule of its own, so `useIsInvitationFromOthers` and its siblings are gone.
- **An invitation mailed from an own-domain address stays an invitation from outside.** The server cannot prove who sent a mail. It is shown as the plain address, and the answer goes by mail to the mailbox the invitation came from ([CALENDAR.md § An invitation reaches a member as a copy and a mailbox as mail](../CALENDAR.md#an-invitation-reaches-a-member-as-a-copy-and-a-mailbox-as-mail), rule 5). The copy says so by its link: `X-EIGEN-ORGANIZER-USER` holds the sender's address as an email reference ([4.2](#42-the-stamp-on-attendee-and-organizer-lines)).
- **The imported organizer is stamped once.** An import keeps the organizer as `X-EIGEN-IMPORTED-ORGANIZER` and looks its address up once: when a member holds it, the line gets `X-EIGEN-USER=<id>`, as an `ORGANIZER` line does. The organizer who may claim the event is then that person, compared with the person who sends, never with the Home in the link, because a team event's link names `team_<id>` while its stamp names the member who wrote the line. With no stamp, the address decides.

### 4.5 What a phone sees

A phone syncs the iCalendar bytes, so it sees the plain `mailto:` address on every line and never "Anna Jansen (deleted)". That is accepted. For an address the stored event holds, a stamp the phone sends is stripped and the stored one copied back (`restampResource`). For an added address, its stamp is kept only under the rule of [4.2](#42-the-stamp-on-attendee-and-organizer-lines). A save from a phone sends nobody anything. The next save in the web app tells the guests.

## 5. The update to 0.5.0

0.5.0 is a normal breaking update, with versioned migrations. There is no restart of the database numbering. Sections 5.1 to 5.6 describe what the update does. Sections 5.7 to 5.17 describe how the update pass works.

### 5.1 What a self-hoster meets

1. `./eigen update` shows the release notes. 0.5.0 marks its change as breaking, so `update-check` asks before it goes on, and refuses without a terminal unless `--accept-breaking` is given (`apps/api/src/cli/update-check.ts`).
2. The update makes its Full backup first, as every update does.
3. The update switches to 0.5.0 and starts it. Before Eigen serves anyone, **the update pass** runs: every Home is opened, one by one, and converted at that moment, with the accounts as they are then. No table is kept for later lookups. The update waits for it ([5.15](#515-the-health-check-during-a-long-pass)).
4. After the pass, calendars are empty, sheets are gone, and chat, comment and Stickies data from before keep their addresses ([3.6](#36-data-from-before-050)). Then Eigen serves.

If a database cannot be converted, Eigen does not start. Its log names the file, and the next start tries again ([5.10](#510-when-one-home-fails)).

**Every other way to start 0.5.0 meets the same pass**, because it is a step of the server's start and not of the launcher:

- **A new install** has no Home yet. The pass finds nothing to convert, reads no account, and marks itself done.
- **A fresh clone** started with `bun run serve` or `bun run dev` is the same. A data folder from before 0.5.0 is converted at its first start.
- **A hand-run `docker compose up`** on the new images runs the pass like `./eigen update` does.
- **The tests** do not run the server's start, and they begin on new files. A new database runs every migration on empty tables, and that needs no accounts.
- **The demo** wipes every Home and the server's databases and seeds them again each hour (`scripts/demo-reset.sh`). The seed is written by 0.5.0, so the start after it finds nothing to convert.
- **eigen.is** updates like any install. Its scripts run after ([5.5](#55-eigenis)).

**The changelog names every loss**, one line each, because a self-hoster must know before the update what will be gone:

- every sheet is deleted;
- every calendar is emptied, and a phone drops its events at the next sync;
- old chat messages can no longer be edited or deleted by their author, and old whispers between members can no longer be read;
- a share with an own-domain address that has no account is gone;
- a backup of one Home from before 0.5.0 cannot be put back;
- a rollback is not supported, and with a drive in a bucket it loses data ([5.6](#56-what-is-not-supported));
- Eigen serves nobody while the pass runs.

The help article on updating, `self-hosting/update.md`, has a section on the update to 0.5.0. Stickies boards keep working across releases. A rollback after this update does not ([5.6](#56-what-is-not-supported)).

### 5.2 What the pass converts

| Where | What changes |
|---|---|
| `metadata.db` of every mount folder on disk, a disabled mount included | The share entries in `paths.acl`: address → reference. Two entries that come to name one person merge into one, with the higher rights of the two. The history rows in `file_events`: `actorUserId` and `actorEmail` → `actor`, and the people in `details` (`acl-changed`, `assigned`) → references. The sheets are listed for deletion ([5.12](#512-how-the-sheets-are-deleted)). |
| `notifications.db` | `actorEmail` → `actor`. The person in a `tag` (an access request, a mention) → reference. |
| `calendar.db` | Emptied ([5.3](#53-what-the-update-deletes)). |
| The share registry in `eigen.db` | Rebuilt from every Home's shares. Rows for addresses on a member domain are gone. A share with an email or a team that had no row gets one ([2.6](#26-what-a-home-stores)). A team row gets its id back in its true case, or a team share made before the update reaches no new member. |
| `users3.db` | The empty list of former members ([5.14](#514-the-former-members-table-on-an-existing-install)). |
| Chat databases and `comments.db` | Not converted. Their column names change when each is next opened ([5.13](#513-the-migrations-of-050)). |
| `mail.db`, `contacts.db`, `shared.db` | Nothing. They hold no identity: mail headers and contact cards are addresses by nature ([2.8](#28-contacts)). |

How the pass decides, per address:

- **An outside address** stays a plain email. It is a guest.
- **An own-domain address in a share, a notification or a history row's details** becomes the id of the member who holds it at that moment. An address that changed hands before the update is so given to the holder of that day.
- **An own-domain address that no member holds** is, in a share, a leftover of a deleted user, and the entry is removed. Anywhere else it stays as it is and belongs to nobody.
- **The actor of a history row** already has the true account id stored beside the address (`actorUserId` in `lib/mount/schema.ts`). When the address is on the member domain, the actor becomes that id, also when the account is gone. This is exact, and a deleted member stays a person of their own. The actor also becomes that id when the id is a member's today, for a member whose address is outside the mail domain. Otherwise the actor is the address, a guest.

### 5.3 What the update deletes

- **Every calendar is emptied.** Calendars are not in serious use yet, so no stored event is rewritten or stamped. Emptying removes a calendar's events and its shares, and so the row another member's Home keeps for a calendar shared with them (`shared_calendars`). Each calendar keeps its name and its color. People share a calendar again when they need to. Each calendar's sync counters move (`syncGen` and `ctag` in `lib/calendar/schema.ts`), so a phone's next sync should start over and find nothing ([5.17](#517-not-yet-checked)).
- **Every sheet is deleted.** The formula engine rewrite ([PROPOSAL_FORMULA_ENGINE.md](PROPOSAL_FORMULA_ENGINE.md)) lands in 0.5.0 and changes the sheet format, so no sheet of the old format can be read. A sheet is a path of the container type `sheets` with the MIME type `DRIVE_MIME_SHEETS` (`packages/lib/src/types/drive.ts`). How it is deleted is in [5.12](#512-how-the-sheets-are-deleted).

### 5.4 What stays an address, and why that is safe

Chat databases (every chat and every comment thread), `comments.db` and the `creator` values in collaborative documents are not converted. It is safe because of two rules of [2.4](#24-members-and-guests): an email reference matches only a guest, never a member, and an own-domain address shows as the plain address, never as today's holder. So old data can lose a function ([3.6](#36-data-from-before-050)), but it gives nothing to the wrong person.

### 5.5 eigen.is

eigen.is is the one install where people use chat and Stickies. Right after its update, scripts run by hand convert its chats, its comment databases and its card and column creators. They are not part of a release.

- **An own-domain address becomes the id of the member who holds it today.** No address on eigen.is ever had two holders, so there is no date check. A dry run proves it first: no own-domain address has two ids in the history rows, which store the id beside the address. If it finds one, only that address gets rules of its own. The pass merges those two fields into `actor`, so this proof runs on a copy of eigen.is's data from before its update.
- **An address nobody holds stays as it is**, and belongs to nobody.
- **Only the fields change**: the author, the whisper target, the target of a stored built-in emote, the assignee, `resolvedBy`, the last author, and the `creator` of every comment card, Stickies card and Stickies column. So "who made this card" keeps working on eigen.is. Message text is never rewritten, so an old mention shows the address as plain text.

demo.eigen.is wipes every Home and reseeds every hour (`scripts/demo-reset.sh`), so it keeps nothing from before. Its seed (`apps/api/src/scripts/seed-demo.ts`) writes references.

### 5.6 What is not supported

- **A rollback after the update** to 0.5.0.
- **Restoring a backup from before 0.5.0** into 0.5.0.

There is no backward compatibility for either. What 0.5.0 does when someone tries:

- **A Home's archive from before 0.5.0 is refused** by the restore of one Home, before anything is moved, with a sentence that says it was made before 0.5.0 ([5.11](#511-a-database-the-pass-never-saw)). Such an archive still names members by address, and 0.5.0 can no longer convert it with the right accounts.
- **`./eigen rollback` is not changed**, and no code refuses it. When 0.4.x cannot open the data, the rollback puts back the backup the update made, as a whole-server restore. It checks that backup with the image that runs, which is 0.5.0 (`put_back` and `stage_archive` in `eigen`). That check has no floor for data from before 0.5.0 ([5.11](#511-a-database-the-pass-never-saw)), so the rollback works as far as it does today. On local storage it still puts back the backup the update made, because 0.4.x refuses a database that is newer than it knows (`runMigrations` in `lib/core/managed-database.ts`). On a drive in a bucket that backup holds no objects ([BACKUP.md](../BACKUP.md)). A chat or a comment list that was opened on 0.5.0 is then in the bucket in the new layout, and 0.4.x does not open it. A sheet that 0.5.0 deleted is gone from the bucket. The changelog says so.
- **A whole-server archive from before 0.5.0** brings its own accounts and its own `eigen.db`. The restore takes it, and the pass converts it at the next start ([5.11](#511-a-database-the-pass-never-saw)).

### 5.7 Where the pass runs, and what marks it done

The mechanism in 5.7 to 5.17 is built (`runUpdatePass` in `apps/api/src/lib/home/update-pass.ts`).

**The pass opens every Home's databases, not the Home itself.** The ruling says: every Home is opened, one by one, and converted at that moment. The fact beside it: to open a Home in the code (`openHome` in `lib/home/get-home.ts`, then `Home.runInit`) does much more than open its files. Each mount resumes its uploads to a bucket, purges its trash and starts to index content (`Mount.init`). A mount that fails to open is only logged, so the Home opens without it (`Drive.init`). One other part that fails closes the whole Home. A Home that a restore holds shut refuses to open (`refuseShutHome`). None of that is needed to convert a file, and each of it is a way for the pass to fail or to take long. So the pass walks the Home folders on disk and opens, in each, the databases that name a person. What is converted is the same.

**The pass is a step of the server's start**, in `apps/api/src/server.ts`:

1. `recoverRestoresAfterRestart()` in `lib/backup/recovery.ts`. It puts an interrupted restore of one Home right (`recoverInterruptedRestores`) and wipes the backup staging folder (`wipeBackupStaging`). Both only rename and remove folders, and open no Home. They run before the pass, so the pass reads the folder that stays: a half-installed folder is parked and the set-aside copy is back in place before the walk.
2. `assertMailDomainUnchanged()`. The pass decides with the mail domain which address is a member's, so a wrong `MAIL_DOMAIN` must stop the start before the pass and not after it. Outside production this check only warns, so the pass checks the domain again itself ([5.8](#58-the-steps-of-the-pass)).
3. The pass.
4. `recoverServerBackupsAfterRestart()`, the alert to the owner of a server backup that was cut off (`recoverInterruptedServerBackups` in `lib/backup/server-archives.ts`). It can open the owner's Home, and it sends the alert without waiting for it. After the pass that is harmless.
5. `app.listen`. The scheduled jobs start after it (`registerScheduledJobs`).

So while the pass runs, nothing has opened a Home, no request is served, and no account changes.

It is not a command of the launcher. `update_apply` in `eigen` could run one between the stop and the start. But then a start that does not go through `./eigen update` has to be handled too: a hand-run `docker compose up`, `bun run dev`. The server would have to refuse to start on data that is not converted, or run the pass itself after all. That is two ways in for one job. As a step of the start there is one.

**The mark is the share registry's database, `eigen.db`, at version 2 or higher.** It is the one server-wide database the pass rebuilds anyway, and it travels with the accounts: a backup and a restore of the whole server carry both.

- At the start, the pass reads the version number of `data/server/eigen.db` from the file directly. It does not open it through `getEigenDb` (`lib/share/db.ts`), which opens the file once for the whole process.
- At version 2 or higher the pass has run, and nothing happens. With no file, or at version 1, the pass runs.
- Before its first conversion the pass writes `eigen.db` at version 1, if the file is not there yet. So a crash halfway always leaves the file at version 1.
- The migration to version 2 is the last step of the pass. It replaces the registry with the rows the pass collected. A migration and its new version number are written in one transaction (`runMigrations` in `lib/core/managed-database.ts`). So the mark is the last write of the pass, and a crash before it leaves version 1.

**The mark decides one thing only: whether the pass runs.** What the pass does to a database is decided by that database's own version number. A database that is converted is skipped, whatever the mark says.

**The pass gets the accounts only when they are the right ones.** That is when `eigen.db` is at version 1, or when it is missing and no database of any Home has run a migration of 0.5.0 yet: a new install, or an install from before 0.5.0 that never wrote the registry. When `eigen.db` is missing and a converted database exists, the mark was lost after the update, for instance because someone removed the file. Then the pass runs without accounts:

- It converts nothing that needs the accounts. Such a database is refused, as at any later open ([5.11](#511-a-database-the-pass-never-saw)). It is logged and gives no registry rows, but it does not stop the start.
- Every other database is converted already and is skipped. Nothing is deleted.
- It only builds the registry again, from the same sources as the first time ([5.8](#58-the-steps-of-the-pass)).

So a lost mark leads to a conversion with a later day's accounts in one case only, which is accepted ([DATABASE.md](../DATABASE.md)). The mark is lost, the pass rebuilds the registry, and a crash falls between `eigen.db` versions 1 and 2. The file then stays at version 1 beside converted Homes, and the next start converts with that day's accounts. That is the gap between two commits of one open, on a path that starts with a file removed by hand.

### 5.8 The steps of the pass

1. **It checks the mail domain itself, in every mode.** The domain the accounts were made with is recorded in the server's settings. When `MAIL_DOMAIN` differs from it, the pass stops the start before it converts anything. `assertMailDomainUnchanged` (`lib/config/server-config.ts`) stops the start only in production and only warns elsewhere, and a conversion made with the wrong domain cannot be undone.
2. **It walks the Home folders on disk**: every folder in the four folders that hold Homes, for members, teams, the organization and guests (`HOMES_DIRS` in `lib/config/paths.ts`). It reads no list of accounts to find them. So a guest's Home, a Home whose account is gone and a mount that is switched off are all in the walk. The copy of a Home that a restore set aside (a folder with `.pre-restore-` in its name) is in the walk too, because it can be put back later. A folder a restore left as failed (`.failed-restore-`) can only be deleted, and the folder a restore unpacks into is removed by recovery before the pass (`recoverInterruptedRestores`). Both are skipped.
3. **It decides whether it has the accounts** ([5.7](#57-where-the-pass-runs-and-what-marks-it-done)), and writes `eigen.db` at version 1 if the file is missing.
4. **In each folder it opens the databases that name a person**, one after the other: the `metadata.db` of every mount folder, `notifications.db` and `calendar.db`. Each runs its migrations as it opens ([5.13](#513-the-migrations-of-050)) and is closed again. A mount in a bucket keeps its `metadata.db` in the Home folder, so it converts without the bucket.
5. **It collects the registry rows**: one row for each share with an email or a team, read from every Home in place after its migrations. A set-aside copy gives no rows, and neither does a sheet listed for deletion. The sources are the share entries in `paths.acl` and the shares of every calendar (`calendars.shares` in `calendar.db`). At the update the calendars are emptied, so they give no rows then. In a later pass without accounts they do.
6. **At the end**, when nothing failed, it opens `eigen.db` at version 2, which sets the mark ([5.7](#57-where-the-pass-runs-and-what-marks-it-done)). The start goes on. When something failed, see [5.10](#510-when-one-home-fails).

**What writes a registry row**, and what a rebuild gives back of it:

- A Drive share with an email or a team (`propagateSharedPathChange` in `lib/drive/acl-propagation.ts`). Rebuilt from `paths.acl`.
- A mail with a link, when the recipient gets a share entry (`grantAccessForReferences` in `lib/mail/access-grants.ts`). The entry is in `paths.acl`, so the row is rebuilt.
- A calendar share with a team (`propagateCalendarShare` in `lib/calendar/share-propagation.ts`). A calendar is never shared with an email. Rebuilt from `calendars.shares`.
- A restore of one Home, which puts back the rows its archive carried (`restoreHome` in `lib/backup/restore.ts`). They were written by one of the other sources, and are rebuilt as those are.
- One kind has no share behind it in any Home, so no rebuild gives it back. It is the row for a guest who got a mailed link to a file she could already read. She got no share entry (`grantAccessForReferences`). She is let in again when someone shares with her or mails her a link again. A calendar invitation writes no row.

The pass opens no Home, no mount's storage, no bucket and no mailbox, and it deletes no file.

**The organization's Home is in the walk like every other.** Its folder holds settings and no database (`OrgHome` in `lib/home/org-home.ts` has no drive, mail, calendar or notifications), so the pass finds nothing in it to convert.

**The accounts are read from `users3.db` when the first migration asks for one**, and then once, in a pass that has them. On a new install no migration asks, so the pass never reads the account tables, which setup creates later (`lib/setup/setup.ts`).

### 5.9 How a migration turns an address into an id

A migration sees only its own file. Its `up` gets the raw database handle, runs synchronously inside a transaction and gets no other input (`Migration` in `lib/core/managed-database.ts`).

**The pass hands the accounts to the migrations that need them, as an argument.** A database's list of migrations (its `DatabaseConfig`, such as `MOUNT_DB_CONFIG` in `lib/mount/db-config.ts`) is built by a function that takes the accounts. The pass builds it with the accounts of that moment and opens the file with it. The config every other opener uses is built with no accounts.

- **A migration asks for an account only when a row holds something to convert.** A new or empty database never asks. So a new Home, a new mount and a test run every migration with no accounts.
- **With no accounts, the question throws**, with the status 503 and a message that says the database was made before 0.5.0 and was not converted at the update. That migration is rolled back and writes nothing, and the database does not open. This is what keeps a conversion from ever happening later, with a later day's accounts: outside the pass there are no accounts to convert with.
- **The accounts are plain data**: each member's address and id, and the answer to "is this address on a member domain". A member is every account whose role is not guest (`isGuest` in `lib/user/guest.ts`). Nothing of them is written to disk, so no table is kept for later lookups.
- **The module that defines them loads nothing of the sign-in code.** `./eigen restore` loads the configs of `metadata.db` and `eigen.db` (`apps/api/src/cli/restore.ts`) and must stay light: it runs beside a live server. With the accounts as an argument it loads nothing new.

| Stored value | Becomes |
|---|---|
| The address of a member | the member's id |
| The address of a member whose address is outside the mail domain | the member's id. The account is a member, like any other. No code is written for this case. From 0.5.0 `user.create.before` refuses such an account, no screen ever made one, and none is known to exist. One from before keeps working. Only an address typed for it by hand misses it, because that address is outside the member domain. |
| An outside address that no member holds | the address, an email reference |
| An own-domain address that no member holds | nothing. A share entry with it is dropped and logged. A notification's actor or a history row's details keep it as the plain address. |
| Two share entries that come to name one person | one entry, with the higher rights of the two (`metadata.db` v11) |
| The actor of a history row | as [5.2](#52-what-the-pass-converts) says: the stored `actorUserId` when the stored address is on the member domain or the id is a member's, else the address. A row whose actor is no valid reference is dropped and logged (`metadata.db` v12). |

The share registry works the same way. Its migration to version 2 takes the collected rows as its argument. With no rows to give, it passes on an empty registry, such as a new install's, and throws on one that holds rows.

Three other ways were set aside. Accounts kept in a variable that the pass fills and the migrations read would decide what a migration does from far away, and would pull the account code into every reader of a config. A second argument to `up` would have to be passed by every opener of a database. A migration that opens `users3.db` itself, or attaches it, would convert at any later time, with that day's accounts. The ruling excludes exactly that.

### 5.10 When one Home fails

The pass opens local database files and nothing else. So a database fails for few reasons: the file is damaged, or the disk is full.

Then Eigen does not start. Nothing has been served yet, so the backup the update made and the accounts still fit the data while the admin acts. The cost is that one damaged database keeps the whole install down until then.

- The pass goes on with every other database, so one start names every failure.
- It logs each failed file with its folder and its error, does not set the mark, and the server exits with an error. A wrong `MAIL_DOMAIN` stops the start the same way today (`assertMailDomainUnchanged` in `lib/config/server-config.ts`).
- The container starts again (`restart: unless-stopped` in `docker-compose.yml`), and the pass runs again. A converted file is at its new version and is skipped, so each round is short. The accounts are the same as at the first try, because the server never served in between. This goes on until someone acts, as it does today for a wrong mail domain.
- `./eigen update` ends with "Eigen did not start; ./eigen logs shows why", and names `./eigen restart` and `./eigen rollback` (`update_apply` in `eigen`).
- The admin has three ways out. They repair the file and start again. Or they move that Home's folder out of the data folder and start again. Or they run `./eigen rollback`, which works as far as it does today ([5.6](#56-what-is-not-supported)). The pass has touched nothing outside the data folder, so the backup the update made still fits it.
- **Moving a Home's folder out loses that Home for good.** It can never be converted later: put back, it is refused at every open ([5.11](#511-a-database-the-pass-never-saw)), removing `eigen.db` gives the pass no accounts ([5.7](#57-where-the-pass-runs-and-what-marks-it-done)), and its archives from before 0.5.0 are refused by the restore. The log line of a failed file says so, and so does the help article on updating.

The cost: one damaged database keeps the whole install down until someone acts.

**A crash or a kill halfway loses nothing.** Each migration is one transaction with its version number. The next start skips what is done and converts the rest, with the same accounts.

**A Home held shut by an unfinished restore is not a failure.** When a restore of one Home is cut off and the next start cannot put the folder back, that Home answers 503 until a later start can (`keepHomeShut` in `lib/backup/recovery.ts`). The pass does not open the Home. It converts the folder in place and the set-aside copy where they lie. The Home stays shut exactly as it does today, and when a later start puts the copy back, it is converted already.

### 5.11 A database the pass never saw

**Everything on disk at the update is seen**, because the walk goes by folder ([5.8](#58-the-steps-of-the-pass)): a mount that is switched off, a guest's Home, a Home whose account is gone, the copy a restore set aside.

What arrives later:

- **A Home's archive from before 0.5.0.** The restore of one Home refuses it before anything is moved. The floor sits in `restoreHome` (`lib/backup/restore.ts`) only, beside its call to `verifyFolder`: it refuses an archived `metadata.db` or `notifications.db` from before 0.5.0. The floor is a fixed version number per database, the one of 0.5.0, kept beside that call: `metadata.db` 12 and `notifications.db` 3 (`OLDEST_RESTORABLE_METADATA` and `OLDEST_RESTORABLE_NOTIFICATIONS`). It is never "below the current version", or every later migration would make older archives unusable.
- **The floor is not in `verifyFolder`** (`lib/backup/verify.ts`). That check also runs for every Home of a whole-server archive (`stageServerArchive` and `stageHome` in `lib/backup/restore-server.ts`). And `./eigen rollback` stages the backup from before the update with the new image ([5.6](#56-what-is-not-supported)). A floor there would refuse the rollback and every whole-server restore.
- **A Home folder or a mount folder that is copied in by hand.** Its database holds an address to convert, and no accounts are there to convert it with ([5.9](#59-how-a-migration-turns-an-address-into-an-id)). So it is refused each time it is opened, and never converted. For a `metadata.db` that shows as a drive that is missing, with a line in the log (`Drive.init`). For a `notifications.db` the whole Home answers 503.
- **A `calendar.db`, a chat or a comment list from before 0.5.0.** It migrates when it is opened. That needs no accounts ([5.13](#513-the-migrations-of-050)).
- **A whole-server archive from before 0.5.0.** No floor refuses it. It brings back its own server folder, with its `users3.db` and an `eigen.db` at version 1 (`stageServerMember` in `lib/backup/restore-server.ts`). It replaces the whole data folder (`swap` in `cli/restore-swap.ts`), so no converted Home is left beside it. So at the next start of 0.5.0 the pass runs again, with that archive's own accounts, which are the right ones for its data. When the archive holds its `.env.production`, the restore takes that file and the images it pins, so 0.4.x comes back instead (`apps/api/src/cli/restore-stage.ts`). Such a restore is still not supported ([5.6](#56-what-is-not-supported)).

**The pass stays in the code as long as an install may update from 0.4.x in one step.** A later release that removes it must refuse, in its `update-check`, an install that is older than 0.5.0. `update-check` has no such rule today.

### 5.12 How the sheets are deleted

The ruling says the pass deletes every existing sheet. The fact beside it: to delete a sheet's files, the code needs the mount's storage, and the pass opens none ([5.7](#57-where-the-pass-runs-and-what-marks-it-done)). So the delete is cut in two, and both halves belong to the mount's own database:

- **A migration of `metadata.db` lists every sheet for deletion.** It has a version number of its own and needs no accounts. It writes the id of every sheet, the trash included, into the table `old_sheets` in the same database. A sheet there is a path of the container type `sheets` with the MIME type `application/eigensheets`. It runs once per `metadata.db`, in one transaction with its version number.
- **The mount deletes the listed paths when it next opens to serve.** `deleteOldSheets`, called from `Mount.init` in `lib/mount/mount.ts`, runs before anything can read from the mount. It removes the rows of every listed path in one transaction, the way `Mount.deletePath` removes the rows of one: no user, no history row, no notification. An entry of the list goes with its path. The bytes go afterwards, in the background, through `Mount.runInBackground`, which the same open already uses to purge expired trash.

**No build with the new sheet format and without the identity change is released or deployed anywhere.** The migration lists every sheet it finds, so a sheet such a build made would be deleted by the update. That holds for eigen.is, for any release, and for any other install.

**No build with the identity change and without the new sheet format is released or deployed either.** Its update would delete every sheet while the old engine still writes sheets of the old format. Between the identity merge and the formula engine's switch, `develop` serves development installs only. A sheet one of them makes in that window is not kept: the release with the new format deletes every old sheet at its update, with no backward compatibility (ruled 30 November).

What this shape gives:

- **A sheet of the new format can never be deleted.** Only the migration writes the list, and it runs on a `metadata.db` once. A sheet made later is not on it.
- **It is safe to run twice.** A path that is gone is skipped.
- **A crash loses nothing.** Before the transaction the list stays. After it, only bytes that no row owns are left, as with any delete (`deletePath`).
- **A mount that is switched off, or the copy a restore set aside, keeps its list** until it is opened to serve.
- **A bucket that does not answer holds nothing up.** The rows go first, so the sheet is gone from the drive, and the open of the Home does not wait for the bucket. Objects the bucket does not take away stay in it, as with any delete.

Nobody sees or opens a listed sheet in between: the mount removes the listed rows before it serves.

- **The history rows and watchers of a sheet go with its path.** `file_events` and `path_watchers` reference `paths.id` with `onDelete: 'cascade'` (`lib/mount/schema.ts`).
- **The stored versions of a sheet** live in its container (`<container>/versions/`, [STORAGE.md](../STORAGE.md)), so they go with it.
- **The log names each deleted sheet**, with its Home and its name.
- **A notification that links to a deleted sheet stays**, and opens nothing.

`permanentlyDelete` (`lib/drive/trash.ts`) is not used: it takes only an item in the trash, and an acting user, and here there is none.

### 5.13 The migrations of 0.5.0

Each database whose layout changes gets new versions. Each migration has one job, and a migration that has run on someone's data is never changed again: a later change is a new version. `comment-db-config.ts` says why at its version 5: running servers had stamped version 4 before it was finished.

| Database | Version | What changes | Needs the accounts | When it runs |
|---|---|---|---|---|
| `metadata.db` | 9 → 10 | the sheets are listed for deletion in `old_sheets` ([5.12](#512-how-the-sheets-are-deleted)) | no | in the pass, or when the file is next opened |
| `metadata.db` | 10 → 11 | the share entries in `paths.acl`. Two entries for one id merge, with the higher rights. An entry no one holds is dropped and logged. | yes | in the pass. Outside it, refused when a row needs converting |
| `metadata.db` | 11 → 12 | `actor` in `file_events`, and the people in `details`. A row whose actor is no valid reference is dropped and logged. | yes | the same |
| `notifications.db` | 2 → 3 | `actor`; the person in `tag` | yes | the same |
| `eigen.db` | 1 → 2 | the share registry, replaced by the rows the pass collected; it is the mark | no, it takes the pass's rows | the last step of the pass |
| `calendar.db` | 2 → 3 | emptied, as [5.3](#53-what-the-update-deletes) says | no | in the pass, or when the file is next opened |
| a chat's `data.db` | 2 → 3 | `authorEmail` is renamed `author`; every value stays | no | when the chat is first opened, at any time |
| `comments.db` | 5 → 6 | `lastAuthorEmail` is renamed `lastAuthor`; `createdBy` and `comment_mentions` are dropped; every other value stays | no | the same |
| a document's `data.db` | 1 → 2 | `doc_format`: every document is marked with content format 1 ([PROPOSAL_CRDT_MIGRATION.md](PROPOSAL_CRDT_MIGRATION.md#where-the-stamp-lives)). That is right for all of them, because every old sheet is deleted and every other type is at its first format | no | the same |

`mail.db`, `contacts.db`, `shared.db` and `waitlist.db` do not change.

**A migration that needs no accounts is an ordinary migration.** It is safe at any time, so it also runs on a file the pass never saw.

**Chat and comment databases change their layout only.** No value changes, so they need no accounts, and they can migrate at any time, also a stored version that is restored later. The pass does not open them. A chat or a comment list is opened when someone uses it. A container nobody opens stays at its old version. That is safe, because its old version holds only addresses, which are valid references. On a mount in a bucket a migrated container is written back under its own key.

### 5.14 The former-members table on an existing install

`users3.db` has no versioned migrations. Setup creates its tables once. `ensureAuthSchemaColumns` (`lib/auth/auth-schema-columns.ts`) runs at every start, before better-auth reads the database. It adds the columns and indexes that are missing, and skips a table that does not exist.

- **A new install** gets the table from setup, which runs `ensureAuthSchemaColumns` after its own DDL.
- **An existing install** gets it from `ensureAuthSchemaColumns`, which creates this one table with `CREATE TABLE IF NOT EXISTS`, as it creates indexes. It runs before the pass.
- **The table starts empty.** A member deleted before 0.5.0 has no row ([2.7](#27-former-members-and-how-a-person-is-shown)).

### 5.15 The health check during a long pass

The pass runs before `/health` answers.

- The healthcheck of `eigen-api` in `docker-compose.yml` runs every 30 seconds, with 3 retries.
- The launcher waits for a healthy start with `docker compose up -d --wait` (`start` in `eigen`).
- So without a `start_period`, a pass of more than about 90 seconds reads as a failed start while it still runs. The services that wait for a healthy API then do not start.

**The pass is kept short by what it does.** It opens small local database files and nothing else: no Home, no bucket, no mail. Its time grows with the number of mounts and Homes, not with the size of the drives.

**0.5.0's `docker-compose.yml` gives `eigen-api` a `start_period`** of ten minutes. It is a cap and not a forecast: a failed check inside it does not count, and the first good check ends it, so a short pass loses no time. The update writes the new version's launcher and Compose files before it switches (`write_bundle` in `update_get`, in `eigen`), so the update to 0.5.0 already uses the new healthcheck. The pass logs how long it took, and the release gate prints that line. On a copy of a development server, 545 databases in 186 Home folders took 4 to 9 seconds. A large install is not measured.

### 5.16 What the release gate tests

`upgrade_published` in `docker/test-release.sh` installs the published release. It seeds one admin with a document, a sheet, an event, a contact, a chat message and Drive files. With `ACCEPT_BREAKING=1` it updates with `--accept-breaking`. Then it rolls back.

For the update from before 0.5.0:

- **The seed gets people** (`seed_people`). It adds a second member and a team of theirs. It shares one document with the member by address, one with an outside address and one with the team.
- **After the update, every item is `ok` or `fail`, never `skip`** (`check_identity_update`). Only the sheet, its cell and the event are gone. The log has the line of the pass with its time. `eigen.db` is at version 2. The history of a file names the admin by id as its actor. The seeded chat message still shows, under the address it was written with. The share with the second member names them by id, and they still open the document. The share with the outside address still names the address. A member of the team still opens the team's document.
- **A restart after the update** converts nothing and deletes nothing. A sheet made after the update is still there, and the log names one deleted sheet, the seed's.
- **Accepted: the gate has no signed-in guest**, because it cannot read a mailed code. So it checks no guest's "Shared with me", no whisper, comment card, attendee or access request.
- **The new install of the gate** starts on an empty data folder and serves its setup link.
- **The rollback step stays as it is.** On the gate's local storage it still puts back the Full backup. It can, because the whole-server restore that the rollback runs on the 0.5.0 image has no floor for data from before 0.5.0 ([5.11](#511-a-database-the-pass-never-saw)). If a later change breaks the rollback, the gate reports it, though a rollback need not work ([5.6](#56-what-is-not-supported)).

### 5.17 Not yet checked

What is not checked yet:

- How long the pass takes on a large install.
- That Docker counts a failed healthcheck from the container's start when there is no `start_period`, and does not count one inside a `start_period`.
- What `docker compose up -d --wait` does while a container exits and starts again, as it does when the pass refuses the start. A wrong mail domain has the same shape today.
- That the sheet delete removes a sheet's stored versions on each kind of storage. A test of the delete proves it.
- What a phone does when a calendar's sync counters move: whether it drops the old events at its next sync. The server refuses a sync token of another `syncGen` (`lib/dav/sync-collection.ts`); no real phone was tried.
- How the eigen.is scripts get test data: a 0.5.0 container that still holds old addresses.

## 6. SSO: how it fits

SSO means: sign in with your company account (authentik, Keycloak). It is built after 0.5.0. The rules below are what that work must follow.

- **The login is bound to the provider and its `sub`**, not to the address. The `sub` is the fixed id the provider gives each person. better-auth already stores it (`accountId` on the `account` row) and looks it up first (`handleOAuthUserInfo`). So: provider + `sub` → person id.
- **The provider must give each person a `sub` that is never reused.** Keycloak and authentik do by default. But authentik can be set to use the username or the address as `sub`. Then a new Anna gets old Anna's `sub`, and if old Anna's account still exists, new Anna signs in to it. Eigen cannot see this from outside and no guard catches it. So the screen where the owner adds a provider says it, and so do the docs.
- **A provider's domain becomes a member domain** at the DNS check, not when the provider is added. It goes on `memberDomains` in `config.json`, next to `mailDomain`, and the one function of [2.4](#24-members-and-guests) then also answers yes for it. One provider per domain, matched exactly, with no subdomains. The address a provider sends must be on that provider's own domain. Any other address is refused. So an SSO login can never touch a guest.
- **Adding a provider whose domain has guests.** Say Acme adds a provider for partner.com, and three guests have partner.com addresses. At the DNS check the owner is shown these guests and must confirm. Then they are deleted, and the share registry rows for their addresses go too. Their old shares and messages stay under the plain address and belong to nobody. Such an entry looks dead in a share list, with a remove button. The partner.com people sign in with SSO as new members, and what they need is shared again.
- **A domain stays a member domain for good**, also after its provider is removed and its last member is deleted. The list only grows, so an old stored address never matches a returning guest.
- **The fallback.** When the `sub` is unknown, better-auth looks for an account with the same address and links the login to it. Today this is blocked by a default setting, `requireLocalEmailVerified`: Eigen makes every member with `emailVerified: false`.
- **Old password accounts: an admin marks each account "may use SSO".** The default stays. The mark sets `emailVerified`, which members do not use for anything else. One button can mark all current members. An account nobody marked cannot be taken over. When something is forgotten, the result is "cannot sign in", not "wrong person signed in".
- **The provider's domain is proven with a DNS record** (the plugin's `domainVerification`), which the owner sets once. Without it the plugin links nothing, marked or not. It adds one column to the provider table and two owner-only plugin routes.
- **Removing a provider clears the mark of every account on its domain**, before the delete. Removing a provider also removes its logins, so after a re-add every `sub` is unknown. Without this, a new person who got old Anna's address in the meantime would be linked to old Anna's account. After the re-add, an admin marks the accounts again. An account that SSO creates is not marked.
- **The guards live in `user.validateUserInfo`.** That hook runs before the user or the login is written, and at every sign-in. It refuses an address that is not on the provider's domain, a second `sub` from the same provider for one account (same address, other `sub`, is a new person), and the owner or an admin.
- **An admin never signs in with SSO, also after a promotion.** The hook runs at every sign-in, so a member who used SSO and is later made an admin is refused at the next one. The Admin app says so at the promotion: "This person signs in with SSO. As an admin they need a password. Set one now."
- **`overrideUserInfo` stays off** in v1. It would copy the provider's address over `user.email` at each sign-in.
- **A provider's issuer and domain cannot be edited.** The bind is to the provider's id. Delete and add again.
- **Eigen's own owner-only route reads the provider's settings page.** It accepts only public addresses and saves them directly, so `trustedOrigins` stays as it is. The server fetches an address a person typed, as the S3 check routes already do (`routes/settings.ts`, `lib/storage/s3-storage.ts`) with no address check. This route's check is complete: every address the name resolves to is checked, the connection goes to the checked address, no redirect is followed, and there is a timeout and a size limit.
- **A setting in the server's environment allows a provider on a private network.** It is off by default. Development and the tests need it, and so does a self-hoster with a login system on a home network.

**The honest limit.** When a guard refuses a link, the new person cannot sign in at all, because the address is taken. An admin must first delete the old account.

**Why the identity change comes first.**

- SSO's guards build on it: a provider's domain becomes a member domain, the second-`sub` refusal, and no link to a guest.
- The identity change moves the code SSO touches (the hooks in `auth.ts`, shares, chats, calendar). Building both at once means conflicts and rebases.
- SSO creates accounts with nobody watching. It should never run on a server whose shares still match by address.

## 7. The order of work

All three pieces land before 0.5.0, in this order:

1. **The identity core**, first. It is the most important part and must be stable. In this order:
   - the reference, and the one server module that checks, resolves and translates it, with the member-domain function, the rules in `auth.ts` and the list of former members;
   - the lookup of a person;
   - Drive shares and mail that gives access;
   - the update pass ([5.7](#57-where-the-pass-runs-and-what-marks-it-done)), with the conversion of the stored shares and the rebuilt share registry, which needs the shares to be references first;
   - history and notifications, which add their own conversions to the pass.

   When the core is done, the pass converts every Home database that names a person.
2. **Chat works fully**: mentions, emotes and whispers ([section 3](#3-chat-mentions-comments-and-stickies)). First the authors and members of a chat, so editing, deleting and reading a whisper go by reference. Then the rich message box, then the mention tokens, emotes and whispers, and the comments and assignments. The chat and comment databases get their new column names here.
3. **Calendar works** ([section 4](#4-calendar)): the stamps in the calendar text, then the server (shares, stamps and matching), then the browser.

Then the leftovers: the answers and hooks that still carry a member's address go, and a contact card is matched only to show a name. Then the docs and the changelog. The eigen.is scripts come last, and run after eigen.is has updated.

The rich message box changes no stored format, so it reaches `develop` by itself. Everything else reaches `develop` in one merge. That merge does not wait for the formula engine rewrite (30 November). Both land in 0.5.0, and no build that holds one without the other is released or deployed ([5.12](#512-how-the-sheets-are-deleted)). SSO starts when the identity change is on `develop`, built by Tobias (issue #16) or by us. It ships in 0.5.0 if it is ready and reviewed in time, and otherwise in a 0.5.x ([PROPOSAL_SSO.md](PROPOSAL_SSO.md)).

## 8. Costs and open questions

**Costs**

- **You cannot share with a colleague before their account exists.** An admin creates the account first, or the share goes to a team. With SSO an account is normally made at the first sign-in, so there too an admin creates and marks it first.
- **An outside person cannot be a member.** A freelancer at jan@other.org is a guest, with what a guest can do: no drive of his own, no mail, contacts or calendar, no teams, no sharing. To be a member, Jan needs an address on a member domain, and then he starts as a new person.
- **It is large.** About 95 places compare people. With the lookups, pickers, payloads, types and stored fields, about 310 places change in the API and 128 in the browser. The rich message box is new. These counts come from reading the code, not from a tool.
- **The update loses data on purpose.** Every calendar is emptied and every sheet is deleted.
- **Old chat, comment and Stickies data lose functions** on every install but eigen.is ([3.6](#36-data-from-before-050)): old own messages cannot be edited or deleted, old whispers between members are read by nobody, old assignments leave "assigned to me".
- **No way back.** A rollback after the update and a restore of an older backup are not supported.
- **The first start of 0.5.0 lasts as long as the pass.** Eigen serves nobody until it ends. A copy of a development server took seconds, and a large install is not measured ([5.15](#515-the-health-check-during-a-long-pass)).
- **0.5.0 waits for the identity change** and for the formula engine rewrite. The public announcement moves by that much.
- **Raw data is no longer readable by eye.** Every name on screen is a lookup, so the browser needs a people cache.
- **A container no longer describes itself.** A chat names its members by id, which another server cannot show. A chat that named its people by address read the same on any server. That is a real loss, and an export that carries the names is the answer ([Part B](#b3-noted-during-the-rulings)).
- **Typing an address no longer mentions someone.** You pick the person. An old message shows a mention as the address it named. The changelog and the help article say so.
- **Mail trusts the From line for a member sender.** A forged From on the own domain shows the member, as the From line itself does. A mail notification has no actor.
- **A visitor on a public link receives the address of a guest who made a card or a column**, from the document's own content.
- **Adding an SSO provider for a domain with guests deletes those guests.** Their old shares and messages belong to nobody afterwards.
- **The server keeps a former member's name and last address.** 0.5.0 has no way to remove the row.

**Open questions**

In the design:

- **An admin deletes Sara and creates her again**, instead of changing her address. She is a new person and has lost everything. This needs a "merge two people" tool one day.

Found missing by a cold review, not yet ruled:

- **The SSO lifecycle.** With SSO the common case is not "deleted, then reused" but an old account nobody deleted, while the provider gives the address to a new person with a new `sub`. The new person is refused (the honest limit of [section 6](#6-sso-how-it-fits)). The fix is an admin flow to deactivate or delete the old account, which is its own roadmap row. It should be tied to SSO.
- **The alias rule, as a principle.** "An address a living member ever held is not given to someone else" is what makes an address change work for mail and calendar. It sits in [Part B](#b1-several-addresses-per-person) as a table.
- **A warning on reuse.** Creating an account with a former member's address could tell the admin that mail and invitations to it reach the new person.
- **The first share under SSO.** "You cannot share with a colleague before their account exists" bites every new colleague when accounts are made at the first sign-in. Teams soften it. It will be the first complaint.

For the SSO work, the open questions are in [PROPOSAL_SSO.md § 10](PROPOSAL_SSO.md#10-open-questions).

**Out of scope, one line each**

- **Changing an address in the Admin app:** future; Part B shows the table that makes it one step, plus the fixes named under Sara in [2.10](#210-how-each-problem-is-solved).
- **A domain move:** future; now possible, the same step for everyone.
- **Uploading a file that came from another server:** future; the upload is a border, and the exported file's list of people gives it the address to ask "Anna Jansen (anna@acme.com): which member here?". A person confirms each match.
- **Federation** (Eigen servers sharing with each other): future; the ids are random and global, so it adds a "home server" hint and a proof, and the reference does not change.
- **Later, each a [ROADMAP.md](../ROADMAP.md) row:** a mention in a card's description, a guest's address hidden from a visitor on a public link, a mail sender the server verified at delivery, forgetting a former member, a phone that strips a stamp on a move, and telling the organizer when a guest's mail cannot leave.

## 9. The owner's rulings

What is ruled from 27 to 30 November 2026, for Part A. A date names the day of a ruling after 28 November. Part B has its own list.

The model:

- [x] Follow Bluesky: the id is permanent, the address is a property.
- [x] The reference is the stored form of a person, everywhere: an id, `team_<id>`, or an email.
- [x] A guest stays an email. A guest never becomes a member. No dormant guest rows.
- [x] The browser sends references, never a member's address. A member's address is never used to say who someone is. The server checks every reference. Only an address that comes in from outside is translated.
- [x] A person who is already stored is kept, not checked again. Only a person who is added must be a member who exists now. A field that names an entry already there must equal what is stored, a former member included. On an edit of a message only the new tokens are checked.

The domain rule:

- [x] Member domains and guest addresses never overlap. The server refuses a member with an outside address. A list of extra member domains that the owner adds by hand comes later.
- [x] One function answers "is this address on a member domain". In 0.5.0 it answers for the mail domain. With SSO the same function also answers for a provider's domain. (Changed 1 December: a provider's domain joins a stored list that only grows, at its DNS check, in place of "a domain a member still has an address on".)
- [x] You cannot share with a colleague before their account exists. The refusal says what to do: ask an admin to create the account, or share with a team.
- [x] An outside person (a freelancer at jan@other.org) cannot be a member. A tool "this guest is now this member" is a possible later addition.
- [x] Adding an SSO provider for a domain that has guests: the owner sees them, confirms, and they are deleted.

Homes, names and the lookup:

- [x] History and notifications store one `actor` reference. `actorEmail` and `actorUserId` go.
- [x] Every share with an email or a team writes a registry row, and a share with a person never does.
- [x] No file keeps a list of names. One list of former members on the server, a new table in `users3.db`, gives a deleted member a name in every place at once.
- [x] The lookup of a person is two routes. The public one answers a name and a photo for the id of a current member or a team. A new one that needs a sign-in answers the rest, and never gives a former member's address. It is the one new route of Part A, `POST /users/lookup`. No new package.
- [x] The list of former members is the table `former_member` in `users3.db`: the id, the name, the address and the date.
- [x] An access request from a member deleted before 0.5.0 keeps the address in its tag. The owner's own Save can then share with the new holder of the address. Accepted (29 November).
- [x] Mail shows a member sender by the server's word. The server adds `senderRef` to a message in one case. The From address is a member's today, and the mail arrived on or after that account was created. A forged From on the own domain still shows the member. A mail notification has no actor (30 November).
- [x] A mail sender who is not a member shows the name on the user's contact card for the address. Without a card, the name in the From line shows (30 November).
- [x] One `UserItem` for every person row: a `reference`, plus the `name`, `avatar` and `email` the caller holds, with one precedence in `shownPerson`. A stored own-domain address never gets a mail link (30 November).
- [x] A visitor on a public link sees the address of a guest who made a card or a column. Hiding it is a roadmap row.
- [x] 0.5.0 has no way to forget a former member. A roadmap row covers the row, the notification titles, the search text and the calendar lines.

Chat, comments and Stickies:

- [x] Chats and comments store references. This reverses the rule in STORAGE.md.
- [x] The `creator` stays on a card and on a Stickies column, as a reference.
- [x] Mention tokens `<@…>` in the text of new messages, and the rich message box that shows a pill, both in 0.5.0.
- [x] A sent message is edited in place, in the same component that composes a new one. That component is a new small one built from TipTap's parts, not `LightEditor` itself. A mention in a card's description is not part of 0.5.0; it is a roadmap row.
- [x] The `@` picker opens wherever the caret is.
- [x] The target of a whisper or an emote is always a pill. The box turns a typed full address into a pill by matching it against the people in the chat. The server takes only a reference as the target, and the target must be in the chat.
- [x] Old message text is never rewritten: an old message shows the address as plain text, and an address in a message is plain text when shown and when opened for editing.
- [x] `comment_mentions` is dropped, with its writer. Nothing reads it.
- [x] An emote with free text after it, such as `/wave everyone`, is refused. An emote with no target, a bare `/wave`, is allowed (30 November).
- [x] A sent mention reads "@Name", and its copy gives "@Name", as in Slack (30 November).
- [x] The refusal sentences of the message box and of the server stay as they are (30 November).
- [x] Chat message search matches names only, the text the chat shows (30 November).

Calendar:

- [x] The attendee stamp `X-EIGEN-USER`, as a parameter on the attendee line, for new data.
- [x] The organizer line gets the id stamp too, and "is this event mine?" compares references.
- [x] A calendar share with an outside address is refused.
- [x] An invitation mailed from an own-domain address stays an invitation from outside: shown as the address, answered by mail.
- [x] The web guest list shows an attendee whose account is gone as "Anna Jansen (deleted)", with a remove button. A phone shows the plain address.
- [x] Where the mail lives elsewhere, an own-domain attendee address that never had a stamp gets the invitation by mail and nothing else. Only an address whose stamp names a deleted account gets nothing (30 November).
- [x] Eigen never mails an invitation to a mailbox it hosts. On a server that hosts its mail, the web guest field refuses an own-domain address that no member ever held: "No account with this address yet. Ask an admin to create it." A role address gets its own sentence. A phone line with one gets no copy and no mail (30 November).
- [x] If a client sends a stamp that names a live or former holder of the line's address, it is kept. A phone that strips the stamp on a move is a roadmap row (30 November).
- [x] The organizer gets no word of a guest's invitation mail that fails to leave. That is a roadmap row (30 November).
- [x] A person picked in the web form replaces a stored stamp that names a deleted account, in one save. An address that comes in bare, from a phone, inherits the stored stamp.
- [x] The linked copy in an attendee's Home on the same server carries the stamps of the attendees and the organizer. Nothing that leaves the Home carries a stamp: mail, the `.ics` export and a download.
- [x] A copy that came by mail links to the sender's address as an email reference, in `X-EIGEN-ORGANIZER-USER` and `X-EIGEN-CREATED-BY`. The field says where the answer goes: a Home or a mailbox (30 November).
- [x] The calendar invitation rules are written down intention first, each at its place, in [CALENDAR.md](../CALENDAR.md#an-invitation-reaches-a-member-as-a-copy-and-a-mailbox-as-mail) (30 November).
- [x] An invitation mailed from an own-domain address is answered by mail to the mailbox it came from, the named exception to "no mail goes to a stored own-domain address" (30 November).
- [x] The imported organizer is looked up once at the import and stamped when a member holds it; the takeover compares that stamp with the person who sends (30 November).
- [x] An address a deleted member held counts as nobody: the lookup for an added address stamps the former member's id when no living member holds it (30 November).

The update to 0.5.0:

- [x] 0.5.0 is a normal breaking update with versioned migrations.
- [x] Yes to the migrations of [5.13](#513-the-migrations-of-050) and the table `old_sheets` (29 November).
- [x] During the update every Home is opened, one by one, and converted at that moment, with the accounts as they are then. No table is kept for later lookups.
- [x] Every calendar is emptied at the update.
- [x] Emptying a calendar removes its events and its shares. A calendar keeps its name and its color. People share a calendar again when they need to.
- [x] When a database cannot be converted during the update, Eigen does not start until the file is repaired, its Home is moved out, or the update is rolled back.
- [x] 0.5.0 marks every document with its content format. One migration of a document's `data.db` writes format 1 into every document.
- [x] No code is written for a member who already has an address outside the member domain. None exists.
- [x] Every existing sheet is deleted in the same pass. The formula engine rewrite lands in 0.5.0 itself.
- [x] The identity merge into `develop` does not wait for the formula engine rewrite. No build that holds one without the other is released or deployed, eigen.is included (30 November).
- [x] Chat, comment and Stickies data keep their addresses, on every install, and read as written by outside guests.
- [x] On eigen.is only, scripts run by hand convert its chats, comment databases and card creators right after its update. No address on eigen.is ever had two holders, so there is no date check. The dry run proves it first. They convert the fields (author, whisper target, assignee, the target of a stored built-in emote), never the message text.
- [x] The eigen.is scripts convert the `creator` of every comment card, Stickies card and Stickies column. So "who made this card" keeps working there (30 November).
- [x] A rollback after the update and a restore of a backup from before 0.5.0 are not supported.

The order:

- [x] All inside 0.5.0: first the identity core, the most important part, which must be stable; then chat works fully (mentions, emotes, whispers); then calendar works.
- [x] SSO starts when the identity change is on `develop`, built by Tobias or by us. It ships in 0.5.0 if it is ready and reviewed in time, and otherwise in a 0.5.x; 0.5.0 does not wait for it (30 November).

SSO choices:

- [x] Old password accounts: an admin marks accounts "may use SSO". The provider's domain is proven with a DNS record. (Changed 1 December: an account that SSO creates is not marked, and removing a provider clears the marks on its domain. See [PROPOSAL_SSO.md § 11](PROPOSAL_SSO.md#11-the-owners-rulings).)
- [x] A member who signs in with SSO and is later made an admin is refused at the next SSO sign-in. The Admin app asks for a password at the promotion.
- [x] The owner route reads the provider's settings page itself, public addresses only. A setting in the server's environment allows a provider on a private network, from the first version.
- [x] 2FA required for the owner and admins: yes, but as its own item in the roadmap's Security pack, after the action that removes 2FA for a person who lost it. Not part of the identity change or of SSO.
- [x] An address change is refused in `user.update.before` until the address-change feature exists, and the admin role loses the `set-email` right until then.
- [x] The provider must give each person a `sub` that is never reused. Eigen cannot check it, so the provider screen and the docs say it.

# Part B: built on top, later

**Not part of the 0.5.0 work.** The owner asked two questions. Does the design fit several addresses per person? And how do I get all open comments assigned to me? Both fit. Both can be added after 0.5.0 without changing a stored format from Part A, because they only add tables.

## B1. Several addresses per person

Once a member is an id, an address is just a row that points to it. So a member can have several.

| Kind | Example | Proven by | Sign-in | Means "this person" at the border? |
|---|---|---|---|---|
| primary | anna@acme.com | the server (an admin, setup, or SSO made the account) | yes | **yes** |
| alias | a.jansen@acme.com, or an address the SSO provider sends | the server or the provider | no | **yes** |
| recovery | anna@gmail.com | the person, with a mailed code | no | **never** |

- **The primary stays where it is**: better-auth's `user.email`, which is unique and required. better-auth finds a sign-in by it. It is not copied into a second place, so there is one truth.
- **Extra addresses go in one new table in `users3.db`**, `user_address`: `userId`, `address`, `kind` (`alias` or `recovery`), `verifiedBy` (`admin`, `sso:<providerId>` or `code`), `createdAt`.
- **An alias is on a member domain**, like the primary. It is unique on the server and can never equal any `user.email`. The hooks in `auth.ts` check that in both directions.
- **A recovery address is outside every member domain.**
- **One function, `resolveAddress(address)`, is the border.** It looks at `user.email`, then at the alias rows. It never reads recovery rows. So a recovery address never gives access, and nobody can find out that anna@gmail.com belongs to an Eigen account.

**How SSO fits.** The provider's `sub` binds the login to the id. The address the provider sends is one more address of that person. If the provider later sends a new address for the same `sub`, the new one becomes `user.email` and the old one becomes an alias row with `verifiedBy = sso:<providerId>`.

**What it makes simple.** An address change is that same step, done by an admin. A domain move is that step for every account at once, after the new domain became a member domain. Nothing else is touched, because nothing else stores a member's address. (The fixes for Sara in [2.10](#210-how-each-problem-is-solved) are still needed, and mail delivery to an alias.)

### The recovery address: the first use

Today Eigen has no "forgot password". Only an admin or `./eigen reset-password` can reset (`resetUserPassword`).

1. Anna opens her account settings and types anna@gmail.com. She must type her password again (and her 2FA code if she uses 2FA).
2. Eigen mails a 6-digit code to anna@gmail.com. She types it. The address is stored with kind `recovery`.
3. Later she forgets her password. On the sign-in page she clicks "Forgot password?" and types her Eigen address.
4. Eigen mails a reset link to anna@gmail.com. The page always answers the same: "If this account has a recovery address, we sent a mail."
5. She sets a new password. As with every reset, she is signed out everywhere and her app passwords are revoked.

Security rules:

- **Never an identity.** It is never looked up by address: Eigen only goes from the account to its recovery address. If someone shares with anna@gmail.com, that is a guest. It has nothing to do with Anna's account.
- **Codes and links** work like the guest code (`guest-auth.ts`): stored hashed, single use, short-lived, wrong guesses counted.
- **Rate limits:** a few reset mails per account per hour, and a limit per IP address, like `checkOtpRateLimit`.
- **Tell the primary address** when a recovery address is added, changed or removed, and when a reset is asked for.
- **A waiting time:** a new recovery address works only after a day. A thief with an open session cannot add one and use it at once.
- **2FA stays.** A reset does not switch off 2FA. So a stolen recovery mailbox alone cannot enter an account with 2FA.
- **If the recovery mailbox is stolen and the account has no 2FA, the thief gets the account.** This is the price of the feature.
- **Owner and admins:** a recovery address only when 2FA is on. The owner also always has `./eigen reset-password`.
- **Not for** guests (no password) and SSO-only accounts (the provider resets). A server setting turns it off for everyone.

It would need the owner's yes for: the `user_address` table, and new routes (add, confirm, remove, ask for a reset, do the reset).

## B2. "All open comments assigned to me"

Today there is no such list. The assignee sits inside each document, and only an open document counts its own (`useAssignedCommentCount`).

With ids there is one clear place to put the answer: my own Home.

- A small table in the Home, `assigned_to_me`: `owner`, `item`, `thread`, `open`, `at`, and a snapshot of the document title. (Not named "pointers": `shared.db` once had a table `shared_pointers`.)
- The truth stays in the document (`comments.assignee`). The server already goes to the assignee's Home to send the notification (`propagateAssignment`). It writes the row in the same step.
- The list is then one query in my own Home, newest first.

Honest costs:

- The row must also be updated on resolve, reopen, reassign, delete, trash and when my access is taken away. Each is a relay message.
- The list can show the title and a link without opening the document. To show the comment text it must open it.
- The table can drift. A copy or a restore of a document does not write rows. A rebuild means a scan of everything I can reach.
- A guest's rows are gone with the cleaned-up Home.

It would need the owner's yes for: a new schema version of a Home database, and a list route. Mentions ("where was I mentioned") can use the same table later.

## B3. Noted during the rulings

Four things came up while the owner ruled. None is part of 0.5.0.

- **Extra member domains.** The owner adds a domain by hand, such as acme.nl beside acme.com. The rule of [2.4](#24-members-and-guests) stays as it is: the one function then answers yes for that domain too. Mail to such a domain only arrives when the server hosts it.
- **"This guest is now this member."** A tool for an admin that moves a guest's shares to a member once, by hand, with a person confirming it. It is the same kind of tool as "merge two people".
- **The names in an exported document.** [PROPOSAL_PORTABLE_DOCUMENTS.md](PROPOSAL_PORTABLE_DOCUMENTS.md) builds an export from its parts and does not copy the bytes on disk. So the export writes one more part, a list of every id the package names with the name and address at that moment, from the user list and the list of former members. On upload the importer reads it. Two things are designed then: an id in an uploaded file proves nothing and gives nobody rights, and the names of people from another server need a place, which is the moment a small list of people inside an imported file earns its place. That proposal still says a container names people by email, and it is updated when the identity change lands.
- **A board's history inside the document.** A plan to keep "Anna moved card X" and "Bob created column Y" in the document. The actors are references, and their names come from the same lookup as everything else. The column `creator` is kept for this.

## Words explained

- **Person id:** the fixed random code of one member (better-auth's `user.id`). It never changes and is never given to someone else.
- **Address:** an email address. A property of a person, not the person.
- **Member:** a person with a password or an SSO login. The address is always on a member domain.
- **Member domain:** a domain that belongs to this server. In 0.5.0 that is its mail domain. With SSO also each provider domain that passed its DNS check, kept in a list that only grows. One function answers it.
- **Guest:** an outside person who signs in with a code sent by mail, without a password. A guest never becomes a member.
- **Guest address:** every address that is not on a member domain.
- **Reference:** the short string that names who is meant: a person id, `team_<id>`, or an email. The only way a person is stored.
- **Border:** the places where an address comes in from outside and is translated: an address typed by hand in the share dialog, a calendar save from a phone, an incoming calendar reply, mail that gives access.
- **Home:** one owner's private data folder on the server.
- **Container:** a file that can travel, with its own small database: a document, a chat.
- **Former member:** a member whose account was deleted. The server keeps one row with the id, the name and the last address. It gives the name to show. It also stamps a calendar line with an address a deleted member held, so the line never names the next holder.
- **Token:** a mention stored in text as `<@id>` instead of a name.
- **Pill:** how a mention looks in the message box and in a message: the person's name as one unit.
- **Stamp:** an `X-EIGEN-*` fact in a stored calendar event that only the server can write.
- **Linked copy:** the copy of an invitation the server writes into an attendee's own Home.
- **Share registry:** a server-wide list of "this owner shares something with this guest address or team". It fills "Shared with me".
- **Cleanup:** the job that deletes guests who have not come for a long time.
- **Managed database:** a SQLite file the server opens through one layer that knows its layout version and runs its migrations.
- **The update pass:** the step at the first start of 0.5.0, before Eigen serves, that opens every Home once and converts it, with the accounts as they are then. It also deletes every sheet and empties every calendar. It has run when the share registry's database, `eigen.db`, is at version 2.
- **The eigen.is scripts:** the programs, run by hand once on eigen.is after its update, that convert its chats, comment databases and card creators. They are not part of a release.
- **SSO / OIDC:** signing in with your company account instead of an Eigen password.
- **`sub`:** the fixed id the company's login system gives each person.
- **Link (SSO):** attaching an SSO login to an account that already exists.
- **2FA:** a second step at sign-in, a code from an app or by mail.
- **Primary / alias / recovery address** (Part B): the address you sign in with; an extra address that also means you; a private outside address used only to mail a password-reset link.
- **Fails closed:** when something goes wrong, too few people get in, not too many.
- **DID / handle:** Bluesky's words for the permanent id and the changeable name.
