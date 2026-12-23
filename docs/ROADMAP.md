# Roadmap

What we plan to build on the road to a trustworthy 1.0, most important first. What waits until after 1.0, or for a trigger, is in [ROADMAP-POST-1.md](ROADMAP-POST-1.md). Bugs and technical debt we know of but don't plan yet are in [KNOWN-ISSUES.md](KNOWN-ISSUES.md). Some apps keep a backlog of their own: [DRIVE-TODO.md](DRIVE-TODO.md), [DOCS-TODO.md](DOCS-TODO.md), [CANVAS-TODO.md](CANVAS-TODO.md) (Slides and Vector), [SHEETS-TODO.md](SHEETS-TODO.md) and [CHARTS-TODO.md](CHARTS-TODO.md).

**A row is one to three sentences**: what is missing, why it matters and what is already decided. A longer design goes into a proposal or the domain doc the row links. Only work we plan to build gets a row, and a bug only when it loses data, leaks access or can take the server down. When work ships, its row goes in the same commit. The longer notes that rows had before are in `git show 7ac610596a:docs/ROADMAP.md`.

**Files stay readable.** Eigen files and backups from 0.5.0 on stay readable, so a change to their format comes with a migration ([ROADMAP-POST-1.md § Format-change work](ROADMAP-POST-1.md#format-change-work)). Self-host tooling is never shimmed: scripts, env files and Compose layouts change outright, an old script is deleted, and running instances get a short note.

**Legend**: effort is S / M / L / XL, a rough T-shirt size. A word after it, such as *migration*, *route* or *package*, is something the owner says yes to right before it is built.

## Before 1.0

The first readers of the public repository are self-hosters trying an install. Nothing they type or upload gets lost. The rows are in order.

### Nothing typed or uploaded gets lost

- **The zombie media sweep can remove a peer's upload** (S–M): A tab removes every `pending:` placeholder still there after 60 s (`useZombieMediaSweep`), so a peer's slow upload disappears for everyone. The fix (owner): Docs, Slides and Vector store the final file name at once, as Sheets does, and the sweep goes.
- **The version saved before a replacing import can be gone the same day** (S, maybe a stored mark): `selectSnapshotsToPrune` (`apps/api/src/lib/versioning/retention.ts`) keeps one version per hour, so the way back from an import, a restore or a save by hand can be deleted by the next automatic version. Needs the owner's choice: keep such a version for a set time, or keep every version of the last day.
- **E2E multi-user collab test suite** ([proposal](proposals/PROPOSAL_E2E_COLLAB_TESTING.md)) (M): Playwright with several clients at once, in CI. Phase 1 is four Docs tests.
- **Edits of a reader who gets write stay unsaved** (S): Someone edits offline, loses write, reconnects as a reader and gets write back on that socket: the server dropped the offline edits, so Yjs holds back all they type until a reconnect, with no warning. `useCollabDoc` could reconnect when the info's `canWrite` turns true, and the handshake sends everything again.

### Polish for the first visitors

The help-center row goes last, so its articles cover what the rows before it built.

- **Download a document and upload it again** ([proposal](proposals/PROPOSAL_PORTABLE_DOCUMENTS.md)) (M, freezes each type's stored shape): One zip per document with its content, media and comments. `streamZip` (`apps/api/src/lib/core/zip.ts`) writes the zip and `openStorageFile` (`apps/api/src/lib/storage/deadline.ts`) reads the media, as they do for a folder's download ([STORAGE.md](STORAGE.md#a-streamed-zip-compresses-nothing-and-avoids-what-older-readers-refuse)). No release offers the download before the upload works.
- **Help center: article gaps** ([HELP-CENTER.md](HELP-CENTER.md)) (S): Missing are the shortcuts of Docs, Sheets and Drive, Docs' import from another doc, a guide to working together, and links from the apps to the right article.

## P0: Data-trust foundation for 1.0

- **Data integrity + verified backups** ([proposal](proposals/PROPOSAL_DATA_INTEGRITY.md)) (M, migration): Backups verify what they pack, but nothing checks the live data. Left: a check wherever new bytes replace good ones, a scheduled sweep that also finds orphaned containers, bucket objects no row names and, on `local` mounts, files and rows that lost each other, an alert, and moving a drive between local and S3.

## P1: High value-per-effort, start next

Includes the bugs that lose data, leak access or can take the server down.

- **A per-home restore cut off by a crash can leave the home empty** (S, a small design): When the disk can't read the note such a restore leaves, the next start deletes it and the home's folder stays empty, while the data sits in the `.pre-restore-` copy beside it (`readRestoringMarker` and `putHomeBack` in `apps/api/src/lib/backup/recovery.ts`). Reproduced with a permission error. Only the note names the owner, so keeping it needs a way to block that home until it can be read.
- **A restore on a new machine can put older bytes over a newer file on S3** (S–M, a second check): Every upload still pending in the archive is replayed, and with no live data to compare, one that reached the bucket after the backup goes back to the archive's bytes. Only the bucket's versioning keeps the newer ones ([BACKUP.md](BACKUP.md#an-s3-mount-keeps-its-bucket-as-it-is)). The way out is to ask the bucket and skip an object newer than the row; the owner decides whether that is worth it.
- **On a full server disk, an overwrite on S3 can fail and still replace the file** (S, a ruling): `Mount.writeFileFromTemp` sends the new bytes to the bucket before it writes the row, and that write can fail when the disk has no room left. The user sees an error, but the old content is gone and a reader gets the new bytes cut at the old size (reproduced with less than 28 KB free). Write the row again once the temp file is gone, or accept it.
- **An address change at the login system can still leave a leaver's account active** (S–M, maybe a stored SCIM link, a *migration*): SCIM deactivates the wrong account, or none, in three cases, each reproduced on Eigen's side: the company moves to a new domain and the old one is no longer proven, so every PUT for its accounts answers 403, disables included; the address changes after the first SSO sign-in but before SCIM first linked the person; and someone who signed in moves to another proven domain (`replaceScimUser` in `apps/api/src/lib/user/scim.ts`). A 404 where the new address is one SSO takes may cover the first, and matching SCIM's `externalId` to the SSO `sub` the other two; the owner picks the design ([SSO.md](SSO.md#a-login-system-deactivates-the-people-it-removes-over-scim)).
- **A mailed event can still freeze the Calendar page of who gets it** (M, a design and a limit to pick): The server now answers a huge event once, but the page works per date. A title or location of 900 KB is drawn on every date, so a week takes 15 s to open and **Delete event** crashes the tab, and 15,000 guests are searched for the viewer on every date (`getInviteStatus` in `packages/lib/src/core/calendar/calendar-utils.ts`), 4 s per refetch. A 405-byte mail for an event that lasts five years and starts 24 times a day puts 10,000 dates in every read: five of them take the month view 27 s (`allocateLanes`), and each costs the server 0.1 to 0.2 s per read, nearly all of it time zone conversion (`expandWallClock` in `apps/api/src/lib/ical/wall-clock.ts`). Reproduced. Draw only the start of a text, find the viewer once per event, convert a date's zone more cheaply, and cap how many dates of one event a read gives.
- **Mail that lives at an existing provider** ([proposal](proposals/PROPOSAL_EXTERNAL_MAIL_PROVIDER.md), [#32](https://github.com/eigen-is/eigen/issues/32)) (L): Eigen's Mail reads a mailbox at another provider over IMAP and sends through it, so trying Eigen doesn't mean moving your MX. The owner wants it before 1.0, and Microsoft and Google sign-in ([SSO.md](SSO.md#what-we-could-add-next)) comes first. Open: providers that only take a password, such as a mail server of one's own, which [#81](https://github.com/eigen-is/eigen/issues/81) asks for. They need a safe place for each person's mail password.
- **A view-and-comment role** (M, stored sharing format): Commenting needs write access, so nobody can comment without being able to edit. A Commenter level between Viewer and Editor, as Google has, after a short design of what a folder passes down.
- **CSV import and export in Sheets** (S–M): A `.csv` only previews as text. Import into a new sheet or the current tab, and export the current tab.
- **File-descriptor budget** ([proposal](proposals/PROPOSAL_FD_BUDGET.md)) (S): With too few file handles the server crashes, or a mailbox silently stops following IMAP changes (`watchMailbox` in `apps/api/src/lib/mail/maildir-store.ts` hides the error). Phase 1 logs that failure, documents the limit and warns at startup.
- **Save to Drive beside every export** (S): Every export downloads to the computer only. Offer Save to Drive beside it, through the file actions previews already use.
- **Replace an open document without losing a peer's edits** ([DOCUMENT-CONTENT-LAYER.md](DOCUMENT-CONTENT-LAYER.md#a-replace-doesnt-merge-an-insert-arrives-as-a-peers-edit)) (M): An import that replaces a document drops what a peer is typing in it. Merge it as an edit, or warn while someone has the document open.
- **Docs: an open story's forward reverts a peer's edit that came with a move** ([DOCS.md](DOCS.md#an-open-story-forwards-its-edits-by-diff-found-by-its-yjs-element-or-its-id)) (M): While a footnote or text box is open in one tab and a peer moves it and edits its text, the peer's edit is lost (`pullStory` in `use-open-story.ts`). Forward only this tab's own keystrokes.
- **Docs: a peer's edit inside a footnote, text box or chart is lost when another tab splits its paragraph** (M): y-tiptap rebuilds the paragraph and everything in it, in almost every case on 3.0.9 and in every case on later versions. A fix for tiptap is drafted, not sent. Don't move y-tiptap past 3.0.9 without it.
- **A copy of a document may let a reader read its whispers over WebDAV** (suspected) (S–M): A copy keeps each comment thread's database whole, and WebDAV hands that file out without hiding whispers. The owner accepted it for now; reproduce it first, then drop the whispers from a copy to another owner or refuse that download.
- **A CalDAV edit the server rewrites is lost in vdirsyncer** (S–M): When the server stores other bytes than it was sent, it returns no ETag (`davPutResponse`), and vdirsyncer then drops the local edit. Store the client's bytes as sent where nothing needs rewriting.
- **The organizer is not told when an invitation can't be mailed** (S–M): Without a working relay every invitation, update and cancellation to a mailbox is lost, and the event looks sent (`sendMail` in `apps/api/src/lib/mailer/mailer.ts` returns false, and `invite-propagation.ts` ignores it). The owner chooses who hears it: the organizer, an admin, or both.

## Packs from the Follow the Money checklist

[FTM-CHECKLIST.md](FTM-CHECKLIST.md) scores Eigen against the 228 requirements Follow the Money set for leaving Google Workspace, and names the row for each gap. The four packs bundle what an organisation of 50 to 100 people meets first (owner, 15 November 2026), in build order. A row that didn't come from the checklist says where it did come from.

### Security pack

An admin can see and enforce how people sign in. The rows are in build order.

- **Require 2FA for everyone** (S–M): No setting makes 2FA mandatory. It is one switch for everyone, with no choice per team or for admins only (owner). With it on, a user without 2FA sees only its setup after sign-in. SSO accounts are exempt.
- **A password-length setting and a forced change at next sign-in** (S–M, migration): Today the only rule is a fixed minimum length. Regular password expiry stays out on purpose, since people then choose weaker passwords.
- **Passkeys and hardware security keys** (M, package, migration): First a key as a second factor, then a setting that requires one for chosen users, through better-auth's passkey plugin.
- **A recovery address, and forgot password through it** ([proposal](proposals/PROPOSAL_RECOVERY_ADDRESS.md)) (M, migration, routes): Today only an admin or `./eigen reset-password` can help someone who forgot their password. Forgot password mails a link to an outside address the person confirmed before.
- **Scan mail and uploads for malware** (M, container): ClamAV beside Postfix, and a scan when an upload lands. First question: what happens to a file while the scanner is down.

### Mail pack

The mail basics people expect on day one.

- **Mail's To field suggests a team by name** (S, not the checklist): Typing "Sales" suggests its members, never `sales@`. `GET /home/:ownerId/my-teams` gives only a team mailbox's address, so it also needs the address of a team whose mail is copied, and the picker must not offer a team as a calendar guest.
- **Recent recipients in the address fields** (S–M, route, from the feedback board, not the checklist): An outside address you mailed last week must be typed again. Read recents from the Sent index; no contact is made automatically (owner).
- **Answer an invitation and save a sender from the mail** (S): An invitation in Mail only links to Calendar. Add its answer buttons, and Add to contacts on a sender.
- **Forwarding** (M, [#76](https://github.com/eigen-is/eigen/issues/76)): A check in the API's delivery, as the away reply runs, with no Sieve. What is still open is in the issue.
- **Filters** ([proposal](proposals/PROPOSAL_MAIL_FILTERS.md), [#77](https://github.com/eigen-is/eigen/issues/77)) (L): A filter made from a message moves mail like it to a folder at delivery, with no Sieve. Filters by mailing list come after that and need a route.
- **Conversation view** (M, migration): Group the list by thread and read the whole thread in the reader.
- **Aliases for a person** ([proposal](proposals/PROPOSAL_MAIL_ALIASES.md), [#35](https://github.com/eigen-is/eigen/issues/35)) (M, route): A team's aliases are built, and a team mailbox writes from them. Next an admin gives a person aliases too, which needs a route and an invitation to an alias reaching that person's calendar.
- **Autoconfig on the mail domain, and Autodiscover for Outlook** (S–M): The `autoconfig.` record that setup suggests reaches no site when mail has a domain of its own, and Outlook finds nothing. Serve both, or drop the record from setup and its article.

### Admin pack

An admin runs an organisation without the command line, people who leave included.

- **Add users in bulk from a CSV** (S–M, route): Name, address and teams per row, each through the same create path and welcome mail.
- **A storage quota per user** (S–M): The same shape as the team override ([QUOTA.md](QUOTA.md)).
- **Hand a leaver's files and mail to someone else** (L): Deleting a user deletes everything they had, and nobody can transfer ownership. Needs a proposal first: moving items to another owner with their sharing and history, and a step for people who leave.

### Calendar pack

Calendar does what people do in Google Calendar every day.

- **Guests of an event made on a phone get no invitation** (M): A CalDAV PUT mails nobody ([CALDAV.md](CALDAV.md)), so guests of a meeting made in Apple Calendar or Thunderbird first hear of it when someone edits it on the web. Needs `calendar-auto-schedule` (RFC 6638), with one place that strips Eigen's own properties.
- **Reminders in the event form** (S): The form has no reminder field, though the API and CalDAV keep reminders. Fix with it that an email reminder goes to the organizer, not to the calendar's owner (`alarmComponent` in `apps/api/src/lib/ical/ical-component.ts`).
- **A peek for events beside the block, and quick create** (M): The owner likes Google's small card, and rules on both after seeing previews, since no other Eigen app opens an item beside it. A phone keeps the column.
- **More drags in the calendar views** (S–M): Drag between the all-day lane and the hours, and over days in the month to create an event.
- **Drag events on a touch screen** (S–M): A long press starts the drag; today a finger only scrolls and taps.
- **A video meeting link on an event** ([proposal](proposals/PROPOSAL_VIDEO_CALLS.md#meetings-in-the-calendar)) (S–M): Invitations from Google and Outlook get a Join button, and an admin can set a Jitsi or BigBlueButton address for new ones.
- **Private and free events** (M): Private hides the details from readers, and Free keeps the time open. CalDAV clients already write both.
- **See colleagues' free time when planning** (M, route): Show it in the guest picker. First question: does everyone see everyone's, as with Google, or only what is shared?
- **Working hours and a week-start setting** (S–M): Weeks always start on Monday, and nothing warns about an invitation at night.
- **Calendar subscriptions** ([proposal](proposals/PROPOSAL_CALENDAR_IMPORT.md)) (M, migration): Follow an outside calendar by its link, read-only, refreshed when you look. A refresh must never mail anyone.
- **A read-only feed of one calendar** (M, route, migration): A secret link so Google, Proton or Nextcloud can follow an Eigen calendar, with Copy link and Revoke in the share dialog.
- **Apply an answer the server couldn't verify** (S–M, route): The check on senders stays strict (owner), so an Outlook answer from a domain without its own DKIM key stays a mail. A button on the mail's calendar card applies it after the user looked.
- **Search: calendar events** ([SEARCH.md](SEARCH.md#each-index-lives-in-the-database-it-indexes)) (S, migration): `calendar.db` gets the kind of index `mail.db` has.
- **Contacts' birthdays in Calendar** (S–M): A read-only calendar made from your contacts when it is read, with nothing stored.

## P2: Finish what's already started

### Documents and Drive

- **A chart in Docs, Slides and Vector keeps its numbers in a sheet of its own** ([proposal](proposals/PROPOSAL_CHART_SHEETS.md)) (L, stored version format): Formulas, undo and the full grid for a chart's numbers. A version of the document then holds that sheet too.
- **A block of cells keeps its formulas when pasted in another tab** ([proposal](proposals/PROPOSAL_COPY_PASTE.md#1-a-block-of-cells-travels-on-the-clipboard-before-10)) (L): Today only values and some styling arrive. Planned in [SHEETS-TODO.md](SHEETS-TODO.md#clipboard-put-sheets-on-the-shared-system), waiting for the owner's answers there.
- **OpenDocument import and export: .ods, .odt and .odp** ([#74](https://github.com/eigen-is/eigen/issues/74)) (XL): Eigen opens and saves only Microsoft's formats, while Germany wants OpenDocument as the standard for exchanging government documents by 2027. We write every reader and writer ourselves, with no package (owner). Research comes first: what all the importers and exporters can share, the docx, xlsx and pptx ones included, without over-engineering it.
- **Copy a chart or a drawing as a picture** ([CLIPBOARD.md](CLIPBOARD.md)) (S–M): A copied chart pastes nothing into Mail, Slack or another office suite. A Copy as image row beside Download image writes a PNG.
- **Print in Sheets, Slides, Vector and Stickies** (M): Only Docs prints its own layout; the others print the whole page, toolbar included.
- **A Help menu with keyboard shortcuts in every editor** (M): One shared menu, last on every bar, whose ⌘/ dialog lists the shortcuts each app really uses.
- **One link card for Docs and Sheets** (M): Docs and Sheets each have their own. One card in `packages/ui`, on its own branch (owner).
- **File History: email digests, and one history panel** ([FILE-HISTORY.md](FILE-HISTORY.md)) (M, migration): Mail about watched files at a pace you choose, and Activity inside Version History.
- **Search: items shared into the home** ([SEARCH.md](SEARCH.md)) (M): A path another user shared with you is never searched.
- **See who is in a document, and follow someone** ([proposal](proposals/PROPOSAL_FOLLOW.md)) (M): A row of pictures in every editor's toolbar shows who has the document open. A click makes your view go where theirs goes, scrolling included.
- **Repair a drive from the admin pane** (S–M, route): A drive with damaged rows warns at every backup until someone fixes its database by hand ([BACKUP.md](BACKUP.md#an-unreadable-mount-fails-the-backup-a-lost-file-or-a-stray-row-is-a-warning)). A dry run, a copy of the database, then the backup's own rules.

### Comments and chat

- **All open comments assigned to me, and where I am mentioned** ([proposal](proposals/PROPOSAL_ASSIGNED_COMMENTS.md)) (M, migration, route): One list across documents. Today only an open document counts its own.
- **Comment threads: per-user unread state** (S–M, migration): The badge counts open threads assigned to you, but can't say which are unread. Don't derive it from notifications, which are purged.
- **Comments: a mention sends no mail** (S): Someone without an account, or a guest who isn't signed in, hears nothing. The mail needs a rate limit of its own.
- **Mention someone in a card's description** (S–M, stored format): Only messages can mention today. The message box's mention pill can be reused in the description field.
- **A card shows its column, author and time** (S): An opened sticky doesn't say which column it is in, and a comment card shows its author and time only once opened (owner: that part probably later).
- **A visitor on a public link receives a guest's address** (S–M): A card names a guest by address, and the visitor's browser gets the whole document. The server hides the address from a visitor. Members are named by id, so theirs never shows.
- **Images in chat show as pictures** ([CHAT.md](CHAT.md)) (S–M): A picture is a small chip now. Show it inline; a view of all media in a room comes later.
- **Search: full chat history** ([SEARCH.md](SEARCH.md)) (M, migration): Only about the newest 100 KB of a room is searchable.

### People and teams

- **Show a colleague's name and photo only on mail the server verified** ([IDENTITY.md](IDENTITY.md#what-we-could-add-next)) (S–M): A forged From on our own domain still shows the colleague.
- **See which teams you are in, and hear when you join one** (S): A Teams section in Space, and a notification when someone adds you.
- **Forget a former member** (M, route): One action removes a deleted person's name everywhere it was written. After it every lookup answers "Deleted account".
- **The owner adds a member domain by hand** ([IDENTITY.md](IDENTITY.md#members-and-guests-never-share-a-domain)) (S–M, route): Such as acme.nl beside acme.com. Guests already on that domain need what an SSO domain's check does to them.

### Every app

- **A Customize page in Admin: the name, the logo and the look** ([#81](https://github.com/eigen-is/eigen/issues/81)) (M, route): The owner changes the name eigen in the top bar (`app-logo.tsx`), uploads a logo, and overrides a fixed set of the CSS variables and classes in `packages/ui/src/styles/`, so a skin survives an update. Those names then become a contract. Open: which ones, where the logo and the CSS are stored, whether the mails follow, and how a skin that breaks Admin is undone.
- **Move the editor stack and the TanStack router to their current versions** (M, in units): Three units: the router with the website's prerender, which 1.171 breaks; the editor stack, on which 24 Docs tests fail; and y-tiptap alone, with collaboration tests, only once the split fix in P1 is in.
- **Mobile: next round** ([MOBILE.md](MOBILE.md)) (S–M): The sheet tab strip is hidden on a phone, Drive has no Select mode, and a chart in Docs can't be edited there. Then a pass over small tap targets, and a round on a real iPhone and Android.
- **Big forms open full screen on a phone** ([FORMS.md](FORMS.md#on-a-phone-a-form-keeps-its-desktop-shell)) (M): New event is a small box over the page now. A long page's Save stays in view.
- **Dialog cleanup rounds 3 and 4** ([LAYOUT.md](LAYOUT.md#a-dialog-is-wide-unless-it-is-small-and-has-nothing-to-type-in)) (M): One pattern each for confirm texts, pickers, people lists and popovers. Each item needs the owner's go, with screenshots.
- **Command palette v2** ([proposal](proposals/PROPOSAL_COMMAND_PALETTE.md)) (M): Actions on a result, scopes for events and chats, and paste or drop into the palette.
- **The owner's text for the About pages** ([HELP-CENTER.md](HELP-CENTER.md#the-about-pages)) (M): The twelve pages are first drafts. The Sheets page's engine section comes back once the formula engine's step 1b ships, by reverting `docs(index): Sheets speed section waits for the engine`.
