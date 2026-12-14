# Known issues

Bugs and technical debt we know of and don't plan yet, grouped by area. Pick one up when you work in its area, or when someone runs into it. A proven bug that loses data, leaks access or can take the server down is planned work and sits in [ROADMAP.md](ROADMAP.md). A bug in an app with a backlog of its own sits there: [DRIVE-TODO.md](DRIVE-TODO.md), [DOCS-TODO.md](DOCS-TODO.md), [CANVAS-TODO.md](CANVAS-TODO.md), [SHEETS-TODO.md](SHEETS-TODO.md) and [CHARTS-TODO.md](CHARTS-TODO.md).

**A row is one to three sentences**: what goes wrong, where in the code, and the fix if it is known. A bug we decide to live with gets no row: it becomes an `Accepted:` line in its domain doc, or nothing. A fixed row goes in the same commit as its fix. The first rows of an area are the ones to take first.

**Legend**: effort is XS / S / M / L. A word after it, such as *migration* or *route*, is something the owner says yes to right before it is built.

## Calendar and CalDAV

- **This and following on a series with a count gives too many occurrences** (S): The new series keeps the old `COUNT`, so a series of 10 split at the 4th becomes 3 plus 10 (`useSaveOccurrence` in `packages/lib/src/core/calendar/hooks/use-save-occurrence.ts`). It should take the count minus the occurrences before the split.
- **A guest invited to one date hears nothing when a split drops that date** (S): `propagateWrite` (`apps/api/src/lib/calendar/events.ts`) tells only the series' own guests, so the guest keeps a meeting that no longer exists. Read the dropped dates' guests before the write and send them a CANCEL, as `deleteEvent` does.
- **Updates to a series don't reach guests on one date only** (M): The same cause for a series-wide edit, or a cancelled series that is restored. Send to everyone `heldGuests` finds, each only their dates.
- **A "this and following" split is two writes** (M, route): When the second one fails, the old series stays whole beside the new one, whose guests are already invited. Nothing is lost, and the user can delete the extra series.
- **A move to another owner's calendar is two steps the client runs** (M, route): When the delete of the original fails both events stay, and a retry invites the guests again. The owner chose a move on the server, through `home-relay.ts`, over a stopgap in the client.
- **A team member who is also a guest misses their own edit** (S): `propagateInvitation` (`apps/api/src/lib/calendar/invite-propagation.ts`) skips the acting user, so their own copy of the event stays old. Drop the skip, as the cancel path has none.
- **A team calendar's changes reach only the people it is shared with by name** (M): The team's other members see a change only after a refetch ([SSE.md](SSE.md#a-drive-event-reaches-everyone-who-can-read-the-path)). Broadcast to the members, as `Drive.emit` does.
- **A team calendar shared by name with a non-member lists but cannot be opened** (S–M): `checkCalendarAccess` (`apps/api/src/lib/calendar/get-calendar.ts`) refuses every non-member. The owner rules first: should such a share work, or be refused?
- **Invitations between two Eigen servers lose their effect without hosted mail** (S): They go out as "Alice via Acme", and the receiving server trusts only the From address, so it drops a cancellation or an answer. No safe cheap fix: DKIM vouches for the server, not the person.
- **A CalDAV time-range query returns every ended series** (S–M, migration): `seriesInWindow` (`apps/api/src/lib/calendar/occurrences.ts`) only checks that a series starts before the window ends, so old series fill the answer and rows in the window can get a 404. Store the last occurrence's end and filter on it.
- **A series is expanded from its first date** (M–L): An old daily series costs 170 to 740 ms for each date read (`expandRecurrence` in `apps/api/src/lib/calendar/recurrence.ts`). The owner's idea is to jump to the window by arithmetic ([Marching Events](https://pwy.io/posts/marching-events/)); check it against `rrule` on real rules.
- **A series in a time zone only its file defines drifts an hour across summer time** (M): Such as Outlook's "Customized Time Zone". It is expanded in UTC, while single events read right through `vtimezoneOffset` (`apps/api/src/lib/ical/vtimezone.ts`).
- **A calendar can grow past what one `.ics` imports back** (M): An export has no limit, and an import stops at 5 MB or 10,000 events. Needs a streamed export and an import in parts, not larger constants.
- **`sync-collection` ignores the client's limit** (M): `handleSyncCollection` (`apps/api/src/lib/dav/sync-collection.ts`) answers the whole delta, though RFC 6578 says it must stop at `nresults`.
- **CalDAV answers whole resources, and whole reports at once** (S): `calendar-data` ignores the parts a client asks for, `expand` included, which CardDAV's `projectAddressData` already handles. A REPORT is also built as one string of up to 32 MiB before it is sent; streaming it was held back because a slow sync can outlive the user's session.
- **CalDAV MKCOL creates nothing, and `/dav` advertises methods it lacks** (S): vdirsyncer can't create a calendar, though MKCALENDAR works, and `app.ts` offers MOVE, COPY, LOCK and UNLOCK there.

## Mail

- **A Dovecot move racing a flag change leaves the message in two folders** (S): Eigen renames the file between Dovecot's link and unlink, so both folders keep it. Seen once in a 45-minute soak. A sync that finds one id twice keeps the newer link.
- **Saving a mail's attachments to Drive again after a partial failure saves some twice** (S–M): `saveAttachmentsToDrive` (`apps/api/src/lib/mail/mail.ts`) keeps what it saved and doesn't say which. Answer per item, as Drive's batches do with `PartialBatchError`.
- **A draft whose only part is an `.ics` sends as a bare `text/calendar` message** (XS): A client may read it as an invitation (`createEmlContent` in `apps/api/src/lib/mail/mailfile.ts`). Fix it together with sending a mail that holds only attachments, which the composer blocks today.
- **Sending a mail through the API answers with the draft** (S): The answer says Drafts though the mail was delivered. Return the sent message; check first what the Mail app reads from it.
- **The body lives in the `emails` row** (M, migration): A read of many rows that no index covers pages through every body, and a `from:` or `to:` search scans them all, about 0.4 s at 100,000 messages. The fix is a side table for the body, filled in the update pass.
- **A bulk action sends one live event per message** (S–M): Archiving 2,198 messages sends each open tab as many events, about 1.3 MB. The team mailbox's step 2 fixes it ([proposal](proposals/PROPOSAL_TEAM_MAILBOX.md#live-updates-reach-members-the-way-team-files-do)): a batch above a few dozen messages sends one event that the account changed. That replaces the chunks of 250 the owner agreed to earlier.
- **Mail's tab holds several copies of each message summary** (S–M): About 100 MB at 14,000 cached rows. Take a heap snapshot at a real size first.

## Contacts

- **A large label change or import holds the API** (S–M): Renaming or deleting a label on 10,000 contacts blocks every request for 1.1 to 1.5 s, and importing 1,000 cards for up to 0.7 s (`labels.ts` and `transfer.ts` in `apps/api/src/lib/contacts/`). Work in chunks, as `setContactLabel` does; a reader may then see a label half renamed.
- **The label pencil is a button inside a link** (S): In the sidebar, `LabelManager`'s pencil sits inside the row's `<a>`. Move it beside the link.

## Comments, chat and notifications

- **A link to a card deleted from its board opens nothing** (S, stored format): A `?card=` link and the card's activity rows carry only the card id ([COMMENTS.md](COMMENTS.md)). Store the chat's name with them, and send the title when the thread is made.
- **A chat toast shows while you are in that room** (S): `handleNotificationSSEvent` (`packages/lib/src/core/notification/sse-handlers.ts`) raises one for every new message. Skip the toast, not the bell row, for the open room.
- **New chat has three loose ends** (S): Start chat on one person and, while that lookup is slow, on another, and the slower answer wins (`useStartChatWith` in `packages/lib/src/core/chat/hooks/use-chat.ts`). And a click on Next that adds a typed person disables the button, which drops the focus out of the dialog. Start chat on a contact whose address is no address fails only at Create.

## WebDAV

Measured with litmus 0.17, cadaver and vdirsyncer 0.21, unless a row says otherwise. Not checked yet: locks against Finder and Explorer, MOVE onto an existing file, large files.

- **A write already under way lands after someone else's LOCK** (S–M): `handlePut` (`apps/api/src/lib/webdav/resource.ts`) and `resolveMoveCopy` (`move-copy.ts`) check the locks once, before the bytes are written. Rare. A check at the moment of writing crosses a layer, so it is the owner's call.
- **Locks and conditions are read too loosely** (S): DELETE, MOVE, COPY and PROPPATCH ignore `If-Match` and `If-None-Match`, a PUT with a made-up lock token answers 204, and a `Depth: 0` lock on a folder doesn't stop a delete or move of a file in it.
- **PROPFIND answers every property whatever the client asks** (M): Sharing CalDAV's `lib/dav/propfind.ts` fixes it, but changes every answer, so it needs a round with Finder, Explorer, rclone and Mountain Duck. A PROPPATCH answer also names a property once per operation.
- **Small gaps in COPY and MOVE** (XS): Near the quota, a COPY over a file is refused though a PUT of the same bytes would pass (`checkedCopyTree`), and after a MOVE over a file the people watching the moved file hear nothing (`deleteForGood`).
- **GET builds its own response beside `serveFile`** (S–M): `handleGet` repeats its headers, ranges and body. Serve through `serveFile` and delete `Drive.readRange`.

## Backup and restore

- **A staged upload that settles during a restore may get older bytes back** (unverified) (S): `./eigen restore` picks the uploads to replay before the swap (`replayPendingUploads` in `apps/api/src/lib/backup/restore-server.ts`), so one the live queue finishes in between would be overwritten. Pin it with a test first, then check the live rows again at the swap.
- **A large database holds up every request while it is checked or copied** (M): A check takes about 1 s per GB and a backup's `VACUUM INTO` about 10 s for 1.5 GB, all in the API's process ([BACKUP.md](BACKUP.md)). Run `verifyFolder` in a child process; the copy has no design yet. Real installs probably have no database that large (owner).
- **A restore never updates a team's member count** (S): `restoreAuthRows` (`apps/api/src/lib/backup/auth-rows.ts`) puts the user back in their teams but leaves `team.member_count`. Recount in the same transaction.
- **A home backup's row and its restore dialog show the raw user id** (S): Show the user's or team's name in `BackupSection` (`apps/admin/src/components/admin/backup-section.tsx`). The file name stays, since a restore finds the home by it.
- **The server backup reads every home three times** (M, stored format): Once to hash, once to verify and once to pack. Hash and verify while packing, and stream each home into the outer archive.
- **A Full + S3 backup downloads one object at a time** (S): `snapshotMountData` (`apps/api/src/lib/backup/snapshot-mount.ts`). Download a few at once; speed only.

## Storage, versions and collaboration

- **A version restore that replaces `data.db` tells no client** (M, migration): A reader can keep merging the old state, and a tab that slept through the restore can undo it when it wakes ([COLLAB.md](COLLAB.md#a-reader-who-is-not-live-loads-the-stored-state-over-http)). Only for a chat, or a document whose data is gone. A stored generation per document, sent with the socket and the ETag, fixes both.
- **A document container without its `data.db` never opens** (S): A copy that a crash stopped halfway answers 503 forever. The owner ruled it should answer 410, but a copy still running looks the same, so the owner also chooses how to tell them apart.
- **A large document never syncs on a slow connection** (M): The whole state is one WebSocket message, and y-websocket closes a socket that is silent for 30 s, so a 12.3 MB sheet needs about 0.5 Mbit/s. Splitting messages over 256 KiB worked in a test.
- **An upload to S3 cannot be aborted** (S–M): A direct PUT has no time limit and holds the path's lock ([STORAGE.md](STORAGE.md#every-storage-read-has-a-30-s-idle-deadline)), and it isn't tried again when the bucket refuses. A presigned PUT could be aborted; unchecked on MinIO and Hetzner. A `test.failing` in `storage/upload-queue-stall.test.ts` pins it.
- **A team drive that can't open on its new settings answers 200 and then goes missing** (S): `TeamHome.updateMount` (`apps/api/src/lib/home/team-home.ts`) answers from the saved settings. Reopen the team's home in the same request, and answer an error when the drive isn't there.
- **`LocalFilesystem` reads every error as "not there"** (S): A permission error or a broken disk looks like a missing file or an empty folder to every caller (`apps/api/src/lib/core/local-filesystem.ts`). Let only `ENOENT` through, and check the callers.
- **Exports re-encode every picture each time** (S–M): About 0.1 s per picture, on one of the 4 slots uploads and previews share (`prepareMedia` in `apps/api/src/lib/export/media.ts`). Cache the result beside the preview's.
- **A managed database's row carries no hash** (S–M): So two copies can't be compared by their rows (`onSync` in `apps/api/src/lib/mount/document-db.ts`). Owner's request; measure on a large sheet first.
- **Decide whether a close still saves a version** (S–M): `skipFinalSnapshot` runs through nine files so a trash or a delete can turn it off. If versions came only from edits and saves by hand, the flag could go. Owner's call.
- **A drive's and a mailbox's size each have a cold and a live query** (S): A change to what counts must land in both (`readMountTotalSize` in `apps/api/src/lib/mount/helpers.ts`, `readMailIndexSize`). Sharing the query on a closed file leaked its handles, so it needs a design.
- **A Mount writes its own folders through many doors** (M): About a dozen places use `node:fs` directly instead of one `LocalFilesystem` the Mount owns. Owner: later.

## Sharing, teams and accounts

- **A person removed from a team loses the paths shared with them by name from Shared with me** (S): They can still open them. `reconcileShares` (`apps/api/src/lib/share/reconciliation.ts`) runs when someone joins a team; run it at a removal too.
- **A team home that is restoring shrinks its members' quota** (S): `apps/api/src/lib/config/quota.ts` leaves out a team that gives no answer, so a member within the team's raised limit gets a 507, and a calendar invitation to them is lost. Answer a 503 the client can try again.
- **An address whose domain the mailer folds makes a guest on a member domain** (S–M): The mailer folds a domain by UTS #46 before it sends, so `bob@ａｃｍｅ.com`, `bob@acme。com` or one with a soft hyphen or a zero-width space reaches `bob@acme.com`, while `isMemberDomainAddress` (`apps/api/src/lib/config/server-config.ts`) compares it as an outsider's. A mail domain typed as a U-label against an A-label one does the same. Compare the folded domain (`domainToASCII`, as `normalizeDomain` in `apps/api/src/lib/mail/imip-auth.ts` does) wherever a member domain is matched.
- **Three forms take a text the server then refuses, or never limit it** (S): A mail to the people on a file starts with the file's name as its subject, which may pass the limit of 200. Create user has no limit on the name, while its route stops at 100. Setup has none on the admin's name at all.

## Interface

- **A dialog reopened while it fades out keeps its old fields** (S–M): Open Rename on one file within 200 ms of closing it on another, and the second title stands above the first name. Radix keeps the content mounted during the fade. New chat counts its openings as a key; `FormDialog` (`packages/ui/src/components/form-dialog.tsx`) and `DriveLocationPicker` need the same, and then set their own focus.
- **Esc means different things in the side panels' number fields** (S): One field keeps the typed value and the other drops it, and a 0 typed into a width reads 0 while the document holds the minimum (`PropertyNumberInput`, `FontSizeStepper`, [FORMS.md](FORMS.md#every-form-is-one-of-eight-kinds-and-four-have-a-shell)). Needs a ruling on one model.
- **A refused menu Paste in Docs, Slides and Vector does nothing** (S): Sheets shows a notice to press ⌘V. One clipboard reader in `@workspace/lib/clipboard` for all of them, with that notice.
- **A hovered list row looks the same as the open row** (S): In every list. A lighter wash on hover, with screenshots for the owner.

## Code and tests

- **An app's actions are built again in each menu** (M, an app at a time): The toolbar, right-click menu, command palette and phone menus of Mail, Calendar, Contacts and others have drifted in who may do what, labels and keys. Give each a small list of actions as Drive has (`DRIVE_ACTIONS` in `packages/lib/src/core/drive/drive-actions.ts`), not one framework for all.
- **An empty user id stands in for no user** (M): `user?.id ?? ''` appears about 60 times, and passes `''` on as an owner. Take the id from the caller in the lib hooks, skip the per-user work for a visitor, and drop the fallback where the user is always there.
- **A Home's parts are built first and opened later** (M): So `Contacts`, `Calendar` and `NotificationCenter` type their database as `db!`, and `Drive` its `sharedDb!`. Open each through `static async open()`, as `ChatRoom` and `Mount` do. Owner: later.
- **Delete the code of the update to 0.5.0** (S): `runUpdatePass` (`apps/api/src/lib/home/update-pass.ts`), `update-accounts.ts`, the `old_sheets` list and the 10-minute `start_period` in `docker-compose.yml`. Once no install may update from 0.4.x in one step; the launcher then refuses an older one.
- **Empty the `getHome` allowlist in `lib/`** (S–M): `enforcement.ts`, `mail.ts` and `caldav-router.ts` still open a home themselves ([SCALABILITY.md](SCALABILITY.md#lib-may-not-import-gethome)). Pass it in from the route.
- **Plain imports instead of `await import()`** (M): Some 20 API files call `await import()`, most often `transform/child.ts`, which loads each format only when it needs it. The owner prefers plain imports; measure the child's start and memory first. `index.ts` keeps its own, for the data-folder lock.
- **Package direction is enforced for package names only** (S): A relative import into another package's `src` passes the lint (`noRestrictedImports` in `biome.jsonc`). Refuse one that leaves its own package.
- **Three upload handlers repeat their opening steps** (S): Convert, import and upload each check access, hold the home and read the limit, in two orders (`apps/api/src/routes/drive-content.ts`, `drive.ts`). One Drive method for the three.
- **One upload has two hook shapes** (S): `useUploadFile` and `useUploadFiles` (`packages/lib/src/core/drive/hooks/writes.ts`). Keep one.
- **A test's saved "real" module is the mocked one** (M): About 90 test files save `await import(...)` without a copy, and `mock.module` changes it in place, so the mock leaks into later files. Copy it, then fix the tests that leaned on the leak.
- **Frontend unit tests are thin** (S–M): Nothing covers `useLongPress`, the drill-in menu and Mail's composer. Pin behavior, not rendering.
- **The longest domain docs need a cut** (M, a doc at a time): EXPORT.md first, then DOCS, SHEETS, CALENDAR and BACKUP, through the [domain-doc skill](../.claude/skills/domain-doc/SKILL.md). ARCHITECTURE.md still carries facts that belong in SELF-HOSTING.md, BACKUP.md and EXPORT.md.
