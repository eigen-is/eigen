# ACL System

> **TLDR:** Sharing in Drive works with access lists (ACLs). Any file or folder can carry a list of who may read it and who may write it, and a folder's list also counts for everything inside it. An entry names a person or a team by a reference: a member's id, a guest's address, or `team_` and the team's id. Every access check runs on the owner's side, against the owner's data. A recipient only gets a pointer in their own database, so the item shows under **Shared with me**. The check is `apps/api/src/lib/drive/acl.ts`, and the push to recipients is `apps/api/src/lib/drive/acl-propagation.ts`.

Everything a user stores lives in their Home, the data folder of one user or one team ([STORAGE.md](STORAGE.md)). Drive keeps files in mounts, and each file or folder is a path: a row in the mount's database. A path's owner always has full access. Everyone else gets in through one of three things: an entry in the path's own ACL, an entry on any folder above it, or the visibility of the path or any folder above it, which can open it to every signed-in user for reading or for writing, or to anyone with its link for reading, with no login at all. That visibility, called General access in the Share dialog, can carry an end date, after which it reads as private ([§ An end date closes General access as the row is read](#an-end-date-closes-general-access-as-the-row-is-read)). A team drive adds one rule: every member of the team counts as an owner.

Access only adds up. A child can grant more than its parent and can never take away what the parent gave. There is no deny entry, and no entry for the whole organization: a team covers that. This keeps the check to one walk over the path's breadcrumb, the chain of folders from the mount's root down to the path itself, stopping at the first one that lets the user in. A user's memberships, the list of teams they are in, decide whether a team entry matches.

When a user opens someone else's file, the route hands them the owner's drive wrapped in `SharedDrive`, which asks "may this user read or write this path" before every operation. The owner gets their own drive with no wrapper. A visitor, someone with no login who opens a public link, is no user at all and gets `LinkDrive`, which serves only the reads a link opens ([§ A public link opens a path to anyone without a login](#a-public-link-opens-a-path-to-anyone-without-a-login)).

The recipient still needs to find what was shared. So when an ACL changes, the owner's side pushes a small record into each recipient's own `shared.db`. This push is called propagation, and it is asynchronous: the save answers before every record has landed. The record never grants anything. A guest who has no account yet, or a team whose members change, is covered by the share registry: a server-wide list of "this owner shared something with this address or team". It is read when the guest signs in or someone joins the team, which is called reconciliation. A member needs no entry, because a share names a member by id, which only an account has.

Three rules sit on top. A client never sends a whole ACL: the route takes a delta, the entries to add and the ids to remove, and the server merges it, so two people sharing at once can't undo each other ([ACL Route](#acl-route)). An editor by name, someone whose write comes from ownership, a team or an ACL entry, can share onward and move the item, unless the path has `sharingRestricted` set, which keeps both to the owner. Write that comes only from `public-write` edits the content: it never changes who has access, moves the item to another folder or mails the people who have it ([Re-Share Prevention](#re-share-prevention)). And a part of a document has no sharing of its own ([§ A part of a document has no sharing of its own](#a-part-of-a-document-has-no-sharing-of-its-own)), so inviting someone to a chat inside a document shares the document ([Chat Invite Bubbling](#chat-invite-bubbling)).

The sections run in this order: the types and the check, the rules, visibility and its end date, public links and the routes a visitor reaches, who has access in effect, propagation and the registry, chat invites, and restricted sharing with the ACL route.

## Types

```typescript
type DriveACL = { id: Reference; read: boolean; write: boolean }  // a member's id, a guest's address or team_{id}
type DriveVisibility = 'private' | 'public-read' | 'public-write' | 'link'

// On DrivePath, beside visibility
visibilityExpiresAt: Date | null  // the stored end, kept after it passes
```

`DriveACL` and `DriveVisibility` are defined in `packages/lib/src/types/drive-access.ts`, `DrivePath` in `packages/lib/src/types/drive.ts`.

A share entry from before 0.5.0 names a person by address. The update pass converts each one with the accounts as they are at the update (`metadata.db` v11 in `apps/api/src/lib/mount/db-config.ts`, [DATABASE.md](DATABASE.md#the-update-pass-converts-every-home-once-before-the-server-listens)): a member's address becomes the member's id, an outside address stays as the guest's entry, and an address on a member domain that nobody holds is a deleted user's, so its entry goes, with a line in the log.

## Core Logic

**Files**: `packages/lib/src/types/drive-access.ts` and `apps/api/src/lib/drive/acl.ts`

Access held by name, from ownership, a team or an ACL entry, is one pure rule in lib, `holdsByName(chain, caller, permission)` with `aclGrants` beside it, so the API's checks and the browser's Move and Share answer it alike. `acl.ts` builds the rest on it and reads no settings: its caller says whether public links are on.

### canReadFromAncestors(chain, caller, publicLinks)

Walks a pre-fetched breadcrumb (root-first, ending at the path itself) and returns `true` on the first ancestor that grants access:

1. Owner → true
2. Team member (path owned by user's team) → true
3. An entry in a path's `acl` with `read: true` names the caller or a team they are in → true
4. Visibility `public-read` or `public-write`, or `link` while `publicLinks` is true (`grantsPublicRead`) → true
5. Default → false

Steps 1 to 3 are `holdsByName`. When the path or any folder above it is in the trash, only steps 1 and 2 count, for read and write alike: `holdsByName` skips the ACL of a trashed chain and the visibility check refuses it. So a trashed item is its owner's alone until it is restored ([SOFT-DELETE.md](SOFT-DELETE.md#trash-revokes-every-share-and-restore-re-shares-without-an-email)).

The `Drive.canRead(mountId, pathId, user, memberships?)` method fetches the breadcrumb and delegates to this function.

### canWriteFromAncestors

The same walk, checking `write` and `public-write`.

### aclGrants(acl, caller, permission)

Iterates ACL entries for the given permission and asks `isReference(entry.id, caller)` of each. A member's id matches only that member, a team's reference every member of the team, and an address only a guest signed in with that address. So a member's own address and a guest's account id match nothing, and an address left in old data never lets in today's holder of an own-domain mailbox. No other reference ever matches. The `Caller` is built once per check by `callerOf` (`lib/drive/acl.ts`).

### readerAccess(chain, caller, publicLinks)

What a signed-in reader may do with a path is one answer: `canRead`, `canWrite`, `live` (who gets the collab socket) and `priority` (the transform queue they wait in). `Drive.readerAccess` and the `SharedDrive` pass-through call it, and `getReaderAccess` (`lib/drive/get-drive.ts`) gives the visitor's answer when there is no user. The permissions route, the collab info route and the transform priority all read this one answer, so they can't disagree.

## Key Rules

- **Purely additive**: Read-only on child does NOT downgrade inherited write from parent
- **No deny**: No `{read: false}` mechanism
- **A share is stored even when a folder above gives the same**: whoever is named on an item keeps it when the folder's sharing ends, whichever was shared first, and gets the usual notice. Only an entry for the drive's owner, a person or a team, is left out (`Drive.updateACLDelta`). So one person can hold a weaker entry on the item than on the folder, and the Share dialog says so ([§ A person's row in Share also says what a folder gives them](#a-persons-row-in-share-also-says-what-a-folder-gives-them))
- **An address becomes a reference at the border**: a typed address is a member's id when a member holds it, and stays the address otherwise, as a guest's entry. An address on a member domain that no member holds is refused (`acceptReference`, `apps/api/src/lib/user/references.ts`), so no entry names an own-domain address
- **Team ACL**: Additive with user ACL
- **No org-level ACL**: `parseReference` reads an `org_` reference, but the ACL route refuses one and `isReference` matches nobody to it. Org-wide sharing is not implemented; use teams instead
- **The root folder has no ACL**: `Drive.updateACLDelta` refuses a mount's root with 403
- **A move needs write on the item, on the folder it leaves and on the folder it lands in** (`SharedDrive.movePath`), as a rename needs write on the folder. Otherwise an editor of one file could pull it out of a folder they can't change, into one where more people see it. The write on the item must be held by name (`requireMove`), because in a folder the mover holds by name the item would be theirs to share, and on an item with `sharingRestricted` only an owner may move it, as only an owner may share it ([Re-Share Prevention](#re-share-prevention)). A WebDAV MOVE that keeps the item's folder is a rename and asks only write on that folder ([WEBDAV.md](WEBDAV.md#move-and-copy-stay-inside-one-mount))

## A part of a document has no sharing of its own

A part is anything inside a document or a chat, such as its `data.db`, a saved version, a comment thread or a picture in `media/`. Who reaches it is decided by the whole document and the folders above it, because no screen lists the grants on parts. With one, an editor who may not share a document could open its `data.db` to themselves and keep reading it, deleted text included, after the owner removed them. So `Drive.updateACLDelta` answers 400 "Share the document itself, not a part of it" when a change to a part adds an entry or sets a visibility other than `private`, for the owner too. Removing an entry and setting `private` still work, so a stored grant can be taken away, and a person it names can leave it.

Accepted: a grant stored on a part before this rule still lets its people in until it is removed, as the read checks count every entry and visibility in the chain. It is removed through the [ACL route](#acl-route) with the part's id. This read-only query on a mount's `metadata.db` lists them:

```sql
SELECT id, parentId, name, acl, visibility FROM paths WHERE inDocument = 1 AND (acl IS NOT NULL OR visibility <> 'private');
```

Reopen if a server turns out to hold such grants: the read checks could then ignore what a part carries.

## Visibility

| Value          | Effect                    |
|----------------|---------------------------|
| `private`      | Only named users + owner  |
| `public-read`  | Every signed-in user can read |
| `public-write` | Every signed-in user can read and write |
| `link`         | Anyone with the URL can read, signed in or not, while public links are on |

`public-read` and `public-write` need a session: every route that serves them asks for one, so they never reach a visitor.

A folder's visibility also counts for everything inside it, so an item whose own value is `private` can still be open. Share and the details pane therefore name the folder that opens it, and the **Shared with** column shows its icon ([§ General access in Share also says what a folder gives](#general-access-in-share-also-says-what-a-folder-gives)).

## An end date closes General access as the row is read

Every value but `private` can carry an end date, which whoever may change sharing sets in the Share dialog. It is the `visibilityExpiresAt` column on `paths` (`metadata.db` v16), in Unix seconds like every other `paths` timestamp. The dialog stores the moment the chosen last day ends, the local midnight that starts the next day, so the server compares two moments and needs no time zone. There is no date by default, and none on a person's entry.

**`Mount.toDrivePath` is the one place the date is read.** Every read of a row goes through it: a path, a listing, a breadcrumb, the trash, the search index. A stored access whose date has passed comes out as `visibility: 'private'` with its date, and as the server never stores a date on `private`, that pair means an access that expired. So every check sees the item closed with no case of its own, `canReadFromAncestors`, `canWriteFromAncestors`, `canReadByLink` and `LinkDrive`, `readerAccess`, `findChatsByMembers`, WebDAV and the browser among them, and nothing runs at the date: no sweep, no event, no notice. `checkAccessForEmails` also treats a General access that still has a date as no access, so a mail send grants the recipient an entry that outlasts the date. A job at the date would be a second mechanism with a window in which the access is still open, and a write into every Home. `LinkDrive` blanks a path's `acl` for a visitor and keeps both fields, as a visitor reaches only a path whose link is live and the date says nothing about who has access.

**Nothing writes a read `DrivePath`'s `visibility` back to its row.** The row holds what the owner chose and the `DrivePath` what is in effect now; only `Drive.updateACLDelta` writes the column. A write-back would store an ended access as `private` and lose the line that says it ended. Keep it so.

**The date is a column, not a key in `details`.** `details` is an untyped bag that a WebDAV PROPPATCH (`updatePathDetails`), an upload and a copy replace whole, so an editor through `public-write` could wipe the date. And after a rollback a build that knows no date would ignore the key and quietly reopen the access. A build from before v16 refuses the newer database, and `./eigen rollback` restores the backup from before the update ([BACKUP.md](BACKUP.md#a-rollback-keeps-the-data-when-the-build-before-opens-it)).

Accepted: a tab already open keeps what it loaded. A reader who is not live, a visitor included, sees the item until their next fetch, which is refused, while a live reader's socket closes at its next 15 s check ([§ Share Propagation](#share-propagation)). Pushing at the date needs a job at the date. Reopen if an open page must close at the minute.

Accepted: a Share dialog left open past the date still shows the access as live. A Save there that sends the access with the date it shows, such as a role switch, answers 400 "The end date must be in the future" and changes nothing, while one that picks another day or another access opens it again, as a pick does. Reopen if sharers trip over the 400.

Accepted: the route takes any form `t.Date()` parses, such as a bare year, and any year up to 275760. Only someone who may share can send one, and the worst it does is keep the access open as long as no date would. Reopen if a client other than the dialog sets dates.

Accepted: the date ends only the item's own General access. A folder above with an open access of its own keeps the item open, as access only adds up. Reopen if owners expect a dated item inside a public folder to close.

Accepted: an ended date stays in the row until the next change to General access, so the dialog can say "Access expired on 20 Jan 2027". A change to the people keeps it, and clearing it at the date needs a write nothing makes. Reopen if anything reads the column outside `toDrivePath` and `checkAccessForEmails`.

Accepted: the last day is the day in the time zone of the browser that saved it. A reader west of it sees the access end earlier on their own clock, and a reader east of it sees it end on the morning after. Storing one moment keeps time zones off the server. Reopen if people in other time zones report it.

Accepted: only General access has an end date. A person's entry has none, and an admin sets no maximum, by the owner's ruling. A date per person brings most of the lazy costs, such as an open tab or a shared folder above that keeps the person in, and a gap of its own: a mail send or a chat invite that names the person again adds an entry with no date. Dropbox, Proton and Microsoft's newest sharing design date links only. Reopen if owners need to give one person access for a time, or an admin must cap how long an open access lasts.

## A public link opens a path to anyone without a login

The link is the item's ordinary URL, the one in the address bar, so an item has one URL for members and visitors alike. `Mount` makes every path id with `crypto.randomUUID()`, 122 random bits, so the URL is the secret; the owner id and the mount id add nothing to it, and choosing another General access closes it. A key in a second URL was the alternative: it needs an ACL entry kind of its own, a cookie and an entry route without a login, and gives one item two links. A visitor carries nothing, so an `<img>`, a media request and the state fetch are plain requests to the item's URL.

**A visitor is no user and holds no session.** A link made into a guest account with a real session would reach better-auth's own routes, every route that only refuses a guest, chat notifications and the bell, and keeping it out of them would be a denylist, where one forgotten route is a leak. A request without a session reaches a route only when that route opts in ([A route answers a visitor only when it says linkAuth](#a-route-answers-a-visitor-only-when-it-says-linkauth)). It is no stand-in user either: one would flow into `getSharedDrive`, the memberships lookup, Recent and every `actor` argument.

Accepted: the URL is a bearer token. It travels through browser history, chat previews, forwarded mail and logs, as an operator's own web server log, the `[slow]` line in `app.ts` and `[collab] open path=` hold path ids. There is no Reset link: choosing the link again, a restore from the trash, turning the switch off and on, or a backup restore from when it was public all open the same URL. A password or a reset needs a stored key, a cookie and an entry route of its own; reopen if owners ask for one.

Accepted: a reader learns the id of the folder above what they can read, from its `parentId`, a visitor as a signed-in sharee does, and a move between a private folder and a shared one tells the shared folder's readers the private folder's id in its history line and live event. The id opens nothing while that folder is private, and a public folder is open to everyone who knows its id. Hiding parent ids would split the one chain rule both sides use; reopen if a folder's id must stay secret from the readers beside it.

**Signed in, `link` reads as `public-read`.** `grantsPublicRead` answers true for it, so `canReadFromAncestors` and `checkAccessForEmails` (`lib/drive/sharing.ts`) need no case of their own, and no write follows from it.

**A raw database is a live reader's alone.** `isRawDatabase(chain)` in `lib/drive/acl.ts` names a container's own database, such as a document's `data.db` and `comments.db` or a comment thread's `data.db` (`isContainerDatabase`), and a saved version in the `versions/` folder of a document, a comment thread or a standalone chat. Each keeps what a reader is not shown: the stored update rows hold text an author deleted, a version holds the text or the messages as they were, and a chat's rows hold whispers to others. So `canReadFromAncestors` refuses one to a reader who reads it only through its visibility and may not write it, the reader whose `readerAccess` is not `live`. Every check that asks it follows, such as path info, a download, a preview, a breadcrumb and WebDAV. `SharedDrive.getFolderContents` leaves them out of a listing for such a reader, and decides `live` once for the folder. Everything else inside a document stays readable: its `media/`, its `chat/` folder, each thread with its `media/`, and the `versions/` folder itself, so the comments, the threads and their attachments keep working. The server still reads the databases for them, such as the merged state, an export, a preview and the comment index, whose `SharedDrive.withDatabase` asks for read on the document. A reader by name, anyone who may write, the owner and the team are unchanged.

**A reader who is not live copies nothing that holds a raw database.** A copy writes the raw databases under its source, so for such a reader `SharedDrive.copyPaths` and `copyPathOver` hand the copy a check, which `Drive` runs with `isRawDatabase` on the tree it has just listed and is about to write, before anything is written or replaced. It answers 403 "Only people with access can copy this document" when the source is a raw database or holds one anywhere below it, such as the `data.db` of a document, a comment thread or a standalone chat, or a saved version in a `versions/` folder. A document that lands in the folder during the copy is either in that tree or not copied. The target folder is checked first, so a reader refused on both counts gets the target's error. A plain file still copies, and so does a document's `media/`. Accepted: the client still offers Copy to… for a document to them, and the server's 403 is the answer. Drive's menus don't know whether a reader is live, and the refusal says why. Reopen if link readers keep meeting it. Accepted: the check reads the source's breadcrumb after the listing, so a source deleted for good in between has none and passes unchecked. Nothing is copied then: `copyFile` reads each file's row again, which stops the copy, and a copy that throws removes what it made. Reopen if a copy ever writes from its listing alone.

Accepted: someone who reads a plain file through a link can copy it into their own drive and give the copy a link of its own. Whoever reads a file can download it and upload it again, so refusing the copy would protect nothing. Reopen if a link ever means view without download.

**A visitor is checked by `canReadByLink(chain)`**, a pure function beside `canReadFromAncestors`. It answers the index of the highest path in the breadcrumb with `link`, or null. It refuses a chain in the trash, and it holds an allow-list rather than a deny-list: from the public path down every step is a folder, and the last may be a file or a collab document; past a collab document only its `media/` folder and a file in it. So a folder's link covers everything below it, a private subfolder included, and a chat, a document's databases and any path type added later stay closed. The shape is the visitor's own and narrower than `isRawDatabase`, the rule a signed-in reader who is not live meets: it also keeps a document's `chat/` and `versions/` closed, as a visitor gets no comment threads. There is no write variant, because no route a visitor reaches writes.

**`LinkDrive` (`apps/api/src/lib/drive/link-drive.ts`) is the third drive a route can hold, beside the owner's `Drive` and `SharedDrive`.** It runs the rule before each read and refuses every path alike, with a 403 or `canRead`'s false, so a visitor can't tell a private path from a missing one. It hands out every path with `acl: null`, starts a breadcrumb at the public path and filters a listing by the rule. So Drive's list draws a visitor no Shared with column, while Owner stays, as the public `/p/users` route names the owner by id to anyone, with no address. It opens the owner's drive at its first read and keeps it for as long as it lives, as a `SharedDrive` does, while the rule and the server switch are asked on every read: opening it again could wait for a Home that closes, and so for a lock the reader itself holds. A route opts in with the `linkAuth` macro (`routes/auth.ts`) and gets its drive from `getReadDrive`; [ARCHITECTURE.md § Drive Architecture](ARCHITECTURE.md#drive-architecture) has all three. Accepted: while public links are on, an unknown owner or mount answers 404 before the rule runs, so a visitor can tell an owner id that exists from one that doesn't. Owner ids are random better-auth ids and a personal mount is always `default`, so the answer says nothing about any path. Reopen if owner ids become guessable.

Accepted: every signed-in reader gets the access lists of what they can read, in a folder's listing and from the `effective-members` route, also someone who reads only through a link. Only a visitor without a login gets none. An entry is a reference, but a guest's reference is their address, and the signed-in lookup (`POST /users/lookup`) gives a member's name and address, so the reader learns who has access. The Share dialog shows that list to everyone who can open the item. Reopen if an access list must be hidden from some of its readers.

**The server switch closes every link for everyone.** `sharing.publicLinks` is on by default and never on a demo server: `arePublicLinksEnabled()` in `lib/config/server-settings.ts` ([SERVER-SETTINGS.md](SERVER-SETTINGS.md)). `LinkDrive` refuses every path while it is off, before it opens the owner's Home, so with links off a request with no login opens no Home and an unknown owner answers 403, and `grantsPublicRead` counts `link` only while it is on, so a signed-in non-member or a guest loses the read too. People with an ACL entry, the owner and the team keep theirs. The stored value stays, so turning the switch on opens the same URLs again.

**`Drive.updateACLDelta` is the one place that refuses a new link**: 403 while public links are off, and 400 on anything but a file, a folder or a collab document (`canHaveLink`). A path that already has `link` saves as before, so its people can still be changed, or the link closed, while the switch is off. An ended link counts as new there, as its `DrivePath` reads `private`. Who may turn a link on is who may make any sharing change: write by name, and the owner when sharing is restricted ([Re-Share Prevention](#re-share-prevention)).

The browser reads the same switch from `GET /p/config`. While it is off, the details pane, a viewer's Share dialog and the **Shared with** column count no link, so an item with nothing else reads Restricted, and its row shows no icon. The dialog of someone who may change it still shows the item's own link, with a note that it opens nothing, so they can close it.

## A route answers a visitor only when it says linkAuth

`routes/auth.ts` has two macros a route can name. `auth: true` resolves `user: User` and answers 401 without a session. `linkAuth: true` resolves `User | null` and goes on. Both answer 403 to a session that [must set up 2FA first](SERVER-SETTINGS.md#required-2fa-leaves-a-session-only-the-setup). It is built on a third macro, `optionalAuth`, because an Elysia macro's hook sees only what a macro it builds on resolved; no route names `optionalAuth` itself. A route fails closed in two ways: a route nobody touched says `auth: true`, and a `linkAuth` handler holds a `User | null`, which `getSharedDrive` does not take, so it gets `getReadDrive(ownerId, user)`, a `SharedDrive` for a user and a `LinkDrive` for a visitor, and can call only the reads all three drives share. The routes that report rights, the permissions route and the collab info route, ask `getReaderAccess` instead. A login decides, never a per-path choice.

Fifteen reads opt in, each resolving every path id of its request through the drive, so each runs the rule for that path: a path, a folder listing, a breadcrumb, the permissions, a download and an embed with byte ranges, a zip of several paths, the five previews, a thumbnail, and a document's collab info and stored state ([COLLAB.md § A reader who is not live loads the stored state over HTTP](COLLAB.md#a-reader-who-is-not-live-loads-the-stored-state-over-http)). Everything else stays closed, the collab socket, the export, the access list, the history, versions, chats and the comment index among them. `apps/api/src/test/acl/link-routes.test.ts` holds that against its list: it walks the app's route table and expects every other route to answer 401 without a login, or the 422 of a route that validates its input first, and it reads the route files and expects `linkAuth: true` on exactly the listed routes, so a new route is closed until someone adds it there.

The zip (`POST /drive/:ownerId/:mountId/path/download`, `serveZip` in `apps/api/src/lib/drive/zip-download.ts`) is the one that reads on after its first check. It resolves each picked id through the caller's drive, lists each folder through it and resolves each file through it again right before the file is read, and takes only a file's bytes from the mount. So access that ends during the download, such as a share withdrawn or a file moved to a private folder, keeps out every file and folder not reached yet, and the note has one line for those and for what was deleted. A listing that leaves something out, such as a visitor's of a chat, also keeps it out of the zip and of its note. A picked id the caller may not read is only counted in the note, and the file takes the name of the folder around the picks only when the caller may read that folder. The download also ends with the session that asked for it, the owner's included, as a collab socket does: the walk reads the session's row with `getSessionUser` before each item, and one that is gone, such as after a sign-out or a deleted account, ends the download with an error instead of a line in the note. A visitor has no session, so only the link rule and the Home end theirs. Compress (`compressPaths`) reads through the same walk, and needs a login and, when it starts, write access to the folder its zip lands in. Accepted: the file being sent when the access or the session ends is finished. Reopen if a running download must be cut off.

A request without a user gets `X-Robots-Tag: noindex` and `Cache-Control: no-store` on every answer, a returned `Response` included: a link is no page for a search engine, and a shared computer's cache must not keep what a closed link showed. `scripts/check-standards.ts` reads `linkAuth` as it reads `auth` for its `:ownerId` gate.

Accepted: any request without a login opens the Home its URL names on every opt-in route, with only the per-IP rate limit in `app.ts` in front, so many addresses can each open a Home and read a few rows. Reopen if visitor traffic shows up in Home churn.

## A link lives and dies with its path's row

A link is one value in one row, with its end date beside it, so both follow the path with no sweep and no cleanup. A trash closes the link, since the rule refuses a chain in the trash, and a restore opens the same URL again with the same date; a restore after the date reads Restricted. A move stays in its mount and keeps the row, so the URL and the date hold, while a path moved out of a public folder is closed. A copy is a new row with the default `private` and no date. A delete for good, or a deleted owner or team, takes the row or the Home with it.

## Effective Members

`Drive.getEffectiveMembers(mountId, pathId)` resolves all users with effective access to a path by walking the breadcrumb and collecting ACL entries from all ancestors. A team is expanded to its members through `resolveReference`, and an outside address counts as itself. The owner is always included with full permissions, and on a team drive so is every team member. Deduplicated by reference (most permissive wins). Returns `{ref, read, write}[]` with no address: a reader that shows or mails one asks for today's address, `usePeople` in the browser and `resolveReference` on the server, so Email collaborators mails nobody for a former member or an own-domain address left in a share. It does not count public visibility.

```
GET /drive/:ownerId/:mountId/path/:pathId/effective-members
```

Used by:

- `useChatRoom`: resolves room members for embedded chats (where the chat has no direct ACL)
- `loadedReaders` and `broadcastToOwnerAndMembers` (`apps/api/src/lib/drive/sse-events.ts`): a `ChatRoom` hands the first its effective members who may read, and the second sends its SSE events to those whose Home is loaded

## Share Propagation

Push-based sharing for Drive and Calendar. On share: resolve each reference to the accounts behind it now, and write to each recipient's DB. An address or a team also gets a share registry entry, for a guest who signs in later and for whoever joins the team. On a guest's sign-in or a team join: pull from the registry to reconcile missed shares.

`Drive.updateACLDelta` awaits the target resolution and its registry writes, because they are the durable record for a guest without an account yet and for a team's later members. The pushes to recipient homes run after the request (`pushToHomes` in `home-relay.ts`). `propagateSharedPathChange` keeps them in order per path, since an out-of-order add and revoke would bring a removed share back. Only a change to the ACL pushes: a rename, a move, a content write, a trash and a restore send nothing, because the recipient's row only names the path ([§ Shared with me reads each path from its owner](#shared-with-me-reads-each-path-from-its-owner)). Two changes to one path's ACL run one at a time, in the order they came, under the path's ACL lock (`Mount.withAclLock`), which comes before every other mount lock ([STORAGE.md](STORAGE.md#on-local-a-key-is-a-name-path-so-renames-lock-the-whole-tree)). A trash takes its item's ACL lock too. A fan-out delivers to one home at a time. It waits for the one before it on the same path, and a delivery to a closed home waits for one of the build slots every relay open shares ([SCALABILITY.md](SCALABILITY.md#reads-across-many-homes-go-through-getfromhomes)), but never for another fan-out's deliveries. An open is synchronous, so opening many together costs the same CPU and ends in the same file descriptors, but it stops the event loop for the whole fan-out: in the API image, 500 closed user Homes took about 1.5 s and 9,000 fds either way, with a longest gap of about 1.2 s opened together and about 15 ms one at a time. A delivery that hangs holds only the rest of its own fan-out, and the later changes to its path. Nothing retries a delivery, so a crash loses those still in flight ([SCALABILITY.md](SCALABILITY.md#a-relay-message-in-flight-is-lost-on-a-crash)).

Only a live reader holds a collab socket: someone signed in who reads the document by name or may write it (`readerAccess`'s `live`). The socket re-checks that every 15 s and closes when it is gone, so a revoke reaches an open document within 15 s, not at the next reconnect, and write goes with the next frame: [COLLAB.md](COLLAB.md#live-reading-and-the-session-are-checked-at-open-and-every-15-s-write-on-every-edit). Anyone else who reads a document loads its stored state over HTTP and meets a revoke at their next fetch ([COLLAB.md § A reader who is not live](COLLAB.md#a-reader-who-is-not-live-loads-the-stored-state-over-http)).

A change that keeps read but moves write, a writer made a viewer or the reverse, reaches an open document through its info query: every ACL event, `DRIVE_ACL_UPDATED` included, refreshes the `collabKeys` info of every open document in the path's mount once the Drive burst ends (`invalidateDriveChanged`), as a folder's change reaches the documents below it. The editor then follows its new `canWrite` without a reload, unless an edit was still on its way: the server refuses that one and closes the socket, which reloads the tab, while a reader who gets write has the socket closed and reconnected, with no reload ([COLLAB.md](COLLAB.md#live-reading-and-the-session-are-checked-at-open-and-every-15-s-write-on-every-edit)); Docs' editors in [DOCS.md](DOCS.md#one-factory-builds-the-bodys-editor-every-bands-and-each-storys). A tab that got in through the path's visibility is not an ACL recipient and hears no event. Through "Anyone signed in with the link, can edit" it is live, so a narrowed visibility closes its socket at the next 15 s tick or its next edit, and the tab reloads. Any other such tab has no socket and can't write.

### Model

**Direct push (on share):**

1. Resolve each reference through `resolveReference` (a member's id → that member, a team → its members, an address → its guest, if one exists), from both the old and the new ACL so a removed user hears about it. A former member and an own-domain address resolve to nobody
2. For each resolved user: the [home relay](SCALABILITY.md#every-cross-home-call-goes-through-the-relay) pushes the change into the recipient's `shared.db` (`receiveSharedPathChange`)
3. For every address and every team, resolved or not: write to the share registry, for a guest who signs in later and for future team members

**Pull (on account/team join):**

1. Query the share registry for entries targeting the guest's address, or the team that was joined
2. For each `fromUserId`: read the shared resources from that owner's home through the home relay's `getFromHomes`
3. Write to own DB. Registry entries are never consumed: they stay for future team members and for a guest who signs in again

### Share Registry

**Database**: `data/server/eigen.db` (server-level, `ManagedDatabase`)

| Column             | Type | Description                                     |
|--------------------|------|-------------------------------------------------|
| `fromUserId`       | TEXT | Resource owner (Home that owns the file/calendar) |
| `targetIdentifier` | TEXT | A guest's address, in its one spelling ([IDENTITY.md](IDENTITY.md#every-spelling-of-an-address-is-one-person)), or `team_{id}` |

PK: `(fromUserId, targetIdentifier)`. No share data, just the pair. The update pass builds the registry again from the shares in every Home ([DATABASE.md](DATABASE.md#the-update-pass-converts-every-home-once-before-the-server-listens)), and that write marks the pass as done.

**Write rules:**

- A member's id → push directly, no registry
- An address → always write to the registry, and push to its guest when one exists
- A team → push to members + always write to the registry
- A revoke leaves the entry. Reconciliation re-reads the owner's current shares, so a stale entry delivers nothing. What it still admits is in [GUEST-ACCESS.md](GUEST-ACCESS.md#a-revoked-share-leaves-its-registry-entry)

### Reconciliation

**Triggers:**

- **Guest signs in**: every successful OTP verification ([GUEST-ACCESS.md](GUEST-ACCESS.md))
- **Team member added**: `organizationHooks.afterAddTeamMember` on the `organization()` plugin in `apps/api/src/lib/auth/auth.ts`, and the org join itself for the default team, since `addMember` skips that hook ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#every-new-user-joins-the-default-team))
- **Member restored from a backup**: `restoreHome` (`apps/api/src/lib/backup/restore.ts`), for each of their teams, since the restored home lacks what those teams were given after the backup ([BACKUP.md](BACKUP.md#a-restore-deletes-nothing-and-writes-identity-last))

Each trigger calls `reconcileShares(user, teamId?)` (`apps/api/src/lib/share/reconciliation.ts`), which reads the registry for the user's own reference, or for the `team_<id>` it is given. The registry holds a user's own reference only for a guest, whose reference is their address. A new member's account waits for no share, since a share names a member by an id that exists only once the account does. Per source it asks the owner's home, through the home relay's `getFromHomes`:

1. `'drive:shared-with'`: shared drive paths
2. `'calendar:shared-with'`: shared calendar entries, with the strongest permission the user holds by their id or through any of their teams. A member who joins a team may hold a share by name already, so asking for the team alone would store a weaker permission. A calendar share names a member or a team and never an address ([CALENDAR.md](CALENDAR.md#sharing-is-pushed-and-team-calendars-are-off-by-default)), so only a team join or a restore pulls calendars.

The drive read (`Drive.getAllSharedWith`) includes paths in the trash, because a restore pushes nothing: a newcomer who arrives while a shared path or a folder above it is in the trash gets the row and the notice then, and the path shows in **Shared with me** from the restore on. Every other reader of the owner's shared paths, such as `/shared/by-me` and `Drive.getSharedWith`, leaves trashed paths out.

Every delivery goes through `pushToHomes`, which opens the user's home for that one message, and one that fails is logged while the run goes on with the rest. So a home that goes idle and closes during a slow read reopens for the next delivery, and the run holds no Home of its own. A source that fails or does not open within the relay's deadline is left out of that run, which is accepted: a guest reconciles again at each sign-in, while a member reconciles a team only when they join it or are restored. A guest's home has no calendar, so a guest runs no calendar read: it scans the owner's calendar, and the relay would drop the result.

A source can be a team: a share on a team drive path records `team_<id>` as `fromUserId`. Reconciliation resolves it through the team (`getTeam`), not as a user id, and delivers drive paths only, attributed to the team name. Without this, a guest granted a team-owned document gets in but never sees it in **Shared with me**, and neither does a user who joins a granted team later.

User deletion cleans the registry: see [ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#deleting-a-user-runs-one-teardown-from-every-entry-point).

### Shared with me reads each path from its owner

A row of `shared_paths` in the recipient's `shared.db` holds only the owner, the mount, the path id and `sharedAt`, the time of the first push. A push whose ACL lets the recipient read adds the row if it is missing, with the bell notice, and one that no longer does deletes it, with the "removed your access" notice. The path's owner never gets a row (`receiveSharedPathChange`), also when they share it with a team they are in. A member of the team that owns the path gets one like anybody else when it is shared with them by name or through another team, so it lists beside the team drive and is still there when they leave the team. Whoever makes a change gets no notice of it, such as someone who shares with a team they are in, though the row is stored. A push for a row the home already holds, such as a viewer made an editor, changes nothing and keeps `sharedAt`.

Accepted: a member of the owning team sees three oddities, none of which opens or closes a file. A share withdrawn from them says "removed your access" though the team drive still shows the path. A path shared with another team they have left stays listed after that share is withdrawn, as no push reaches them and they may still read it. And a share by name that has no row, because the member got it from a build that stored none, lists and notifies at the next change to that path's sharing. Reopen if people ask about one.

`listSharedWithMe` (`apps/api/src/lib/drive/shared-with-me.ts`) reads the rows and asks every owner at once through `readVisiblePaths` in the same file, the read Recent uses ([STORAGE.md](STORAGE.md#a-load-asks-each-owner-whether-the-user-may-still-see-the-path)). Each owner answers with its paths as they are now, so the list shows the current name, folder, size and thumbnail, oldest share first. The owner's side decides what shows: `Drive.getVisiblePaths` leaves out a path that is deleted, in the trash or inside a document, and one the user may no longer read through its chain of folders. The row grants nothing. The listings of one type (`Drive.getMimeTypeContents`) and the chat finder read the same list, passing the type prefix along so each owner answers only the paths of that type. A load costs one read per distinct owner, and the table has no cap.

So a trash and a restore push nothing and send the recipient no "shared with you" or "removed your access" notice: the row stays, the path leaves the list while it is in the trash and returns after the restore with its `sharedAt`. Open tabs still hear both, because the path's own events reach everyone who can read it, and a folder's events also reach everyone who can read a path below it ([SSE.md](SSE.md#a-drive-event-reaches-everyone-who-can-read-the-path)). Whoever watches the path or a folder above it still gets the trash and restore notices (`notifyWatchers`).

A read never deletes a row. The row of a path deleted for good, or of a deleted user or team, stays and lists nothing: deleting an owner reaches into no other home, and `getFromHomes` skips an owner whose Home answers 404 on opening, which is a gone owner or one being deleted. An owner whose home fails, such as a lookup that fails while it opens, or whose home does not open within the relay's deadline, is logged and left out of that one listing, which still answers 200. A restored owner's paths show again at the next load. The Watched view asks the owners in `listSharedOwnerIds` the same way, and every team of the user. A watch outlives a revoked share, so `Drive.getWatches` leaves out a watched path the user can no longer read, for every caller, the owner's own drive included. The user's own drive is read directly, so a failure there fails the Watched request.

A part of a document cannot be shared on its own, and one with a grant from before that rule does not list ([§ A part of a document has no sharing of its own](#a-part-of-a-document-has-no-sharing-of-its-own)).

### Shared by me lists what each item shares itself

**Shared by me** answers "what did I open to others", so it lists every path of the owner's own drive with an entry in its own ACL or a General access other than Restricted (`Drive.getSharedPathsByMe`). An item that is open only through a folder is not listed, since the folder is. Only an access in force counts. One past its end date reads as private through `toDrivePath`, and a link counts only while public links are on, by the same `grantsPublicRead` as every read check. The stored link stays, so turning public links on lists the item again. A path in the trash is left out, and so is a part of a document, also one with a grant from before parts lost their sharing.

The query reads the whole `paths` table without an index, which takes 30 to 45 ms at 170,000 rows. The trashed rows are dropped in code: with `trashedAt IS NULL` in the SQL, SQLite picks a partial index and looks up every row one by one, which takes 290 ms.

### An ACL entry naming a deleted person stays

A deletion leaves the entries naming that person on other owners' paths on purpose, so a user restored from a backup, who keeps their id, gets their shares back. An entry names a member by id, so a new account with the same address gets a new id and inherits nothing. The Share dialog shows the old entry as the former member's name with "(deleted)", and Email collaborators and share mail skip it, since `resolveReference` finds no account. A deleted guest's entries name the address, so whoever signs in with that address as a guest gets them, which is what a guest is.

### Share Emails

`propagateSharedPathChange` (`apps/api/src/lib/drive/acl-propagation.ts`) mails every reference newly added to an ACL, when the change has an actor: a member at today's address, an outside address as it is. A team, a former member and an address on a member domain get no mail, because the last would reach whoever holds the mailbox now. The gate is per recipient: `notifications.email.guestOnAclAdd` for an address, `notifications.email.userOnAclAdd` for a member. Callers that send their own invite pass `suppressShareEmail`. `'registered'` suppresses mail to everyone with an account, a guest included: an address with no account still gets the invite, because that mail is the only way in. `'all'` suppresses both, for a grant whose own message carries the invite link (a mail send). The mails leave one after another in the background, since each opens a connection and a mail server that takes few at once refuses the rest; the request waits for none of them, and one that fails is only logged. Accepted: a mail server that hangs holds up the later mails of that share, and a restart loses the ones still waiting after the shutdown's 10 s. Both settings live in [SERVER-SETTINGS.md](SERVER-SETTINGS.md).

### Pull Routes

Reconciliation reads through the home relay's `getFromHomes`. One route answers from the same reads, returning only the caller's own calendar shares on that owner:

```
GET /calendar/:ownerId/shared-with-me
```

The fan-out runs only when a share changes, which is rare. The data stays in the owner's Home, and recipients read it on demand, so the cost stays small.

## Chat Invite Bubbling

Inviting someone to an embedded chat (one living inside a doc, stickies, slides, sheets or vector container) sets ACL on the **container document**, not on the chat. A dedicated endpoint resolves the container server-side and merges the entry there:

```
POST /chat/:ownerId/:mountId/:chatId/invite
Body: { member: string }
Returns: { alreadyHasAccess: boolean, targetPathId: string }
```

Route in `apps/api/src/routes/chat.ts`, calling `inviteToChat` on the drive `getSharedDrive` gives. For someone else's Home, `SharedDrive.inviteToChat` checks the caller and passes its own user on to `Drive.inviteToChat` as the actor, so propagation can attribute the share and send the invite mail.

### Why Not Set ACL on the Chat Directly

An embedded chat has no sharing of its own; it inherits from the container, and the server refuses an entry on it ([§ A part of a document has no sharing of its own](#a-part-of-a-document-has-no-sharing-of-its-own)). A client cannot reliably see (or safely rewrite) the container's ACL. Resolving the container server-side puts the entry where inheritance actually reads it. The server adds it as a delta under the same ACL lock the [ACL route](#acl-route) takes, so an invite and a concurrent ACL change both land.

### findContainerFromAncestors()

In `apps/api/src/lib/drive/acl.ts`. Walks a pre-fetched breadcrumb (root-first) and returns the **nearest** `DrivePath` above or at the path whose type passes `isCollabType()` (doc, stickies, slides, sheets, vector), the last such path in the chain (`findLast`), or `null` for a standalone chat. `Drive.findContainerPath()` fetches the breadcrumb and delegates. Used by `Drive.inviteToChat()` and `SharedDrive.inviteToChat()`.

### Rules

- Standalone chat → ACL lands on the chat itself; embedded or nested → on the nearest container above it
- The invitee gets read and write
- Target already named in the target path's own ACL → `alreadyHasAccess: true`, no ACL write. Access inherited from a folder above does not count
- The route refuses a guest (`requireNonGuest`), and `SharedDrive.inviteToChat()` requires write on the chat **and** the right to share the container, or the chat itself when it stands alone (`requireShare`, [Re-Share Prevention](#re-share-prevention)), otherwise 403. So someone who edits the document only through `public-write` can't invite. It hands the container it checked to `Drive.inviteToChat()`, so a move that lands in between can't make the invite share a document nobody checked
- `member` is a member's id, a guest's address or a typed address, which `acceptReference` turns into a reference as the ACL route does. A team, an own-domain address no member holds and anything that is no address → 400. The comparison with the ACL is on the reference. Self-invite is allowed

### Frontend

The `/invite` slash command calls `useInviteToChat()` (`packages/lib/src/core/chat/hooks/use-chat.ts`), which posts to the endpoint and invalidates `driveKeys.path()` on success. Command handling lives in `use-chat-room.ts`.

## Re-Share Prevention

Changing who has access, the ACL or the visibility, needs write held by name: ownership, membership of the owning team, or an ACL entry with write on the path or a folder above it (`holdsByName` with `'write'`). Write that comes only from `public-write` lets everyone signed in change the content, and never lets them hand it on: otherwise anyone could add themselves, remove the owner's people or open the item to the internet. Two more actions need the same write by name. A move, since in a folder the mover holds by name the item would be theirs to share. And Email collaborators, since the mail goes to the people who have access, so it is for those who may manage that access. A link-only editor still edits, renames, uploads, copies and trashes.

On top sits the per-path `sharingRestricted` flag: only the owner, or a team member on a team-owned path, may change ACL or visibility, or move the item, since the folder it lands in can open it to more people. Editors keep full read/write on content and may still rename it. Default `false`.

For an editor by name, "can edit content" and "can manage access" are one permission. Without the flag, sharing a document with a contractor hands them full sharing power: add anyone, change permissions, flip to public, remove people. The flag separates the two without adding a third permission level.

**Schema**: `sharingRestricted INTEGER NOT NULL DEFAULT 0` on `paths` (`apps/api/src/lib/mount/schema.ts`); `sharingRestricted: boolean` on `DrivePath`.

**Enforcement**: `SharedDrive.requireWriteByName` is the one check of write by name, over the path's breadcrumb. `requireShare` runs it, so a viewer and a link-only editor get the same 403, "No permission to change sharing". `requireMove` runs it on the item and `emailCollaborators` on the path, with their own 403 messages. The owner's restriction applies to sharing and moving, so a restricted editor by name may still mail its people. In `requireShare` and `requireMove`, `sharingRestrictedFor()` decides with `isEffectiveOwner()` (a team member on a team path): a restricted non-owner gets 403. A WebDAV MOVE that keeps the folder is a rename and passes. `updateACLDelta()` runs it before every ACL change, and a non-owner's `sharingRestricted` value is silently dropped rather than applied. Chat `/invite` runs it on the container, and the drive `access-check` answers `canShare` by the same rule, and false for a trashed path or a part of a document, which a mail send's grants read ([MAIL.md](MAIL.md#a-send-grants-access-only-when-the-sender-says-so)). The owner is unaffected: `getSharedDrive` hands the owner their own `Drive`, with no wrapper and no restriction check. A recipient's **Shared with me** reads the flag from the owner's row, so it shows the current state.

### ACL Route

`PUT /drive/:ownerId/:mountId/path/:pathId/acl` takes a **delta**, not a full array:

```typescript
{ add?: DriveACL[]; remove?: string[]; visibility?: DriveVisibility; visibilityExpiresAt?: Date | null; sharingRestricted?: boolean }
```

The body is `DriveACLDelta` (`packages/lib/src/types/drive-access.ts`), and `Drive.updateACLDelta` takes it as one object.

The server merges onto the path's current ACL (`mergeACLDelta` in `acl.ts`): removals first, then upserts. A removed id must be a reference and matches only the entry that stores it exactly, so removing one that isn't there does nothing. An added id the list holds already, a former member's included, replaces its entry as it is, which is how a permission changes. Any other added id is someone to let in, checked as every share is: a reference that must name someone now, or a typed address the border turns into one. An address that turns into an id the list holds already is refused, so it can't change that person's rights. An added entry with neither read nor write answers 400 before any id is looked up or anything stored, since taking access away is what `remove` is for. Such an entry from an older build gives no access, but a chat invite and Email collaborators still count its person. It goes when it is removed or at the next Save in the Share dialog that changes something. `Drive.updateACLDelta` serializes the read-merge-write per path, then validates, saves and propagates the merged ACL. Full-array replace is deliberately not accepted from clients: a dialog built from a stale cache would silently revert entries a concurrent sharer just added. The FE share dialog (`DriveAccessListEdit`) keeps only this person's edits of the list and lays them over the list as it is now, so what another sharer saves meanwhile shows in the open dialog. It sends only the entries that then differ: an edit put back to what the item holds is dropped, one of someone another sharer removed is not sent, and someone added here stays. General access and **Editors can share** work the same way: `visibility` and `visibilityExpiresAt` go together, the access it shows and its date, only when an edit there makes either differ from the item, and `sharingRestricted` only when the owner's does, so a Save that only adds someone cannot undo a change someone else made to it meanwhile. Defined in `apps/api/src/routes/drive-sharing.ts`. Each `add[].id` is bounded by `EMAIL_MAX_LENGTH` at the schema (an id is a reference or a typed address, the same bound the chat invite route uses); `add` holds at most `MAX_SEND_RECIPIENTS` (100) entries, the cap the access-check route puts on its email list.

**General access is one unit, its visibility and its date.** A delta that sets `visibility` stores the date sent with it, or none, and a date or its removal sent without `visibility` answers 400, so a dialog can't date an access it never showed. A delta with neither keeps both, so an ended access stays ended. The dialog's Viewer / Editor picker sends `public-read` or `public-write` with the date the item has by then, so switching the role keeps the date, also one another sharer set meanwhile, and never reopens an access they closed. A date at or before now answers 400, and so does a date on `private`. An ended link picked again is checked as a new link, as its `DrivePath` reads `private`. Whoever may change the visibility may change its date (`requireShare`). `apps/api/src/test/acl/visibility-end-date.test.ts` holds each rule.

Accepted: a dialog left open that changes the date sends the access it showed then, so it can reopen a link another sharer closed meanwhile, and the last save wins. A date sent alone would need rules of its own for an access the dialog never showed. Reopen if sharers find an access they closed open again.

Accepted: a change another sharer saves in the moment before the open dialog has loaded it is not seen. So a role edit in that Save can still let in someone they just removed, a role switch of the link can reopen it or drop the date they just set, and an old entry that gave nothing goes though they just gave its person access. The server can't tell a new role from a new share, and takes General access as one unit. Reopen if sharers find someone they removed back in the list.

`GET /drive/:ownerId/:mountId/path/:pathId/permissions` answers `{ canRead, canWrite }` for any caller, never 403, a visitor without a login included, from `getReaderAccess` (`lib/drive/get-drive.ts`). A stranger gets `{ false, false }`, which is what the request-access view keys off, and a visitor gets `canWrite: false` with the link rule's read.

Leaving a share is a delete: `SharedDrive.deletePath` checks whether the path's own ACL holds the caller's own reference (`referenceOfUser`: a member's id, a guest's address), the caller isn't an effective owner, and the path is not in the trash. If so, it removes only that entry through `Drive.updateACLDelta`. There is no write check: a read-only recipient can leave, restricted or not, unless the owner trashed the item. `useIsSharedWithMe()` does not look at the trash, so for a trashed item the two sides differ (a known gap). The owner's file and every other recipient are untouched, and the recipient's own home skips the "removed your access" notification for it. Access through a shared folder, a team drive or a team ACL entry is not a direct share: a delete there trashes the owner's copy like any delete, write-gated. The FE mirrors the same test with `useIsSharedWithMe()` so `DriveDeleteItem` can say **Remove shared item** instead of **Move to trash**, and the Drive action runner (`useDriveActionRunner`) confirms every delete in a drive the caller doesn't own (`useIsEffectiveOwnerOf()`).

Accepted: someone outside the owning team who has their own entry on an item in a folder they can edit needs two deletes to trash it, over WebDAV too. The first only leaves the share, as the dialog says, and when a sharer removes that entry they are told "removed your access" while the folder still lets them in. Reopen if people report either.

### Frontend

`useWritesByName(ownerId, mountId, folderId)` (`packages/lib/src/core/drive/hooks/use-drive-access.ts`) is the server's write by name on the client. It answers a check for each item in or at that folder: an effective owner, or someone a write entry on the item or a folder above it names by reference, as the caller or a team they are in, and in the trash only an effective owner. It reads the folders above from the folder's breadcrumb, and until those load only the item's own entries count. `useCanShare(path)` builds on it and decides what the share dialog renders: write by name, unless sharing is restricted for a non-owner, gets `DriveAccessListEdit`. Everyone else gets the read-only `DriveAccessList`: a guest, a viewer, a link-only editor, a restricted non-owner, and anyone, the owner included, on an item in the trash, whose access stays as it is until the restore. Only effective owners see the dialog's **Editors can share** checkbox (checked = not restricted), and a save sends the flag only when they changed it. Both components sit in `packages/ui/src/components/drive/`.

Drive's folder browser and a document's File menu pass that check to `browseCapabilities(canWrite, writesByName)` ([LAYOUT.md](LAYOUT.md#one-drivecapabilities-value-gates-every-drive-action)), and **Move to…**, **Share** and **Email collaborators** ask it of each item. So a link-only editor is offered none of the three, while an item whose own ACL names them, inside a folder they edit only through the link, is offered all three, as the server allows. **Move to…** also asks the item's own `sharingRestricted` against `useIsEffectiveOwnerOf`, which needs no chain, so every view that offers it, a flat one included, hides it from a restricted non-owner. A selection offers **Move to…** only when every item passes, and a drag onto a folder goes only where **Move to…** would. A flat view, such as a filter or an app's document list, has no folder chain and attaches no by-name check, so the server decides that there.

Accepted: the browser works out write by name itself, with the server's `holdsByName`, rather than reading a flag the API serves. It already holds the access lists, a served flag would be a second copy that can go stale, and the server still checks every share, move and mail. Reopen if the rule ever needs data the browser does not hold.

Accepted: the browser is stricter than the server for an entry that grants write without read on a folder above one the person can't read. Their breadcrumb stops below that folder, so **Move to…** and **Share** are hidden though the server would allow them. Handing the browser that folder would show it a folder the person may not read. Reopen if write-only entries become something people make.

### A person's row in Share also says what a folder gives them

For someone who may share, Share has one row per person. Someone only a folder above gives access reads "(inherited from /folder)", and is changed on that folder. Someone the item names itself has a role to pick, and when a folder gives them access too, a note such as "(also Editor from /folder)". An entry set to Viewer or Remove takes nothing away from the folder's grant, so without the note the dialog would say Viewer for someone who can edit. When several folders name one person, the one that gives the most counts. A list that shows people and not entries, such as the details pane, shows each entry's person or team once, with the most it gives (`useDriveAccess`, `packages/lib/src/core/drive/hooks/use-drive-access.ts`). The people field suggests someone only a folder gives access, as a share of their own outlasts the folder's.

Accepted: someone who shares an item but can't read its folder sees no note, since the folder's breadcrumb comes back empty for them. So a person that folder lets edit can read Viewer there. Reopen if sharers get a role wrong because of it.

### General access in Share also says what a folder gives

An item inside a folder anyone can open with the link is open too, whatever its own General access says. If Share said Restricted there, its owner would think the item is closed. So `useDriveAccess` also collects the General access of every folder above the item, and the dialog, the read-only list and the **Shared with** column all read that one answer. It only changes what they say. The server's check and what a Save sends stay the item's own.

- **In the dialog of someone who may share**, an item with no access of its own shows the folder's, such as "Anyone with the link" with "No sign-in needed · (inherited from /Projects)" under it. The picker names it, and its menu offers "Same as /Projects" in place of Restricted, because picking Restricted would not close the item. It is changed on that folder. Each further folder access, and every one when the item has an access of its own, is a row under it with its role, its folder and its end date, since closing the item's own leaves the folder's.
- **In the read-only list**, each access that opens the item has the same kind of row, and Restricted shows only when there is none.
- **In the Shared with column**, the icon is that of the widest access. A flat list, such as **Shared by me**, has no folder chain, so its column shows only what each item gives itself.

**An access that another one covers is left out**: one that lets the same people do the same, or more, for as long. A folder's link that ends next week stays beside a signed-in access with no end, as each lets in someone the other doesn't. The dialog compares only the folders with each other, so its rows also name a folder that gives the same as the item's own access.

On a chat a folder's link reads as "Anyone signed in with the link", because no visitor opens a chat ([§ A public link opens a path to anyone without a login](#a-public-link-opens-a-path-to-anyone-without-a-login)).

Nothing says Restricted before the folders are known, which the parent's breadcrumb tells ([LAYOUT.md](LAYOUT.md#what-is-above-an-item-is-read-from-its-folders-breadcrumb)): the row stays empty while it loads. When it fails to load, the row says Restricted with "Could not load what the folders above give" under it. An open folder is one every signed-in reader can read, so it is always in their breadcrumb, also when they can't read a closed folder further up. An empty breadcrumb, such as for someone who was shared one file and not its folder, is therefore a real answer: no folder opens the item.

### Design Decisions

Accepted: **Editors can share** is per item, not inherited, for sharing and moving alike. So an item inside a restricted folder, without the flag of its own, can still be shared or moved by an editor by name. It matches Google Drive and keeps the check on the item alone. Reopen if owners expect a folder's flag to cover what is in it.

**Self-removal is a delete, not an ACL edit.** A restricted editor cannot touch the ACL at all; the only thing they can do is leave, and that rides on `deletePath` so the ACL route keeps one rule.

**Visibility blocked too.** An editor cannot flip a restricted file to `public-read` or `link`, and a link-only editor can't flip any: same route, same check.

**Team members are co-owners.** No team user logs in, so team members always arrive through `SharedDrive`. `isEffectiveOwner()` uses `parseOwnerId()` plus pre-fetched `memberships.teamIds` to grant them full ACL control on team paths, including toggling the flag itself.

Integration tests: `apps/api/src/test/acl/acl-bubbling.test.ts`, `apps/api/src/test/acl/sharing-restricted.test.ts`, `apps/api/src/test/acl/share-by-name.test.ts`.

## What we could add next

- A visitor on a public link could stop receiving each comment card's text and author ([COMMENTS.md § What we could add next](COMMENTS.md#what-we-could-add-next)).

See: [ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md) for team ACL details, [CHAT.md](CHAT.md) for the chat system, [SERVER-SETTINGS.md](SERVER-SETTINGS.md) for the email-notification settings, [SCALABILITY.md](SCALABILITY.md) for the home relay, [GUEST-ACCESS.md](GUEST-ACCESS.md) for guests and the share registry, [COLLAB.md](COLLAB.md) for live collab sockets
