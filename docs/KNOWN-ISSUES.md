# Known issues

Bugs and technical debt we know of and don't plan yet, grouped by area. Pick one up when you work in its area, or when someone runs into it. A proven bug that loses data, leaks access or can take the server down is planned work and sits in [ROADMAP.md](ROADMAP.md). A bug in an app with a backlog of its own sits there: [DRIVE-TODO.md](DRIVE-TODO.md), [DOCS-TODO.md](DOCS-TODO.md), [CANVAS-TODO.md](CANVAS-TODO.md), [SHEETS-TODO.md](SHEETS-TODO.md) and [CHARTS-TODO.md](CHARTS-TODO.md).

**A row is one to three sentences**: what goes wrong, where in the code, and the fix if it is known. A bug we decide to live with gets no row: it becomes an `Accepted:` line in its domain doc, or nothing. A fixed row goes in the same commit as its fix. The first rows of an area are the ones to take first.

**Legend**: effort is XS / S / M / L. A word after it, such as *migration* or *route*, is something the owner says yes to right before it is built.

## Calendar

- **This and following on a series with a count gives too many occurrences** (S): The new series keeps the old `COUNT`, so a series of 10 split at the 4th becomes 3 plus 10 (`useSaveOccurrence` in `packages/lib/src/core/calendar/hooks/use-save-occurrence.ts`). It should take the count minus the occurrences before the split.
- **A guest invited to one date hears nothing when a split drops that date** (S): `propagateWrite` (`apps/api/src/lib/calendar/events.ts`) tells only the series' own guests, so the guest keeps a meeting that no longer exists. Read the dropped dates' guests before the write and send them a CANCEL, as `deleteEvent` does.
- **Updates to a series don't reach guests on one date only** (M): The same cause for a series-wide edit, or a cancelled series that is restored. Send to everyone `heldGuests` finds, each only their dates.
- **A move to another owner's calendar is two steps the client runs** (M, route): When the delete of the original fails both events stay, and a retry invites the guests again. The owner chose a move on the server, through `home-relay.ts`, over a stopgap in the client.
- **A team calendar's changes reach only the people it is shared with by name** (M): The team's other members see a change only after a refetch ([SSE.md](SSE.md#a-drive-event-reaches-everyone-who-can-read-the-path)). Broadcast to the members, as `Drive.emit` does.
- **A series in a time zone only its file defines drifts an hour across summer time** (M): Such as Outlook's "Customized Time Zone". It is expanded in UTC, while single events read right through `vtimezoneOffset` (`apps/api/src/lib/ical/vtimezone.ts`).
- **A calendar mail about an event with thousands of guests can hold up the server for seconds** (M): A new date without guests copies the series' list (`requestedEdit` in `apps/api/src/lib/calendar/invitations.ts`), and a new guest goes onto every stored date (`followMaster` in `apps/api/src/lib/ical/ical-component.ts`), all before the 5 MB limit refuses the result: about 4 seconds for 49 dates and 15,000 guests. The sender must be verified and organize an event already in the calendar. Check the size before building the copies, and keep the dates: Outlook leaves the guests out of a moved one. Guests whose domains hold long runs of combining marks cost the same way, about 1 second for 1,500, because each address is folded again on every pass.
- **A moved date mailed alone without a guest list is dropped without a word** (S): The guest keeps the old time when the mail holds neither the series nor the guests, since `isForRecipient` (`apps/api/src/lib/calendar/imip.ts`) sees an empty list. Let it through only to update a copy linked to that sender, never to file one. Not confirmed that Outlook sends it.
- **A calendar can grow past what one `.ics` imports back** (M): An export has no limit, and an import stops at 5 MB or 10,000 events. Needs a streamed export and an import in parts, not larger constants.

## Mail

- **The body lives in the `emails` row** (M, migration): A read of many rows that no index covers pages through every body, and a `from:` or `to:` search scans them all, about 0.4 s at 100,000 messages. The fix is a side table for the body, filled in the update pass.
- **A mail app can put a colleague's address in the header From** (M, package if a new milter): on 587 and 465 `reject_authenticated_sender_login_mismatch` holds only the envelope sender to the login, as [postconf(5) `smtpd_sender_login_maps`](https://www.postfix.org/postconf.5.html#smtpd_sender_login_maps) says it owns the MAIL FROM address, so a signed-in app can write any address on our domain in From and OpenDKIM signs it. The fix compares the header From with the `mailbox` map's login for the signed-in user, either as an rspamd rule, which means adding rspamd to the submission ports' milters (today only OpenDKIM runs there), or in a milter of its own, which needs the owner's yes.

## Comments, chat and notifications

- **A chat toast shows while you are in that room** (S): `handleNotificationSSEvent` (`packages/lib/src/core/notification/sse-handlers.ts`) raises one for every new message. Skip the toast, not the bell row, for the open room.

## Backup and restore

- **A staged upload that settles during a restore may get older bytes back** (unverified) (S): `./eigen restore` picks the uploads to replay before the swap (`replayPendingUploads` in `apps/api/src/lib/backup/restore-server.ts`), so one the live queue finishes in between would be overwritten. Pin it with a test first, then check the live rows again at the swap.
- **A large database holds up every request while it is checked or copied** (M): A check takes about 1 s per GB and a backup's `VACUUM INTO` about 10 s for 1.5 GB, all in the API's process ([BACKUP.md](BACKUP.md)). Run `verifyFolder` in a child process; the copy has no design yet. Real installs probably have no database that large (owner).
- **A Full + S3 backup downloads one object at a time** (S): `snapshotMountData` (`apps/api/src/lib/backup/snapshot-mount.ts`). Download a few at once; speed only.

## Storage, versions and collaboration

- **A large document never syncs on a slow connection** (M): The whole state is one WebSocket message, and y-websocket closes a socket that is silent for 30 s, so a 12.3 MB sheet needs about 0.5 Mbit/s. Splitting messages over 256 KiB worked in a test.
- **An upload to S3 cannot be aborted** (S–M): A direct PUT has no time limit and holds the path's lock ([STORAGE.md](STORAGE.md#every-storage-read-has-a-30-s-idle-deadline)), and it isn't tried again when the bucket refuses. A presigned PUT could be aborted; unchecked on MinIO and Hetzner. A `test.failing` in `storage/upload-queue-stall.test.ts` pins it.
- **A team drive that can't open on its new settings answers 200 and then goes missing** (S): `TeamHome.updateMount` (`apps/api/src/lib/home/team-home.ts`) answers from the saved settings. Reopen the team's home in the same request, and answer an error when the drive isn't there.
- **`LocalFilesystem` reads every error as "not there"** (S): A permission error or a broken disk looks like a missing file or an empty folder to every caller (`apps/api/src/lib/core/local-filesystem.ts`). Let only `ENOENT` through, and check the callers.
- **Exports re-encode every picture each time** (S–M): About 0.1 s per picture, on one of the 4 slots uploads and previews share (`prepareMedia` in `apps/api/src/lib/export/media.ts`). Cache the result beside the preview's.

## Sharing, teams and accounts

- **A person removed from a team loses the paths shared with them by name from Shared with me** (S): They can still open them. `reconcileShares` (`apps/api/src/lib/share/reconciliation.ts`) runs when someone joins a team; run it at a removal too.
- **Members on an international mail domain see `xn--` in their own address** (S): On a server whose own mail domain is, say, `münchen.de`, a member's account holds the `xn--` form and the screens show it as stored ([IDENTITY.md](IDENTITY.md#every-spelling-of-an-address-is-one-person)). Show it through `cleanAddress`, first in `shownPerson` (`packages/lib/src/core/public/hooks/use-person.ts`), then where a page prints `user.email`.

## Interface

- **Cancel on a page's edit form drops the focus** (S): Team settings and a user's page in Admin take away the button that had the focus, so a keyboard user starts over at the top. FORMS.md promises it goes back to what opened the form. `PageForm` (`packages/ui/src/components/layout/app/page-form.tsx`) is the place.
- **The number boxes in a side panel have no name** (S): A screen reader reads X, Y, W, H and Angle in Slides and Vector, and a picture's width and height in Docs, as a bare number, because `PropertyRow`'s label is not tied to its field. The selects beside them are named. Pass the row's label on to `PropertyNumberInput` and Docs' `FigureField`.

## Code and tests

- **An app's actions are built again in each menu** (M, an app at a time): The toolbar, right-click menu, command palette and phone menus of Mail, Calendar, Contacts and others have drifted in who may do what, labels and keys. Give each a small list of actions as Drive has (`DRIVE_ACTIONS` in `packages/lib/src/core/drive/drive-actions.ts`), not one framework for all.
- **Delete the code of the update to 0.5.0** (S): `runUpdatePass` (`apps/api/src/lib/home/update-pass.ts`), `update-accounts.ts`, the `old_sheets` list and the 10-minute `start_period` in `docker-compose.yml`. Once no install may update from 0.4.x in one step; the launcher then refuses an older one.
- **A test's saved "real" module is the mocked one** (M): About 90 test files save `await import(...)` without a copy, and `mock.module` changes it in place, so the mock leaks into later files. Copy it, then fix the tests that leaned on the leak.
- **The longest domain docs need a cut** (M, a doc at a time): EXPORT.md first, then DOCS, SHEETS, CALENDAR and BACKUP, through the [domain-doc skill](../.claude/skills/domain-doc/SKILL.md). ARCHITECTURE.md still carries facts that belong in SELF-HOSTING.md, BACKUP.md and EXPORT.md.
