# Known issues

Bugs and technical debt we know of and don't plan yet, grouped by area. Pick one up when you work in its area, or when someone runs into it. A proven bug that loses data, leaks access or can take the server down is planned work and sits in [ROADMAP.md](ROADMAP.md). A bug in an app with a backlog of its own sits there: [DRIVE-TODO.md](DRIVE-TODO.md), [DOCS-TODO.md](DOCS-TODO.md), [CANVAS-TODO.md](CANVAS-TODO.md), [SHEETS-TODO.md](SHEETS-TODO.md) and [CHARTS-TODO.md](CHARTS-TODO.md).

**A row is one to three sentences**: what goes wrong, where in the code, and the fix if it is known. A bug we decide to live with gets no row: it becomes an `Accepted:` line in its domain doc, or nothing. A fixed row goes in the same commit as its fix. The first rows of an area are the ones to take first.

**Legend**: effort is XS / S / M / L. A word after it, such as *migration* or *route*, is something the owner says yes to right before it is built.

## Calendar

- **A series moved before edited dates moved along keeps its stray dates** (S): Its edited and cancelled dates still sit on the old weekday, and nothing converts them. Moving such a series again files only the dates its old rule yields (`seriesMoves` in `apps/api/src/lib/calendar/recurrence.ts`), so the user deletes the strays by hand.
- **An organizer's move resets a date the guest set apart on its own** (S): When the message that moves the series, a new length included, doesn't name that date, the guest's copy drops its override or exclusion (`decideInboundRequest` in `apps/api/src/lib/calendar/invitations.ts`), so a date the guest declined or deleted comes back with the series' answer, and a reminder or color the guest gave it alone is gone. Keeping it means guessing where the organizer moved it.
- **A guest who deletes "This and following events" of an invitation declines the whole series** (S): The guest keeps the earlier dates, but the organizer hears a decline of the series, since a decline names one date or the series (`tellDeleted` in `apps/api/src/lib/calendar/events.ts`). Saying "from this date on" needs a decline of each later date or an ended rule in the answer.
- **An edited date reads as "Does not repeat"** (S): Its row holds no rule, so Edit event shows **Does not repeat** and its details show no repeat line (`fieldTimes` in `apps/calendar/src/components/edit-event-dialog.tsx`), and **Does not repeat** can't be picked from it to end the series there. The form should show the series' rule on such a date.
- **Save with nothing changed still writes when the stored text has spaces around it or is empty** (S): Edit event compares the trimmed form against the stored title, description and location (`save` in `apps/calendar/src/components/edit-event-dialog.tsx`), so an event imported with an empty `DESCRIPTION:` or a title ending in a space counts as changed, asks its questions and writes. Compare against the trimmed stored value.
- **A team calendar's changes reach only the people it is shared with by name** (M): The team's other members see a change only after a refetch ([SSE.md](SSE.md#a-drive-event-reaches-everyone-who-can-read-the-path)). Broadcast to the members, as `Drive.emit` does.
- **A series in a time zone only its file defines drifts an hour across summer time** (M): Such as Outlook's "Customized Time Zone". It is expanded in UTC, while single events read right through `vtimezoneOffset` (`apps/api/src/lib/ical/vtimezone.ts`).
- **A calendar mail about an event with thousands of guests can hold up the server for seconds** (M): A new date without guests copies the series' list (`requestedEdit` in `apps/api/src/lib/calendar/invitations.ts`), and a new guest goes onto every stored date (`followMaster` in `apps/api/src/lib/ical/ical-component.ts`), all before the 5 MB limit refuses the result: about 4 seconds for 49 dates and 15,000 guests. The sender must be verified and organize an event already in the calendar. Check the size before building the copies, and keep the dates: Outlook leaves the guests out of a moved one. Guests whose domains hold long runs of combining marks cost the same way, about 1 second for 1,500, because each address is folded again on every pass.
- **A moved date mailed alone without a guest list is dropped without a word** (S): The guest keeps the old time when the mail holds neither the series nor the guests, since `isForRecipient` (`apps/api/src/lib/calendar/imip.ts`) sees an empty list. Let it through only to update a copy linked to that sender, never to file one. Not confirmed that Outlook sends it.
- **A calendar can grow past what one `.ics` imports back** (M): An export has no limit, and an import stops at 5 MB or 10,000 events. Needs a streamed export and an import in parts, not larger constants.

## Mail

- **`from:` and `to:` miss a capital outside ASCII** (S, a product choice): `from:Özlem` and `from:Иван` find nothing, though the plain word does, since `searchMail` compares with SQLite's `lower()`, which folds ASCII only. Asking the word index for the sender instead would fix it and end the slow scan of a rare sender, but it matches the start of a word, so `from:bank` no longer finds rabobank.
- **The body lives in the `emails` row** (M, migration): A read of many rows that no index covers pages through every body, and a `from:`, `to:` or `has:attachment` search without a word scans them all, 0.1 to 0.4 s at 100,000 messages. The fix is a side table for the body, filled in the update pass.

## Single sign-on

- **A person added back and removed again at authentik before its next full sync can stay active** (S): Once a removal reached Eigen, authentik has no link to the person, and adding them back to the application makes none until its next full sync, at most four hours later. If an Eigen admin reactivates them and they are removed again before it, authentik sends no DELETE. No answer of Eigen's changes that; a full sync at authentik before the Reactivate does. Read in authentik's source, not run.
- **Deleting someone at authentik who became an Eigen admin gives no warning** (S): SCIM answers 404 for an admin, which authentik takes as gone (`scimMember` in `apps/api/src/lib/user/scim.ts`), so the account stays active unseen. A 403 would show in its log, but it also stops authentik's clean-up of the people after them, so it is no fix on its own.
- **An address changed at the login system before the first SSO sign-in makes a second account** (S): SCIM keeps its id on the first account, since a PUT never changes the address, and the sign-in makes a new one at the new address. Disabling the person then deactivates the unused one. Not run.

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

- **Members on an international mail domain see `xn--` in their own address** (S): On a server whose own mail domain is, say, `münchen.de`, a member's account holds the `xn--` form and the screens show it as stored ([IDENTITY.md](IDENTITY.md#every-spelling-of-an-address-is-one-person)). Show it through `cleanAddress`, first in `shownPerson` (`packages/lib/src/core/public/hooks/use-person.ts`), then where a page prints `user.email`.
- **Someone who left a team can miss the notice of a new share** (S): Leaving keeps their `shared_paths` rows, and an unshare from the team reaches only its members of that moment. When the item is later shared with them by name, `receiveSharedPathChange` (`apps/api/src/lib/drive/shared-with-me.ts`) finds the old row and sends no notice, though the item does show in Shared with me. Clear the rows a person can't read when they leave a team.
- **The ACL route stores an entry that gives nothing** (XS): An API client that adds an outside address with neither read nor write gets a 200, and the address gets a share mail for a file it can't open. The Share dialog never sends it. Refuse it in `mergeACLDelta` (`apps/api/src/lib/drive/acl.ts`).
- **A screen reader hears "Team members" and not which team** (XS): For a team that has access only through a folder, the row in Share is a button whose `aria-label` replaces the name (`packages/ui/src/components/user/owner-info-popover.tsx`). Drop the label where the row's own text names the team.

## Interface

- **Cancel on a page's edit form drops the focus** (S): Team settings and a user's page in Admin take away the button that had the focus, so a keyboard user starts over at the top. FORMS.md promises it goes back to what opened the form. `PageForm` (`packages/ui/src/components/layout/app/page-form.tsx`) is the place.
- **The number boxes in a side panel have no name** (S): A screen reader reads X, Y, W, H and Angle in Slides and Vector, and a picture's width and height in Docs, as a bare number, because `PropertyRow`'s label is not tied to its field. The selects beside them are named. Pass the row's label on to `PropertyNumberInput` and Docs' `FigureField`.

## Code and tests

- **An app's actions are built again in each menu** (M, an app at a time): The toolbar, right-click menu, command palette and phone menus of Mail, Calendar, Contacts and others have drifted in who may do what, labels and keys. Give each a small list of actions as Drive has (`DRIVE_ACTIONS` in `packages/lib/src/core/drive/drive-actions.ts`), not one framework for all.
- **Delete the code of the update to 0.5.0** (S): `runUpdatePass` (`apps/api/src/lib/home/update-pass.ts`), `update-accounts.ts`, the `old_sheets` list and the 10-minute `start_period` in `docker-compose.yml`. Once no install may update from 0.4.x in one step; the launcher then refuses an older one.
- **A test's saved "real" module is the mocked one** (M): About 90 test files save `await import(...)` without a copy, and `mock.module` changes it in place, so the mock leaks into later files. Copy it, then fix the tests that leaned on the leak.
- **The longest domain docs need a cut** (M, a doc at a time): EXPORT.md first, then DOCS, SHEETS, CALENDAR and BACKUP, through the [domain-doc skill](../.claude/skills/domain-doc/SKILL.md). ARCHITECTURE.md still carries facts that belong in SELF-HOSTING.md, BACKUP.md and EXPORT.md.
