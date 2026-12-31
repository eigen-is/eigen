# Quotas

> **TLDR:** Every user has two kinds of budget: one for their home data, and one per Drive mount. `apps/api/src/lib/config/quota.ts` resolves the limits and `enforcement.ts` holds every check, without reservation. Not obvious from the code: a team override only raises a limit, and only the owner's teams count, never those of the user writing. A user's default mount cap is stamped the first time their home opens, usually at first sign-in, and the server default joins the max beside it, so a raised default reaches every user and a lowered one shrinks no one. A full home-data budget still lets its owner shrink, delete and make small edits. A 507 means a full budget, but a streamed upload that outgrows what is left is cut with a 413.

Quotas keep one user from filling the server's disk or bucket. The owner sets the server defaults and the per-file cap in the Admin app ([SERVER-SETTINGS.md](SERVER-SETTINGS.md)), an org admin can raise them for a team's members on the team's page, and the storage bar in an app's sidebar shows a user how full one of their own budgets is.

The two budgets follow what a Home holds. A Home is the data folder of one user or team ([STORAGE.md § A Home is loaded on demand](STORAGE.md#a-home-is-loaded-on-demand-and-dropped-when-idle)). Its mail, contacts and calendar databases share the home-data budget, and each Drive mount, one drive with its own storage backend, has a budget of its own ([STORAGE.md § A mount is a paths table](STORAGE.md#a-mount-is-a-paths-table-over-one-of-three-backends)). The checks in `enforcement.ts` sit on the writes a person starts: an upload, copy or save into a mount, the images a docx import extracts, a contact card or photo, a calendar resource, an imported message and an attachment staged for a draft, from the web apps, WebDAV, CalDAV and CardDAV alike. Mail that arrives, drafts, sent copies, messages an IMAP client appends, and edits to a collab document or a chat room are counted but never refused. The one idea is that a limit is soft: it refuses growth and never deletes, and writes at the same moment may overshoot it a little ([§ Over quota](#over-quota-keeps-the-data-and-refuses-growth)).

## Two budgets, because they grow differently

| Budget | What it covers | Server setting |
|---|---|---|
| Home data | Mail, contacts and calendar of one Home, together | `quotas.homeDataMaxMB` |
| Drive mount | One mount; each mount has its own | `quotas.defaultMountMaxSizeMB` |

An email-heavy user is not blocked from uploading files, and a file-heavy user can still receive mail. Code, stored settings and wire alike say `homeData`: the server's `quotas.homeDataMaxMB`, a team's `memberOverrides.homeDataMaxMB` and `HomeSizeResponse.homeData`. `HomeSizeResponse.total` holds only `used`, for Admin's Disk column ([§ The storage bar](#the-storage-bar-shows-one-budget-never-the-sum)). The settings themselves are in [SERVER-SETTINGS.md](SERVER-SETTINGS.md).

## Teams can only raise a limit

```
homeDataMax = max(server default, ...team overrides that are set)
mountMax    = max(mount's maxSizeMB ?? server default, server default if a user owns the mount, ...team overrides that are set)
```

A team sets `TeamSettings.memberOverrides` (`packages/lib/src/types/settings.ts`), and an unset field means inherit, so it adds no candidate. A user in no team gets the server default. `resolveUserQuotas` returns both limits in bytes. Its data half, `resolveHomeDataMax`, also stands alone, because a team Home has no `default` mount yet meters its calendar and its mailbox. A team is in no teams, so the two share the server default, the same budget one person gets.

Accepted: no setting raises a team's home-data budget, so a busy `support@` fills the budget one person has, and only a higher server default helps. Mail that arrives is never refused for it. Reopen with a limit per team if teams fill theirs.

The limits are not cached, so every metered write resolves them again. The overrides come through the home relay's `getFromHomes` as `'team:quota-overrides'`, all teams at once, which opens a team Home that is not in memory under the relay's cap on opens ([SCALABILITY.md § Reads across many homes go through getFromHomes](SCALABILITY.md#reads-across-many-homes-go-through-getfromhomes)). That Home then stays loaded for a team home's longer idle window ([STORAGE.md § A Home is loaded on demand and dropped when idle](STORAGE.md#a-home-is-loaded-on-demand-and-dropped-when-idle)), and a loaded team answers without waiting for a slot. A loaded team also costs no query to the auth database; a closed team Home looks its team up once as it opens, and a team that is gone answers 404 there and is skipped.

**A team that does not answer adds no override.** A team Home that fails or does not open within the relay's deadline is logged and left out, so that one check resolves without its override. That fails safe: a write may get a false 413 or 507, which a retry heals once the team answers, and a size report may show the lower limit meanwhile, but no write gets past a limit it should not have.

## A mount's cap takes its owner's overrides

`getMountQuotaState(ownerId, mountId)` reads the mount and the team overrides from the owner, as `getHomeDataQuotaState` does for home data. So a mount has one cap, whoever uploads into it and whoever reads WebDAV's quota properties. A user writing into a folder another user shared with them meets the owner's cap, lifted by the owner's teams and never by their own. A team is in no teams, so a team mount's cap is its own `maxSizeMB`, and a member's override never lifts it.

## A mount keeps what it was stamped with

A user's `default` mount is written into their settings by `UserHome.loadSettings`, the first time the home opens, with the server's current storage type and `maxSizeMB` set to `defaultMountMaxSizeMB`. That is usually the first sign-in, and at signup only when shares are waiting for the new user (reconciliation opens the home to deliver them). No route edits a user's mount after that, so the stamp is only the default as it was then. That is why a user's mount takes the larger of its stamp and the current default in the `mountMax` formula ([Teams can only raise a limit](#teams-can-only-raise-a-limit)): an admin who raises the default reaches every user, and one who lowers it shrinks no one's drive under what they already had. `getMountQuotaState` tells a user's mount from a team's by the owner id. A team mount is stamped when an admin adds it, from the same `newMountSettings` unless the admin picks a type or a size, and its `maxSizeMB` stays editable per mount (`TeamHome.updateMount`, which pushes the change onto the live mount).

A mount's `storageType` never changes after it is made, since its bytes live in that backend: `updateMount` does not accept it. A mount is enabled or disabled, never deleted, so its data is kept.

## 507 is a full budget, 413 a file too large

`enforcement.ts` answers 507 `insufficientStorage()` ("Not enough storage left") when a budget is full or a projected write would overfill it. It answers 413 `payloadTooLarge()` ("Upload too large") when one file is larger than it may be. The per-file cap is `quotas.maxUploadSizeMB` (`enforceMaxUploadSize`). The settings route takes it up to `UPLOAD_CAP_MAX_MB` (1023, `packages/lib/src/constants/mount.ts`): the API's `maxRequestBodySize` is `MAX_REQUEST_BODY_BYTES` beside it, 1 GiB, and a multipart body's framing puts a 1 GiB file just over it.

The two meet in `getUploadMaxSize`, which returns `min(per-file cap, what is left of the mount)` and throws 507 up front when nothing is left, so a full mount is refused before any bytes move. A streamed Drive upload hands that number to `streamFilesToTemp` (`apps/api/src/lib/drive/streaming.ts`) as the ceiling per file, and a file that runs past it mid-transfer is a 413, whichever of the two was smaller.

Every other route that brings a whole file into a mount takes the same number and answers 413 above it, except a copy and Compress, and a conversion checks the source's size against it. A Drive copy checks as a WebDAV `PUT` does: any copy that doesn't fit the free space is a 507, the room read once per copy request (`getMountRoom`), and a file is also held to the per-file cap alone, a 413 (`enforceMaxUploadSize`). `Drive` makes both checks on the list of what it will write, before it writes (`checkedCopyTree`), so the copy route and WebDAV COPY share them ([STORAGE.md](STORAGE.md#copy-goes-anywhere-a-move-stays-in-its-mount)). Compress is held to the room alone, a 507, and counts its zip against it as the zip grows ([STORAGE.md](STORAGE.md#compress-writes-the-same-zip-into-the-folder)). An import into a document bounds the body it reads (`apps/api/src/routes/drive-content.ts`). Saving mail attachments to Drive checks each attachment (`apps/api/src/lib/mail/mail.ts`). WebDAV `PUT` checks the per-file cap and the quota against a `Content-Length` before any bytes move, and counts a chunked body as it streams, stopping at the same bounds ([WEBDAV.md](WEBDAV.md#put-stages-the-body-before-the-row)).

## A write that knows its size is checked on the projection

`getMountRoom(ownerId, mountId, creditExisting)` is what a write may add: `max - used + creditExisting`, where `creditExisting` is the size of the file being overwritten, so saving a document is charged only its growth. `enforceMountQuota(ownerId, mountId, addBytes, creditExisting)` throws 507 when `addBytes` is more than that, for the editor save and a docx import's images ([EXPORT.md](EXPORT.md#a-docx-import-replaces-the-document)). A Drive copy reads the room once per request and holds each item to what is left of it. WebDAV `PUT` takes the room itself, because it checks a `Content-Length` against it and counts a chunked body against it as it streams ([WEBDAV.md](WEBDAV.md#put-stages-the-body-before-the-row)). `getMountQuotaState` reports `{ used, max }` without refusing, for WebDAV's quota properties.

A team avatar calls the bare `enforceMaxUploadSize` (`apps/api/src/routes/team.ts`), because a team logo must not consume the uploading admin's own home-data budget.

## A mount's usage is read from its folder sizes

Every upload, WebDAV `PUT`, collection `PROPFIND` and inline save reads how full its mount is, and a sum over every file row takes about 40 ms at 200,000 files, on the main thread. Each folder's `paths` row already caches its size, which every write that adds, resizes, moves, trashes, restores or removes a row shifts in its own transaction ([STORAGE.md](STORAGE.md)). So `Mount.totalSize` reads the root folder's size and adds the size of each trash root, which hangs under the root but counts in no folder, in one transaction (`readTotalSize`, `apps/api/src/lib/mount/sizes.ts`). Trashed bytes count, as they are still stored. The read is exact after every write, with no copy of the number in memory to drift, and takes under 1 ms at 200,000 files and 1,000 trash roots. A folder with no cached size, as after an update that clears them, is computed and stored on that read, about 0.4 s once for the whole mount. `apps/api/src/test/mount/mount-total-size.test.ts` holds it to the sum over random writes. The file count the mount list shows is still a query.

## Home data has one gate with an edit grace

A contact card, an imported `.eml` and a calendar resource are all written through `enforceHomeDataQuota(ownerId, addBytes, creditBytes)`: `Contacts.writeCard`, `Mail.messageImport` and `Calendar.writeResource`. `creditBytes` is the size of the stored resource the write replaces, and 0 for a create.

- A rewrite that does not grow (`addBytes <= creditBytes`) is never refused, however far over the budget the Home is. Shrinking and cleaning up must always work.
- A rewrite that grows by at most `HOME_DATA_EDIT_GRACE_BYTES` (1 KiB) passes while the Home stays within `HOME_DATA_EDIT_HEADROOM_BYTES` (1 MiB) over its budget. A title fix, an RSVP or a cancelled occurrence lands at a full budget, on REST and CalDAV alike, and all such edits together overshoot by at most the headroom.
- Past the headroom those edits answer 507 too. Lowering a budget, the owner's server default or an admin's team override, therefore freezes a Home's growth, while its owner can still shrink and delete.
- A create, and a rewrite that grows by more than the grace, are checked on the plain projection.
- A delete is metered by nothing. Neither is a move between calendars of one Home, which re-points one row. A move to another owner's calendar is a create in the target Home, checked against that Home's budget, and a 507 there leaves the source where it was ([CALENDAR.md](CALENDAR.md#a-move-to-another-owner-is-a-copy-then-a-delete)).

Each ingress turns the 507 into its own answer: a CalDAV `PUT` gets the typed `quota` result (`dav-store.ts`), and an `.ics` import stops with a 507 that names how many events went in (`calendar/transfer.ts`). An inbound invitation has nobody to answer, so it is dropped while its mail still lands ([CALENDAR.md](CALENDAR.md)).

Contacts and Calendar do not meter a Home that `atHome()` does not know, such as a test harness or a seeding script, because the quota lookup goes through `getHome` and would boot a second Home over the same files. Contacts turns metering on only at the end of its init ([CONTACTS.md](CONTACTS.md)). A mail `.eml` import meters every Home (`Mail.messageImport`).

Mail attachments and contact avatars take their own checks. `getMailUploadMaxSize` returns `min(per-file cap, 25 MB, what is left of home data)` for the Home whose mailbox it is, so an attachment in a team's draft counts against the team and not the member, and throws 507 when nothing is left. `enforceAvatarUpload` runs the per-file cap and then `used + fileSize > max`, with no credit and no grace. Accepted: a user at their budget can't swap a contact's photo for a smaller one until they delete something, because the upload doesn't know which contact it is for. Reopen if users run into it. A label rename is unmetered by decision: it rewrites every member card's `CATEGORIES` with no ceiling in front, but a typed name is capped at `LABEL_NAME_MAX_LENGTH` (100 characters), so each card grows by at most one such name, and the delta settles into `cardsBytes` after the commit (`settleFanOut`, `contacts/labels.ts`). Adding a label to a selection is metered, because a label minted from a card's `CATEGORIES` keeps any length: a card it would push past `CARD_MAX_BYTES` fails alone, and each chunk's growth goes through `enforceHomeDataQuota`, credited the bytes it replaces, before the chunk commits (`setContactLabel`). A removal only shrinks cards, so it always passes.

## What the home-data budget counts

Each domain answers `size()` from in-memory byte counters, seeded at init and moved wherever a row is gained or lost. Nothing is memoized on top, so every write is charged to the very next check, both ways, and a device sync costs no query per resource.

- **Contacts**: the stored vCards plus the `avatars/` folder ([CONTACTS.md](CONTACTS.md)).
- **Calendar**: the stored bytes of every resource, `SUM(length(ics))` over `calendar.db` ([CALENDAR.md](CALENDAR.md)).
- **Mail**: `SUM(emails.size)` over the message index, plus the draft attachments staged in `draft-attachments/` (`MaildirStore.size()`). The sync's own insert and delete phases move the index counter, so a Dovecot expunge counts too, and a folder deleted over IMAP at the next listing of the mailboxes ([IMAP.md](IMAP.md#a-read-answers-from-the-index)). Dovecot's index files are not counted. The welcome mail is, since it is filed with its row like any delivery.

A staged attachment is charged from the moment it lands until the draft saves or the 24-hour sweep removes it, and staging is refused once the budget is full. It is the one write charged only after it lands: the ceiling is read before its bytes stream in, so uploads running at the same moment each see the same room and can overshoot together by what they carry.

## A cold read reports what a live Home reports

The admin Users page sizes homes nobody has loaded, through `sizeUserHome` ([SERVER-SETTINGS.md](SERVER-SETTINGS.md#the-users-page-sizes-homes-without-booting-them)). It reads each part from the home's own files with the query its counter is seeded from, so the page and a live Home report the same number.

- Mail: `readMailTotalSize` (`maildir-store.ts`), the index sum plus the same `readDraftStagingSize` walk. For a Home without a mailbox, as on a server with mail turned off or in a team whose mailbox is off, `MaildirStore.init` opens no index and seeds its byte counter from these same two reads instead, so the mail kept from before still counts toward storage.
- Contacts and calendar: `readContactsTotalSize` (`card-store.ts`, plus the `avatars/` folder) and `readCalendarTotalSize` (`resource-store.ts`), both through `readBlobTableSize` (`apps/api/src/lib/core/blob-store.ts`).
- Drive: `sizeHome` and `sizeUserHome` (`lib/home/home-jobs.ts`) both call `userHomeSize`, which takes the cap from the default mount in `settings.json`. A live Home answers from its default mount's folder sizes ([§ A mount's usage](#a-mounts-usage-is-read-from-its-folder-sizes)). A cold read, and a live Home whose default mount is switched off, sum the file rows of the default mount's `metadata.db` through `readMountTotalSize`, which comes to the same number. So a home whose default mount is switched off still answers its size, and still counts the files it kept. A `metadata.db` that SQLite can't read still fails a cold size.

Accepted: what counts is written twice for a drive and for a mailbox, in the live query and in the cold one (`readMountTotalSize`, `readMailIndexSize`), so a change to it must land in both. One shared query on a closed file leaked its handles. Reopen if the two ever disagree.

`readBlobTableSize` sizes a missing database as 0, and so a database whose table or column does not exist yet, on which the SUM throws. So a home not opened since an upgrade reports no cards and no events rather than dropping the user off the page.

## Over quota keeps the data and refuses growth

When the owner lowers the server's home-data quota or an admin a team override below what a user has, or the user leaves the team that raised it, nothing is deleted. New writes answer 507 until the user deletes enough. A lowered Drive default is no such case: a user's mount never drops below the cap it was stamped with ([§ A mount keeps what it was stamped with](#a-mount-keeps-what-it-was-stamped-with)).

The limits are soft. Every check reads usage and writes after, with no reservation, so concurrent uploads and several files in one request can each pass and together overshoot. That is by design: the overage is small, and the next write sees it.

## The storage bar shows one budget, never the sum

No write is checked against a sum: with the default limits, a full Drive beside empty home data would read 83% while every upload into it answers 507. So each bar (`packages/ui/src/components/home/usage.tsx`) is for one budget, and Admin's page of a user draws two. Drive, the document apps and Space always show the user's own `default` mount, also in a team's drive. Chat shows that same bar, and Mail, Calendar and Contacts one for home data, only above 85%, where it turns red: it warns before a write is refused without taking their sidebars' room otherwise. A guest has no storage of their own, so no bar. A click lists both budgets, except on a tablet's narrow sidebar: the bar has no text beside it there and nothing opens, so the bar itself gives a screen reader its numbers.

Accepted: after an admin changes a limit, a storage bar in another open tab shows the old one for up to five minutes, the `staleTime` of `useHomeSize`, because nothing tells the tab. The server checks every write against the new limit at once.

## See also

- [SERVER-SETTINGS.md](SERVER-SETTINGS.md): the quota settings and the admin usage view
- [STORAGE.md](STORAGE.md): mounts and what their size counts; [SOFT-DELETE.md](SOFT-DELETE.md): trashed bytes count until purged
- [CONTACTS.md](CONTACTS.md), [CALENDAR.md](CALENDAR.md), [WEBDAV.md](WEBDAV.md): the metered write paths
- The help center: [Storage quotas](../apps/index/src/data/support/admin/storage-quotas.md)
