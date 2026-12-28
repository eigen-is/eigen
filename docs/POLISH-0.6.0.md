# Polish before 0.6.0

No new features until 0.6.0 ships: we make what is there solid, consistent and simple. This list comes from audits of everything that changed since 0.5.2, done on 28 December 2026 at `52aac3614b` and `b4bfc224e7`. What waits until right after the release is in [POLISH-AFTER-0.6.0.md](POLISH-AFTER-0.6.0.md), the design for sign-in in [its proposal](proposals/PROPOSAL_SIGN_IN.md).

**One round is one subject**: a branch of its own, all reviews of the [orchestrate skill](../.claude/skills/orchestrate/SKILL.md), and the owner's yes before it lands, so `develop` can ship at any moment. The rounds are in order: first what loses someone's work, then what people see, then the clean-ups. A finished row goes in the commit that finishes it, a finished round goes whole, and the file goes with the release.

**How sure a row is** stands in it. *Run* means it was reproduced against the real code, *read* means nobody ran it, so reproduce it first. A fix named here is a hint, not a spec. Line counts are estimates. Effort is XS / S / M / L.

## Right away

- [ ] **A second `/reply` in Chat can go to the wrong person** (XS, run in a hook test, in 0.5.2 too): Bob whispers and you `/reply`; then Jan whispers and you `/reply` again, and Bob gets it. `findLastWhisperFrom` in `use-chat-room.ts` puts the person you last answered before the newest whisper, while the help article and CHAT.md promise the last whisper you received. Drop `lastWhisperFromRef`, 4 lines less, and test who gets the reply.

## Round 1: Sheets, what you type lands where you type it

About twenty fixes since 0.5.2 are about the open cell. Its address is kept twice: the text is drawn at the selection and saved to another field, and every menu row must remember to save it first (`saveEditThen`, 12 places).

- [ ] **A sort by someone else makes your Enter overwrite another row** (S, run): You type in B3, a colleague sorts, B3 now holds another row, and Enter replaces its text without a word. The worker tells the grid only about inserted and deleted lines (`MovedLines` in `engine/book/log.ts`, `followLines`). Name a sort and a cut-paste there too, and mark the open cell as gone (`editingCellGone`) when it lies in them: the text stays on screen to copy, and Enter says so. About 15 lines; the notice needs other words. You then also get it when your own row didn't move. The row in [SHEETS-TODO.md](SHEETS-TODO.md#sync-and-undo) about the selection is the other half.
- [ ] **Typing in a merge made from below lands in a hidden cell** (S, run): Drag from B2 up to A1, merge and type: the text goes to B2 and the merged cell stays empty. `openCellEditor` and `commitEdit` should use the merge's first cell.
- [ ] **One address for the open cell** (M, design tried in part): Draw the text where it is saved, and let `Session.step` save the open text before any edit that needs it, so the 12 `saveEditThen` places go. About +20 lines. It touches every edit, so it comes after the two rows above, with all sheet tests on it.
- [ ] **A drag held while a colleague deletes the sheet writes to the next sheet** (XS, run): Clear the drag in `changeSheet` (`state/view.ts`), about 5 lines. Rare.
- [ ] **Small ones** (XS, read): `usePresence` copies the shared `useAwarenessIdentity` (-8 lines). The filter by color lists one color twice, in capitals and small letters (`toHexColor`).
- [ ] **A lost test for picking a cell in a formula** (XS, proven by breaking the code): Nothing checks any more that the caret ends behind a reference you replace, so the next key could land in front of it. Two lines in `formula-pick.test.tsx`. The code is right today.

## Round 2: Calendar, moving a series keeps every date

- [ ] **A monthly series loses dates when all of it moves** (M, run): Every third month on the 28th, moved from 28 April to 1 May for all events, has 1 April and 1 July and no 1 May. Monthly on the 1st until 15 September, moved one day back, loses one date. The code counts in days while months differ in length, and three searches repair the result, the reason for six fixes so far. Count in months for monthly and yearly rules: one function gives the rule, the start and the new place of each changed date. Two designers came to it apart from each other, and a prototype made 0 mistakes in 70,975 random moves where today's code made 1,828. About -35 lines. Still to prove: time zones, all-day events and the route. 3,500 lines of tests pin today's behavior.
- [ ] **No test splits an all-day series at a date** (XS): `calendar/series-edit.test.ts` stays green when the split loses the last date and gives it a time. One all-day split with a count, 12 lines.

## Round 3: Pictures that upload

The document first stores a temporary name, so a second write must follow. Each of the five fixes since 0.5.2 is about that second write, and two take an earlier one back.

- [ ] **Store the final file name at once and drop the sweep** (M, read, decided by the owner in [ROADMAP.md](ROADMAP.md#nothing-typed-or-uploaded-gets-lost)): The sweep removes a colleague's upload that takes over a minute, for everyone. About -115 lines in Docs, Slides and Vector. Three things to solve in the plan: a download must keep the original file name, a colleague sees "missing" during the upload and may delete the picture, and a failed upload must still be removed. The way out if that gets big: insert the picture after its upload, as Sheets does, where it appears later and is lost when its footnote closes first.
- [ ] **If that has to wait, delete only the sweep** (S, read): `use-zombie-media-sweep.ts`, its two callers and its test, about -180 lines. A tab closed during an upload then leaves a loader or an empty box until someone deletes it, which is better than losing a colleague's picture.

## Round 4: Storage, backup and search

- [ ] **A file the server can't read counts as a file that isn't there** (S, run): A download says "not found", and a backup finishes without the file and with only a warning. Fixed four times at a caller; the question itself answers wrongly. `exists` and `size` of `LocalStorage` and `LocalFilesystem` say "no" only when there is no such file, and fail on any other error. A folder still counts as "no file". One unreadable file then fails the backup, as on S3 today. About 10 lines and a test.
- [ ] **Two S3 calls miss what the others have** (XS, read): `checkS3Connection` has no time limit, and `S3Storage.delete` does not try again.
- [ ] **A file can stay out of search until its next change** (XS, run): `ContentReindexQueue` missed the fix its twin `UploadQueue` got in e2c0d3f755. Copy the `await null` too, or the queue hangs. Rare, and nothing stored is lost.
- [ ] **Three copies of "read the size of a closed database" become one** (XS, read): about -15 lines.
- [ ] **Tests for what guards stored data** (S, each proven by breaking the code): two timed-out uploads of one document may leave the older bytes in the bucket (`storage/upload-queue-chaos.test.ts`, the guard on `orphan.count` in `upload-queue.ts`); a backup that skips an unreadable calendar database passes (`backup/snapshot-modes.test.ts`, one row); the restore's guard against a path in a pending upload's row (`cli/restore.test.ts`, 10 lines); the race in `versioning/restore.test.ts` ([KNOWN-ISSUES.md](KNOWN-ISSUES.md#code-and-tests)), where waiting for the reindex queue before closing the database is the likely fix, though nobody could reproduce it.
- [ ] **Test the converter of 0.5.2 spreadsheets** (S, proven by breaking the code): 7 of the 12 old condition words, "does not contain", the fill of a highlight and a formula with a dead link have no test. The converter reads right, but a later slip would change people's workbooks without a word. A table and a larger fixture in `sheets/book-codec.test.ts`, 35 lines.

## Round 5: Accounts and access

- [ ] **SCIM and SSO know a person by the same id** (S–M, tried in part): Step 2 of [the sign-in proposal](proposals/PROPOSAL_SIGN_IN.md). SCIM is new in 0.6.0, and this closes the roadmap's row about a leaver whose account stays active. It also lets Pocket ID find the people it deleted, by an answer to `GET /scim/v2/Users`, which is always empty today.
- [ ] **An org admin outside a team can make a chat room in it** (XS, the owner's choice): `requireTeamAccess` allows it and CHAT.md says so, while elsewhere a team's data is for its members only (`requireSelfOrMember`). The advice is members only: one line and a line in CHAT.md.
- [ ] **Tests that a route uses its access check** (S, each proven by breaking the code): the SCIM key is tested on 3 of 10 routes, so loop over all of them (`auth/scim.test.ts`, 12 lines); an export by someone without access (`export/document-export-route.test.ts`, 15 lines); a convert by someone who can't write, where a later check still refuses it (`import/import-document.test.ts`, 15 lines).

## Round 6: What people see

- [ ] **A failed load looks like "nothing here"** (S, read): Chat tells members to request access to their own room when the permission request fails (`ChatRoomView`). `useTeams` hides its error. Admin's lists, Chat's start page, Calendar's main view and the Contacts page show an empty list. The document editors do it right, with a retry (`EigenDocEditorRoute`). About +40 lines. Two were seen in the browser with the calls made to fail: Chat says "No messages yet. Start the conversation!", since `useChatRoom` hands on `isLoading` but no error, and Contacts waits forever and asked the server 37 times in 19 seconds, since its route swaps the list for the wait sign while `useContacts` loads, and the list asks again each time it comes back. `ContactsList` has its own wait sign and error, so the route's early return can go; check that a link to one contact doesn't flash "Contact not found". What the bell, the version history and the activity panel show is a choice for the owner.
- [ ] **One look for a failed load** (S, look chosen by the owner): A page, list or panel with room for it shows the default sentence of `ErrorState` in red ("Encountering the null vector: a rendezvous with nothing at all.") and in the muted `detail` line what failed and why, such as "Could not load emails. Server error (500)". Today Drive shows only the sentence, Mail only the reason in red, and 13 places have words of their own ("Failed to load", "An error occurred while loading", "Error loading", "Couldn't load"). A small spot such as a sidebar section keeps one short line, "Could not load ...". Screens that are no failed load, such as an invite link that expired, keep their words. LAYOUT.md says that a failed Drive list shows no detail, so that sentence changes too. `check-standards.ts` can hold the wording.
- [ ] **A link at the end of a sentence breaks in our mails** (XS, run): "Join here: {inviteLink}." takes the full stop into the link. `autolinkUrls` should follow the rule of `findWebLinks`. The default text is safe.
- [ ] **Four uploads and downloads make their own error** (S, read): A refused contact photo shows raw JSON. `useUploadContactAvatar`, `uploadDraftAttachmentRequest`, `useUploadBackup` and `usePrintPdf` go through `appErrorFrom`, about -17 lines.
- [ ] **Keys** (S, read): Delete with a menu open removes a point of a line in Slides and Vector, as `useDrawingTools` doesn't hear about the menu (run, one line). Enter on the remove button of `ReferenceAttachmentChip` also opens the file. `useSpaceHeld` stays held when the window loses focus. In `ContactAutosuggest`, the Enter that finishes a Japanese or Chinese word picks a recipient; use the sheet's `imeOwnsKey` rule.
- [ ] **Code has no colors in the details beside Drive's list** (S, run, look chosen by the owner): Quick preview colors a code file, while the same colored text stands there in plain black, since the colors belong to the dark code block of `eigen-prose` and the small preview gives code a class of its own (`drive-preview-code` in `drive-preview.tsx`). Give code the colors of `eigen-prose` there too, on that block's dark color up to the edges of the box, with no light border around it. `drive-preview-code` goes.

## Round 7: The same thing, a different look

Found by putting pictures of the apps side by side. Sizes are small, one to ten lines unless a row says more.

- [ ] **The field to add a person hides that names work** (XS, run): Share and Edit calendar say "Enter email addresses", New chat says "Add people by name or email...". Use New chat's words as the default `placeholder` of `ContactAddRow`.
- [ ] **The three dots and the notification bell have no black label** (S, run, about 25 lines): `KebabTrigger`, `ContextMenuButton` and `NotificationBell` get the tooltip the other icon buttons show, as `CommentFilterButton` joins it with a menu. It must not stay open over the menu.
- [ ] **A team without its picture** (S, run, about 40 lines): The menus that pick a team in Share, Edit calendar and New chat show a people icon, where the sidebars show the team's picture. It is the third copy of that menu, so make it one in `packages/ui`.
- [ ] **People stand 4 pixels left of "Me" and "Unassigned"** (XS, run): The list in `MemberCommandList` lacks the padding its pinned rows have.
- [ ] **Two signs for spam** (XS, run): Report spam in `email-detail.tsx` and `email-context-menu.tsx` shows a triangle, the folder another sign. Use `MAILBOX_ICONS`, as Archive and Trash do.
- [ ] **A height the select ignores** (XS, run): Calendar's "Week" is 36 pixels high beside "Today" at 32, as the select's own rule beats the class. Use `size="sm"` there and in Admin's security log, and drop the class that does nothing from the two role selects. A check for a height class on a select without `size` gives 4 hits today and no false alarms.
- [ ] **Small ones** (XS, run): "Attach file" in Mail becomes "Add attachment"; the buttons of `DocumentShareCluster` get the 4 pixels between them that most bars have (check where Docs and Sheets fold theirs away); a label's dot in `sidebar-item.tsx` takes the place of a 16 pixel icon, so the names line up.
- [ ] **A rule for reviews** (XS): When a change draws a thing another app also draws, such as a person, a team, a color or an error, the reviewer puts both pictures side by side. It goes into the UI seat of the orchestrate skill.
- [ ] **Pale colors in the card form of Stickies** (XS, run, chosen by the owner): The form shows the same strong dots as the filter row and the right-click menu, not the pale paper colors, which are hard to tell apart in dark mode. About 5 lines in `card-form.tsx` and `color-picker.tsx`; the card itself keeps its color.
- [ ] **For the owner to choose**: Editor and Viewer in Calendar, as in Drive, instead of "Can edit" and "Can view" (recommended, not strongly); one look for the empty side panels Comments, Activity, Outline and Attachments through `EmptyState` (recommended, about 20 lines).

## Round 8: Clean-ups and tests

- [ ] **Options nobody uses** (S, about -25 lines): `lineNumbers` and `startLine` of `CodeBlockContent`, `disabled` of `ChoiceMenuSub`, `enabled` of `useSharedCalendars`, `status` of `buildXmlResponse`, the message of `requireRead`, two placeholders of `CardForm`. `multiSelect` and `multiple` of `DrivePickerWithUpload` always go together: make them one.
- [ ] **`dayjs` can go** (XS): One line in sheet's `keyboard.ts` uses it, and lib's date helpers do the same.
- [ ] **A picture address nobody reads or frees** (XS): `localUrl` in `email-draft.tsx`.
- [ ] **Three cheap checks in `check-standards.ts`** (S): a "one job, one file" table for things a shared helper does (a hand-built `AppError` from an answer, the awareness field `'user'`, `createImageBitmap`, a path segment or regex escaped by hand: 9 hits today, 1 false); a list read with `data = []` and a loading flag but no error (21 hits, about 3 false); lists of literals in a route schema (13 hits, 1 false). The last two start as a ratchet.
- [ ] **Mail folder tests** (S, proven by breaking the code): a delete cut off by a crash finishes when the Home opens again; deleting `Projects` leaves `ProjectsOld`; a delete stops when the Home closes (`mail/mail-folder-routes.test.ts`, `mail/mail-folders.test.ts`, 15 lines).
- [ ] **Tests that don't say which or when** (S, proven by breaking the code): `#` and Delete in Mail are never checked for the mail they act on (`mail-route.test.tsx`, 20 lines); a second save with Mod+S while one runs (`code-editor.test.tsx`, 12 lines); the time zone Edit event sends (`edit-event-dialog.test.tsx`, 2 lines).
- [ ] **The soak's summary can say PASS when it failed** (XS, run): When sign-in fails after the restore, the job is red but `summary.txt` opens with `PASS`. Remove `final-check.json` and `summary.txt` before the round trip in `docker/soak/soak.sh`, 2 lines.
- [ ] **`preview/preview.test.ts` counts other tests' jobs** (XS, run): Four tests turn red when another test left a job. Count only their own.
- [ ] **Docs that contradict each other** (S): CODE-STANDARDS.md forbids a header comment on a test file, 278 have one, and those we read are useful: allow a short one that says which contract the file holds. TESTING.md bans time limits in tests while CONTRIBUTING.md and FORMULA.md rely on some. FORMULA.md and the sheet suite repeat a law under different variables. TESTING.md and KNOWN-ISSUES.md name a test file by an old or unclear path. COLLAB.md says `collab-membership-revoke.test.ts` pins more ways out than it does.

## Last, right before the tag

- [ ] **Update a copy of a real 0.5.2 server**: spreadsheets, chats on S3 and SSO passwords change for good, so look at real data after the update, and at a restore of the backup the update makes.
- [ ] **Run the MinIO tests by hand** (`scripts/s3-local/README.md`): CI never runs them.
- [ ] **By hand on real devices**: hold and drag a slide on an iPad, follow someone on a Stickies board on an iPhone, and open an exported Excel, Word and PowerPoint file in Office.
