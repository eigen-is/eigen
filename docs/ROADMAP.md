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
- **A reloaded compose window shows an empty body** (S): After a reload, a window on a saved draft opens empty though the server has the text, so a save from it may lose what was typed. Likely cause, not run yet: `EmailDraft` mounts with `email={null}` while `useEmail` still loads, and `useDraft` reads the mail only once, at its mount. Reproduce it in a browser first.
- **E2E multi-user collab test suite** ([proposal](proposals/PROPOSAL_E2E_COLLAB_TESTING.md)) (M): Playwright with several clients at once, in CI. Phase 1 is four Docs tests.

### Polish for the first visitors

The help-center row goes last, so its articles cover what the rows before it built.

- **Download a document and upload it again** ([proposal](proposals/PROPOSAL_PORTABLE_DOCUMENTS.md)) (M, freezes each type's stored shape): One zip per document with its content, media and comments. It needs the streaming zip writer of the folder download first.
- **Mail: export a whole mailbox** (S, route): One message downloads as an `.eml`, but nothing exports a mailbox, as `.vcf` and `.ics` do for contacts and calendars.
- **Download a folder or a selection as one zip** (M, route): Drive downloads one file at a time. `writeZip` (`apps/api/src/lib/ooxml/zip.ts`) becomes one streaming writer for folders, portable documents and Office exports.
- **Help center: article gaps** ([HELP-CENTER.md](HELP-CENTER.md)) (S): Missing are the shortcuts of Docs, Sheets and Drive, Docs' import from another doc, a guide to working together, and links from the apps to the right article.

## P0: Data-trust foundation for 1.0

- **Data integrity + verified backups** ([proposal](proposals/PROPOSAL_DATA_INTEGRITY.md)) (M, migration): Backups verify what they pack, but nothing checks the live data. Left: a check wherever new bytes replace good ones, a scheduled sweep that also finds orphaned containers, bucket objects no row names and, on `local` mounts, files and rows that lost each other, an alert, and moving a drive between local and S3.

## P1: High value-per-effort, start next

Includes the bugs that lose data, leak access or can take the server down.

- **Mail that lives at an existing provider** ([proposal](proposals/PROPOSAL_EXTERNAL_MAIL_PROVIDER.md), [#32](https://github.com/eigen-is/eigen/issues/32)) (L): Eigen's Mail reads a mailbox at another provider over IMAP and sends through it, so trying Eigen doesn't mean moving your MX. The owner wants it before 1.0, and Microsoft and Google sign-in ([SSO.md](SSO.md#what-we-could-add-next)) comes first. Open: providers that only take a password.
- **A huge mail can use up the server's memory** (S–M): The reader cleans an HTML body with no size limit, and a 12 MiB body peaked at 4.4 GB, so anyone who can mail a user can hurt the server. Cap it as the `.eml` quick look does (`EML_PREVIEW_MAX_HTML_BYTES`), and move `parseEml` (`apps/api/src/lib/mail/mail-parse.ts`) into a worker, which also takes a first index of a large mailbox off the event loop.
- **One large request can block the server** (S): An ordinary route takes a JSON body of up to 1 GiB (`MAX_REQUEST_BODY_BYTES`) and reads it whole before it checks the login; in a small copy of our setup, 200 MB blocked everything for 1.25 s and took 1.5 GB of memory. Refuse a JSON body above a cap, such as 32 MiB, before it is parsed, while uploads, imports and DAV keep their own limits. Open: a chunked body, which names no length, and a run against a real server first.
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

[FTM-CHECKLIST.md](FTM-CHECKLIST.md) scores Eigen against the 228 requirements Follow the Money set for leaving Google Workspace, and names the row for each gap. The four packs bundle what an organisation of 50 to 100 people meets first (owner, 15 November 2026), in build order, except the team mailbox, which goes first.

### Security pack

An admin can see and enforce how people sign in. The rows are in build order.

- **Require 2FA for everyone or for a team** (S–M): No setting makes 2FA mandatory. With it on, a user without 2FA sees only its setup after sign-in, which also says they need app passwords for mail and calendar apps. Requiring it for the owner and admins only is one more choice of the setting, and SSO accounts are exempt.
- **A password-length setting and a forced change at next sign-in** (S–M, migration): Today the only rule is a fixed minimum length. Regular password expiry stays out on purpose, since people then choose weaker passwords.
- **Passkeys and hardware security keys** (M, package, migration): First a key as a second factor, then a setting that requires one for chosen users, through better-auth's passkey plugin.
- **A recovery address, and forgot password through it** ([proposal](proposals/PROPOSAL_RECOVERY_ADDRESS.md)) (M, migration, routes): Today only an admin or `./eigen reset-password` can help someone who forgot their password. Forgot password mails a link to an outside address the person confirmed before.
- **Scan mail and uploads for malware** (M, container): ClamAV beside Postfix, and a scan when an upload lands. First question: what happens to a file while the scanner is down.

### Mail pack

The mail basics people expect on day one. The team mailbox goes first: the owner starts it on 14 December 2026.

- **A team mailbox the members work from together** ([proposal](proposals/PROPOSAL_TEAM_MAILBOX.md)) (M–L, migration): An admin picks off, a copy to every member, or a mailbox of the team's own that members open in Mail and answer from as the team.
- **A team organizes its events once it has a mailbox** ([proposal](proposals/PROPOSAL_TEAM_MAILBOX.md), [#35](https://github.com/eigen-is/eigen/issues/35)) (M): An outside guest's answer to a team event is lost today, since it goes to the member who added the guests. [#52](https://github.com/eigen-is/eigen/pull/52) holds the calendar side and comes back on top of the mailbox. A team whose address copies to its members keeps organizing through a member.
- **Turn a shared account into a team address** (not estimated): An org that runs `sales@` as an account can't give that address to a team without moving its mail out by hand first ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#a-teams-mail-address-is-a-row-in-users3db)).
- **Mail's To field suggests a team's address** (S): Suggest a team by name, where it has an address.
- **Recent recipients in the address fields** (S–M, route): An outside address you mailed last week must be typed again. Read recents from the Sent index; no contact is made automatically (owner).
- **Search mail by date and attachment** (S): `after:`, `before:` and `has:attachment`, as `from:` and `to:` work today. The index already holds both.
- **Answer an invitation and save a sender from the mail** (S): An invitation in Mail only links to Calendar. Add its answer buttons, and Add to contacts on a sender.
- **Make, rename and delete mail folders in the web app** (S–M, route): Today only an IMAP client can.
- **Forwarding, an away reply and filter rules** (M–L, package): Space writes one Sieve script per user from three simple forms. Forwarding outside the server also needs SRS, or the receiver refuses it.
- **Conversation view** (M, migration): Group the list by thread and read the whole thread in the reader.
- **Personal aliases** ([proposal](proposals/PROPOSAL_TEAM_ADDRESSES.md#personal-aliases-join-the-same-table)) (M, migration): An admin gives a user more addresses, which deliver to them and which they can send as. Sending needs its own sender check and From choice, since the team addresses won't bring them.
- **Autoconfig on the mail domain, and Autodiscover for Outlook** (S–M): The `autoconfig.` record that setup suggests reaches no site when mail has a domain of its own, and Outlook finds nothing. Serve both, or drop the record from setup and its article.
- **rspamd rejects the worst spam at the door** ([#18](https://github.com/eigen-is/eigen/issues/18)) (not estimated): Spam only goes to Junk today. Set the score, and decide greylisting, once real servers have measured theirs, because a rejected good mail is lost for good.
- **A move to or from Junk in a mail client teaches rspamd** (not estimated, package): Only the web app's Report spam teaches the filter ([MAIL.md](MAIL.md#a-move-across-the-junk-boundary-teaches-rspamd)). A Dovecot hook applies the same rule to moves over IMAP.
- **rspamd signs outbound DKIM and ARC** (not estimated): One program fewer in the Postfix container and automatic key rotation, for a DNS change on every server. It may add no `Authentication-Results` above the one invitations rely on ([CALENDAR.md](CALENDAR.md#inbound-imip-acts-only-on-a-sender-our-own-mta-verified)).
- **rspamd on a network of its own** ([#23](https://github.com/eigen-is/eigen/pull/23)) (S–M): It reads every message other servers send, inside the subnet Postfix and the API trust, so a bug in its parsers would reach both.

### Admin pack

An admin runs an organisation without the command line, people who leave included.

- **Bounce mail to a deactivated address** ([#38](https://github.com/eigen-is/eigen/issues/38)) (S): Mail to a deactivated person is still delivered, so a sender never learns they left. Postfix could refuse it, or answer with whom to write instead.
- **Add users in bulk from a CSV** (S–M, route): Name, address and teams per row, each through the same create path and welcome mail.
- **A storage quota per user** (S–M): The same shape as the team override ([QUOTA.md](QUOTA.md)).
- **Hand a leaver's files and mail to someone else** (L): Deleting a user deletes everything they had, and nobody can transfer ownership. Needs a proposal first: moving items to another owner with their sharing and history, and a step for people who leave.

### Calendar pack

Calendar does what people do in Google Calendar every day.

- **Guests of an event made on a phone get no invitation** (M): A CalDAV PUT mails nobody ([CALDAV.md](CALDAV.md)), so guests of a meeting made in Apple Calendar or Thunderbird first hear of it when someone edits it on the web. Needs `calendar-auto-schedule` (RFC 6638), with one place that strips Eigen's own properties.
- **Every other week, and reminders in the event form** (S): The Repeat picker has no interval and the form no reminder, though the API and CalDAV keep both. Fix with it that an email reminder goes to the organizer, not to the calendar's owner (`alarmComponent` in `apps/api/src/lib/ical/ical-component.ts`).
- **A peek for events beside the block, and quick create** (M): The owner likes Google's small card, and rules on both after seeing previews, since no other Eigen app opens an item beside it. A phone keeps the column.
- **More drags in the calendar views** (S–M): Drag between the all-day lane and the hours, and over days in the month to create an event.
- **Drag events on a touch screen** (S–M): A long press starts the drag; today a finger only scrolls and taps.
- **A video meeting link on an event** ([proposal](proposals/PROPOSAL_VIDEO_CALLS.md#meetings-in-the-calendar)) (S–M): Links in an event become links, invitations from Google and Outlook get a Join button, and an admin can set a Jitsi or BigBlueButton address for new ones.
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
- **Copy a chart or a drawing as a picture** ([CLIPBOARD.md](CLIPBOARD.md)) (S–M): A copied chart pastes nothing into Mail, Slack or another office suite. A Copy as image row beside Download image writes a PNG.
- **Print in Sheets, Slides, Vector and Stickies** (M): Only Docs prints its own layout; the others print the whole page, toolbar included.
- **A Help menu with keyboard shortcuts in every editor** (M): One shared menu, last on every bar, whose ⌘/ dialog lists the shortcuts each app really uses.
- **One link card for Docs, Sheets and the markdown editor** (M): Docs and Sheets each have their own, and the markdown toolbar still asks in a browser prompt. One card in `packages/ui`, on its own branch (owner).
- **File History: email digests, and one history panel** ([FILE-HISTORY.md](FILE-HISTORY.md)) (M, migration): Mail about watched files at a pace you choose, and Activity inside Version History.
- **Search: items shared into the home** ([SEARCH.md](SEARCH.md)) (M): A path another user shared with you is never searched.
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

- **Move the editor stack and the TanStack router to their current versions** (M, in units): Three units: the router with the website's prerender, which 1.171 breaks; the editor stack, on which 24 Docs tests fail; and y-tiptap alone, with collaboration tests, only once the split fix in P1 is in.
- **Mobile: next round** ([MOBILE.md](MOBILE.md)) (S–M): The sheet tab strip is hidden on a phone, Drive has no Select mode, and a chart in Docs can't be edited there. Then a pass over small tap targets, and a round on a real iPhone and Android.
- **Big forms open full screen on a phone** ([FORMS.md](FORMS.md#on-a-phone-a-form-keeps-its-desktop-shell)) (M): New event is a small box over the page now. A long page's Save stays in view.
- **Dialog cleanup rounds 3 and 4** ([LAYOUT.md](LAYOUT.md#a-dialog-is-wide-unless-it-is-small-and-has-nothing-to-type-in)) (M): One pattern each for confirm texts, pickers, people lists and popovers. Each item needs the owner's go, with screenshots.
- **Command palette v2** ([proposal](proposals/PROPOSAL_COMMAND_PALETTE.md)) (M): Actions on a result, scopes for events and chats, and paste or drop into the palette.
- **The owner's text for the About pages** ([HELP-CENTER.md](HELP-CENTER.md#the-about-pages)) (M): The twelve pages are first drafts. The Sheets page's engine section comes back once the formula engine's step 1b ships, by reverting `docs(index): Sheets speed section waits for the engine`.
