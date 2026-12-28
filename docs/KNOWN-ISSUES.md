# Known issues

Bugs and technical debt we know of and don't plan yet, grouped by area. Pick one up when you work in its area, or when someone runs into it. A proven bug that loses data, leaks access or can take the server down is planned work and sits in [ROADMAP.md](ROADMAP.md). A bug in an app with a backlog of its own sits there: [DRIVE-TODO.md](DRIVE-TODO.md), [DOCS-TODO.md](DOCS-TODO.md), [CANVAS-TODO.md](CANVAS-TODO.md), [SHEETS-TODO.md](SHEETS-TODO.md) and [CHARTS-TODO.md](CHARTS-TODO.md).

**A row is one to three sentences**: what goes wrong, where in the code, and the fix if it is known. A bug we checked but don't think is worth building now sits under [Parked for now](#parked-for-now), with what would make us pick it up. One we decide to live with for good gets no row: it becomes an `Accepted:` line in its domain doc, or nothing. A fixed row goes in the same commit as its fix. The first rows of an area are the ones to take first.

**Legend**: effort is XS / S / M / L. A word after it, such as *migration* or *route*, is something the owner says yes to right before it is built.

## Calendar

- **A guest who deletes one date and then accepts it again sends no answer by mail** (S): The deleted date's row holds no link to the organizer, so only the decline goes out. Take the link from the series (`rsvpForOccurrence`).
- **A file with thousands of deleted dates takes more disk than the quota counts** (S): Each deleted date is a row of its own, so a 595 KB CalDAV PUT with 35,000 of them counts as 4 MB and takes 28 MB. Reproduced; a mail is held to 1,000.
- **A series in a time zone only its file defines drifts an hour across summer time** (M): Such as Outlook's "Customized Time Zone". It is expanded in UTC, while single events read right through `vtimezoneOffset` (`apps/api/src/lib/ical/vtimezone.ts`).
- **Two windows that both edit a calendar's shares overwrite each other** (S): Edit calendar sends the whole list once it was edited, so the later save gives access back to someone the first removed. In the app only the calendar's owner can, in two tabs or on two devices. Send only what to add and remove, as Drive's Share does (`acceptShares` in `apps/api/src/lib/calendar/shares.ts`).
- **A team calendar shared by name with someone outside the team never loads for them** (S, a product choice): It shows in their list, but its events answer 403 (`checkCalendarAccess`). Refuse such a share, or let them in.
- **A series that repeats several times a day treats each day as one date** (M, a design, a *migration*): A date is keyed by its day (`occurrenceDate`), so a delete or an edit of the 20:00 one hides 08:00 too, and the file then names 08:00, which a synced phone drops instead. Only an import, a CalDAV client or a mail makes such a series.
- **A monthly weekday series that moves can lose or gain its last date** (S): Its rule counts the weekday again, such as from the second Monday to the third Wednesday, which can fall later or earlier in the last month than the `UNTIL` moved (`shiftRRuleDays` in `apps/api/src/lib/calendar/recurrence.ts`). Set the end to the new rule's date in that month.

## Mail

- **`from:` and `to:` miss a capital outside ASCII** (S, a product choice): `from:Özlem` and `from:Иван` find nothing, though the plain word does, since `searchMail` compares with SQLite's `lower()`, which folds ASCII only. Asking the word index for the sender instead would fix it and end the slow scan of a rare sender, but it matches the start of a word, so `from:bank` no longer finds rabobank.
- **A mail can be starred only with the S key** (S, a UI choice): No button or menu row stars a mail, and the key works only once keyboard shortcuts are turned on (`use-mail-shortcuts.ts` in `apps/mail`).

## Contacts

- **An import of a big `.vcf` file holds up the server** (S): A file of a thousand cards holds it for about a second, since `importCards` (`apps/api/src/lib/contacts/transfer.ts`) handles every card with no turn for other requests. Give it one between chunks with `inChunks`, as a delete of many contacts has.

## Storage, versions and collaboration

- **A slow download reads as slow storage** (S, copy): After 10 s the loading screen of an editor says "Storage is responding slowly, still connecting…", also while a slow connection is still bringing a large document. The words are the owner's choice, and the help article `working-offline.md` quotes them.
- **An upload to S3 cannot be aborted** (S–M): Eigen sets no time limit on a direct PUT, and an overwrite holds the path's lock until it ends ([STORAGE.md](STORAGE.md#every-storage-read-has-a-30-s-idle-deadline)). At most 32 files of one upload are on their way at once, so PUTs that hang keep the files after them waiting ([STREAMING_UPLOADS.md](STREAMING_UPLOADS.md#each-file-part-streams-to-a-temp-file)). It isn't tried again when the bucket refuses. `signedS3Request` already takes a signal and may be the way; unchecked on MinIO and Hetzner. A `test.failing` in `storage/upload-queue-stall.test.ts` pins it.
- **A drive that lost its `metadata.db` opens empty** (S, a design choice): When the file is missing or 0 bytes, `Mount.open` makes a new one, so the drive opens with no files and nobody is told, while the files are still in its `data/`. Refusing to open when `data/` holds files would raise the alert a damaged one raises, but says nothing about an S3 drive.
- **A home that can't open as a whole alerts nobody** (S, a small design): When a team's `shared.db`, `calendar.db` or `mail.db` is damaged, its drives and calendars vanish from everyone's lists with only a log line (`getFromHomes`), where one damaged drive alerts the owner.
- **A comment saved offline can hang when a colleague saves one too** (S–M, cause not found): Back online, the New comment dialog of the person who was offline keeps spinning and sends nothing, seen in Docs. When only they saved one, it does go on. `useCreateCommentCard` (`packages/lib/src/core/comments/hooks/use-create-comment-card.ts`), which every app with comments uses, waits for the request that makes the thread, which TanStack Query holds while offline: start there. Copying the text and loading the page again gets you out.

## Sharing, teams and accounts

- **Sharing with many people at once can lose some of the emails** (S): Each recipient's mail opens a connection of its own, all at the same moment, and a mail server that takes 50 or fewer refuses the rest (`emailCollaborators` in `apps/api/src/lib/drive/sharing.ts` and the share mails in `acl-propagation.ts`). Send them one after another, as Calendar's `mailQueue` does.
- **Admin can make an account that can't sign in** (S): On a sign-in provider's domain that is not the mail domain, **Create** with a password takes an address such as `jürgen@acme.com`, but better-auth's password sign-in checks the address with `z.email()` and refuses it, and SSO refuses it too. `createMember` (`apps/api/src/lib/user/member.ts`) and the dialog's `addressProblem` should refuse what neither way in takes.
- **Members on an international mail domain see `xn--` in their own address** (S): On a server whose mail domain or SSO member domain is, say, `münchen.de`, a member's account holds the `xn--` form and the screens show it as stored ([IDENTITY.md](IDENTITY.md#every-spelling-of-an-address-is-one-person)). Show it through `cleanAddress`, first in `shownPerson` (`packages/lib/src/core/public/hooks/use-person.ts`), then where a page prints `user.email`.

## Interface

- **Cancel or Save on a page's edit form drops the focus** (S): Team settings and a user's page in Admin take away the button that had the focus, so a keyboard user starts over at the top. FORMS.md promises it goes back to what opened the form. `useFocusReturn` does this through `data-focus-key`, which the Edit button in Team settings lacks.
- **A failed name lookup is asked again one person at a time** (S): A screen asks for all its people in one request (`user-batcher.ts`), but when that fails each person's query retries on a timer of its own, so Admin's users page with 190 people sends about 190 requests at once. The per-IP limit of 1,000 a minute can then refuse other work. Retry the request in the batcher, and set `retry: false` in `personQuery`.
- **Dragging a scrollbar may not stop Follow in Safari and Firefox** (S): Not tried there. A press ends Follow (`onOwnInput`), and a browser that sends no press for its scrollbar pulls the view back until you press **Stop**. The wheel, a key and a click do end it.
- **Following someone on a Stickies board is not tried on an iPhone** (S): Follow turns the board's snap off while it moves the board (`useBoardFollow`). If Safari on iOS keeps snapping, the board jumps between two columns.
- **⌘K and ⌘A in a list ignore a non-Latin layout** (S): On a layout such as Russian, Ctrl+K doesn't open the search and Ctrl+A doesn't select every row, as both compare the typed letter (`use-palette-shortcuts.ts`, `use-keyboard-list-navigation.ts`). Match them with `matchesKeyboardEvent`, as undo does. Then only the system's own key counts, and ⇧⌘K no longer opens the search, which DOCS.md names.
- **Text you type can land in a comment's reply** (S): With a thread open, you type in the sheet while a colleague deletes that comment and then undoes it. The thread comes back live and takes the focus, so your next words and Enter are posted as a reply. Seen in Sheets; the column is shared (`focusComposer` in `use-comments-column.ts`), so Docs, Slides and Vector may have it too. Take the focus once per open, not each time the thread mounts.
- **Two people without a photo can look the same in the top bar** (S, a UI choice): Each is a plain circle in a color of their own. The ring in their cursor color and the name on hover help. A first letter in the circle would help everywhere in Eigen.

## Code and tests

- **The longest domain docs need a cut** (M per doc): EXPORT.md first, then SHEETS and DOCS, through the [domain-doc skill](../.claude/skills/domain-doc/SKILL.md). ARCHITECTURE.md still carries facts that belong in SELF-HOSTING.md, BACKUP.md and EXPORT.md.
- **A restore test can lose a race** (S): "a document whose stored object is gone is restored over its crash temp" (`restore.test.ts`) failed once in a full check and never in 90 runs alone. By the logs, a background text extraction opened the sheet while the test faked the crash. The test should wait for that extraction first.

## Parked for now

Checked on 23 December 2026: real, but rare or harmless, or without a clean fix. Maybe pick one up later, when its trigger shows. Until then a review doesn't report it again.

- **Calendar: an outside organizer's move resets a date the guest set apart** (S): When the mail that moves the series doesn't name that date, a date the guest declined or deleted comes back with the series' answer, and its own reminder is gone (`decideInboundRequest` in `apps/api/src/lib/calendar/invitations.ts`). A move made in Eigen loses only the reminder. Keeping it means guessing where the organizer moved it. Trigger: a calendar app that sends a moved series without its edited dates.
- **Calendar: a guest who deletes "This and following events" declines the whole series** (M): The guest keeps the earlier dates, but the organizer hears a decline of the series, since a decline names one date or the series (`tellDeleted` in `apps/api/src/lib/calendar/events.ts`). An endless series has no list of later dates to decline. Trigger: organizers who are misled by it.
- **Calendar: a calendar can grow past what one `.ics` imports back** (M): A whole-calendar export has no limit, and an import stops at 5 MB or 10,000 events. Nothing is lost, the import is refused. Needs an import in parts, not larger constants. Trigger: someone who can't bring a large calendar over.
- **Mail: the body lives in the `emails` row** (M, migration): A `from:`, `to:` or `has:attachment` search without a word scans every body, 0.1 to 0.4 s at 100,000 messages. The fix is a side table for the body, filled in the update pass. Trigger: a real mailbox where search is slow.
- **SSO: a person removed, added back, reactivated and removed again at authentik within about four hours stays active** (no fix in Eigen): authentik has no link to them until it next saves or fully syncs that person, so it sends no DELETE. Disabling them at authentik works, and so does Deactivate in Eigen. Read in authentik's source, not run. Trigger: authentik changes this.
- **Backup: a large database holds up every request while it is checked or copied** (M): A check takes about 1 s per GB and a backup's `VACUUM INTO` about 10 s for 1.5 GB, all in the API's process ([BACKUP.md](BACKUP.md)). A child process for `verifyFolder` removes only the shorter pause; the copy has no design yet. Trigger: a real install with a database that large.
- **Export: a PDF or Office export re-encodes every picture each time** (S–M): About 0.14 s of CPU per photo, on one of the 4 slots uploads and previews share (`prepareMedia` in `apps/api/src/lib/export/media.ts`). A cache costs disk and invalidation. Trigger: people who wait on repeated exports.
- **Sharing: someone who left a team can miss the notice of a new share** (S): Their `shared_paths` row stays, so when an item of the team is later shared with them by name, `receiveSharedPathChange` (`apps/api/src/lib/drive/shared-with-me.ts`) sends no notice. The item does show in Shared with me. Trigger: a leave that has to clean up a person's shares anyway.
