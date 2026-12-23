# Known issues

Bugs and technical debt we know of and don't plan yet, grouped by area. Pick one up when you work in its area, or when someone runs into it. A proven bug that loses data, leaks access or can take the server down is planned work and sits in [ROADMAP.md](ROADMAP.md). A bug in an app with a backlog of its own sits there: [DRIVE-TODO.md](DRIVE-TODO.md), [DOCS-TODO.md](DOCS-TODO.md), [CANVAS-TODO.md](CANVAS-TODO.md), [SHEETS-TODO.md](SHEETS-TODO.md) and [CHARTS-TODO.md](CHARTS-TODO.md).

**A row is one to three sentences**: what goes wrong, where in the code, and the fix if it is known. A bug we checked but don't think is worth building now sits under [Parked for now](#parked-for-now), with what would make us pick it up. One we decide to live with for good gets no row: it becomes an `Accepted:` line in its domain doc, or nothing. A fixed row goes in the same commit as its fix. The first rows of an area are the ones to take first.

**Legend**: effort is XS / S / M / L. A word after it, such as *migration* or *route*, is something the owner says yes to right before it is built.

## Calendar

- **An edited date reads as "Does not repeat"** (S): Its row holds no rule, so Edit event shows **Does not repeat** and its details show no repeat line (`fieldTimes` in `apps/calendar/src/components/edit-event-dialog.tsx`, `event-detail.tsx`). Show the series' rule, which `useMailsGuests` already loads, and compare a save against it too, or an unrelated save would send the rule.
- **Save with nothing changed still asks and writes when the stored text has spaces around it or is empty** (XS): Edit event compares the trimmed form against the stored title, description and location (`save` in `apps/calendar/src/components/edit-event-dialog.tsx`), so a title ending in a space is written again and can ask to mail the guests, and an empty `DESCRIPTION:` asks its questions for nothing. Compare against the trimmed stored value.
- **A calendar's changes don't reach a team's members live** (S): `notifySharedCalendarUsers` (`share-propagation.ts`) tells only the people a calendar is shared with by name, so a team calendar's members, and a team a personal calendar is shared with, see a change only after a refetch ([SSE.md](SSE.md#a-drive-event-reaches-everyone-who-can-read-the-path)). Creating, renaming or deleting a team calendar reaches no member either. Broadcast to the members who are online, as `Mail.broadcast` does through `loadedReaders`.
- **A series in a time zone only its file defines drifts an hour across summer time** (M): Such as Outlook's "Customized Time Zone". It is expanded in UTC, while single events read right through `vtimezoneOffset` (`apps/api/src/lib/ical/vtimezone.ts`).

## Mail

- **`from:` and `to:` miss a capital outside ASCII** (S, a product choice): `from:Özlem` and `from:Иван` find nothing, though the plain word does, since `searchMail` compares with SQLite's `lower()`, which folds ASCII only. Asking the word index for the sender instead would fix it and end the slow scan of a rare sender, but it matches the start of a word, so `from:bank` no longer finds rabobank.
- **A mail can be starred only with the S key** (S, a UI choice): No button or menu row stars a mail, and the key works only once keyboard shortcuts are turned on (`use-mail-shortcuts.ts` in `apps/mail`).

## Comments, chat and notifications

- **A chat toast shows while you are in that room** (S): `handleNotificationSSEvent` (`packages/lib/src/core/notification/sse-handlers.ts`) raises one for every new message, in an open comment thread too. `useAutoMarkChatRead` knows which thread is open. Skip the toast, not the bell row, for it, and still show one when the tab is hidden.

## Storage, versions and collaboration

- **A large document never syncs on a slow connection** (M): The whole state is one WebSocket message, and y-websocket closes a socket that is silent for 30 s, so a 12.3 MB sheet needs about 0.5 Mbit/s. Load the stored state over HTTP before the socket opens, as a reader who is not live does ([COLLAB.md](COLLAB.md#a-reader-who-is-not-live-loads-the-stored-state-over-http)).
- **An upload to S3 cannot be aborted** (S–M): Eigen sets no time limit on a direct PUT, and an overwrite holds the path's lock until it ends ([STORAGE.md](STORAGE.md#every-storage-read-has-a-30-s-idle-deadline)). It isn't tried again when the bucket refuses. `signedS3Request` already takes a signal and may be the way; unchecked on MinIO and Hetzner. A `test.failing` in `storage/upload-queue-stall.test.ts` pins it.

## Sharing, teams and accounts

- **The ACL route stores an entry that gives nothing** (XS): An API client that adds a person, team or outside address with neither read nor write gets a 200, and an outside address gets a share mail for a file it can't open. The Share dialog never sends it. Refuse it in `mergeACLDelta` (`apps/api/src/lib/drive/acl.ts`).
- **A screen reader hears "Team members" and not which team** (XS): A team's row in Share's access list is a button whose `aria-label` replaces the name (`packages/ui/src/components/user/owner-info-popover.tsx`). Keep the label only where the button shows just an avatar.
- **Members on an international mail domain see `xn--` in their own address** (S): On a server whose mail domain or SSO member domain is, say, `münchen.de`, a member's account holds the `xn--` form and the screens show it as stored ([IDENTITY.md](IDENTITY.md#every-spelling-of-an-address-is-one-person)). Show it through `cleanAddress`, first in `shownPerson` (`packages/lib/src/core/public/hooks/use-person.ts`), then where a page prints `user.email`.

## Interface

- **The number boxes in a side panel have no name** (S): A screen reader reads X, Y, W, H and Angle in Slides, Vector and Sheets' floating objects, and a picture's or text box's numbers in Docs, as a bare number, because `PropertyRow`'s label is not tied to its field. Pass the row's label on to `PropertyNumberInput` and Docs' `FigureField`, and spell out short ones such as "Horiz.".
- **Cancel or Save on a page's edit form drops the focus** (S): Team settings and a user's page in Admin take away the button that had the focus, so a keyboard user starts over at the top. FORMS.md promises it goes back to what opened the form. `useFocusReturn` does this through `data-focus-key`, which the Edit button in Team settings lacks.

## Code and tests

- **The longest domain docs need a cut** (M per doc): EXPORT.md first, then SHEETS and DOCS, through the [domain-doc skill](../.claude/skills/domain-doc/SKILL.md). ARCHITECTURE.md still carries facts that belong in SELF-HOSTING.md, BACKUP.md and EXPORT.md.

## Parked for now

Checked on 23 December 2026: real, but rare or harmless, or without a clean fix. Maybe pick one up later, when its trigger shows. Until then a review doesn't report it again.

- **Calendar: an outside organizer's move resets a date the guest set apart** (S): When the mail that moves the series doesn't name that date, a date the guest declined or deleted comes back with the series' answer, and its own reminder is gone (`decideInboundRequest` in `apps/api/src/lib/calendar/invitations.ts`). A move made in Eigen loses only the reminder. Keeping it means guessing where the organizer moved it. Trigger: a calendar app that sends a moved series without its edited dates.
- **Calendar: a guest who deletes "This and following events" declines the whole series** (M): The guest keeps the earlier dates, but the organizer hears a decline of the series, since a decline names one date or the series (`tellDeleted` in `apps/api/src/lib/calendar/events.ts`). An endless series has no list of later dates to decline. Trigger: organizers who are misled by it.
- **Calendar: a calendar can grow past what one `.ics` imports back** (M): A whole-calendar export has no limit, and an import stops at 5 MB or 10,000 events. Nothing is lost, the import is refused. Needs an import in parts, not larger constants. Trigger: someone who can't bring a large calendar over.
- **Mail: the body lives in the `emails` row** (M, migration): A `from:`, `to:` or `has:attachment` search without a word scans every body, 0.1 to 0.4 s at 100,000 messages. The fix is a side table for the body, filled in the update pass. Trigger: a real mailbox where search is slow.
- **SSO: a person removed, added back, reactivated and removed again at authentik within about four hours stays active** (no fix in Eigen): authentik has no link to them until it next saves or fully syncs that person, so it sends no DELETE. Disabling them at authentik works, and so does Deactivate in Eigen. Read in authentik's source, not run. Trigger: authentik changes this.
- **SSO: deleting someone at authentik who became an Eigen admin gives no warning** (XS, help text): SCIM leaves admins alone and answers 404, which authentik takes as gone (`scimMember` in `apps/api/src/lib/user/scim.ts`), so the account stays active until an admin deactivates it in Eigen. The SCIM help article says a refused person shows as a warning, which is wrong for a delete. Trigger: the next edit of that article.
- **Backup: a large database holds up every request while it is checked or copied** (M): A check takes about 1 s per GB and a backup's `VACUUM INTO` about 10 s for 1.5 GB, all in the API's process ([BACKUP.md](BACKUP.md)). A child process for `verifyFolder` removes only the shorter pause; the copy has no design yet. Trigger: a real install with a database that large.
- **Export: a PDF or Office export re-encodes every picture each time** (S–M): About 0.14 s of CPU per photo, on one of the 4 slots uploads and previews share (`prepareMedia` in `apps/api/src/lib/export/media.ts`). A cache costs disk and invalidation. Trigger: people who wait on repeated exports.
- **Sharing: someone who left a team can miss the notice of a new share** (S): Their `shared_paths` row stays, so when an item of the team is later shared with them by name, `receiveSharedPathChange` (`apps/api/src/lib/drive/shared-with-me.ts`) sends no notice. The item does show in Shared with me. Trigger: a leave that has to clean up a person's shares anyway.
