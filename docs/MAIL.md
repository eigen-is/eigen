# Mail

> **TLDR:** Mail is email for each person and for each team with a mailbox of its own: a web app (`apps/mail/`) and a server half (`apps/api/src/lib/mail/`) over a Maildir, a folder with one file per message. Mail clients such as Apple Mail read the same files over IMAP through Dovecot, and Postfix carries mail in and out. The files are the truth, and `mail.db` is an index rebuilt from them.

Every person whose address is on the server's mail domain has one mailbox, and a guest has none. An admin chooses what a team has: no address, an address whose mail reaches each member as a copy ([§ Copy to every member is a rewrite in Postfix's lookup](#copy-to-every-member-is-a-rewrite-in-postfixs-lookup)), or a team mailbox that its members read and answer from together ([§ A team mailbox is one mailbox its members share](#a-team-mailbox-is-one-mailbox-its-members-share)). Mail exists only on a server that hosts its own mail ([SERVER-SETTINGS.md § What a server without hosted mail leaves out](SERVER-SETTINGS.md#what-a-server-without-hosted-mail-leaves-out)), and on a demo box, which seeds mailboxes without a mail server. Everywhere else every `/mail/` route answers 403 (`isMailAppEnabled`).

A message gets in and out in four ways. The web app calls the REST routes in `apps/api/src/routes/mail.ts`. A mail client reads the same mailbox over IMAP, which Dovecot serves straight from the files. Postfix, the mail server beside the API, asks the API who is behind each address on the mail domain, hands every arriving message to the API and carries every send out. And a person can import an `.eml` file from the computer or from Drive.

The Maildir lives at `eigen.mail/Maildir/` in the folder of the person or the team, with `mail.db` beside it ([STORAGE.md](STORAGE.md#every-owners-data-lives-under-one-folder)). Dovecot moves and renames those files behind the API's back, so the files are the truth and the index follows them. How the index keeps up, and how each write survives a crash, is in [IMAP.md](IMAP.md#the-files-are-the-truth-because-dovecot-writes-them-too).

Mail touches the rest of Eigen in a few places. A draft can link Drive documents, and the send can share them with its recipients ([ACL.md](ACL.md), [GUEST-ACCESS.md](GUEST-ACCESS.md)). An invitation in arriving mail updates the calendar ([CALENDAR.md](CALENDAR.md)). Mail counts toward the storage budget of the person or team that holds it ([QUOTA.md](QUOTA.md)), so the sidebar's warning that this budget is nearly full, which is about the person's own, shows only with their own mailbox on screen. And every change reaches the open app as a live event ([SSE.md](SSE.md)).

A few things surprise people. A team mailbox is shared all the way, read state and drafts included. A draft is rewritten whole on every save ([§ A draft's `.eml` is its only copy](#a-drafts-eml-is-its-only-copy)). The list sorts by when mail arrived, not by its `Date:` ([§ The list sorts by when a message arrived](#the-list-sorts-by-when-a-message-arrived-not-by-its-date-header)). A spam filter, rspamd, files spam in Junk and learns from the user's moves into and out of it ([§ rspamd scores only what other servers send on port 25](#rspamd-scores-only-what-other-servers-send-on-port-25)). And Postfix decides at RCPT, the step where the sending server names a recipient, so mail for a name nobody holds is refused at once and every new message waits while the API is down ([§ While the API is down, new mail waits at RCPT](#while-the-api-is-down-new-mail-waits-at-rcpt)).

## A mailbox opens for its owner and for its team's members

A Home holds one person's or one team's data ([STORAGE.md](STORAGE.md#a-home-is-loaded-on-demand-and-dropped-when-idle)), and its mail is one `Mail` (`mail-domain.ts`). Every mail route names the Home in its URL, and `resolveMail` (`lib/mail/get-mail.ts`) opens it for its owner or, for a team, for whoever is a member at that moment, so someone who leaves the team loses its mailbox on their next click. An org admin outside the team gets a 403 like everyone else: an admin who needs to read `support@` joins the team, where the members can see it. A Home without a mailbox here answers 403 too, and a guest always does.

The Mail app calls the mail of one Home an account. Its URL names the account (`/$ownerId/$mailbox`), so a link opens the mailbox it was copied from, and `useMailAccount` reads the address there for the composer's From line and for who a reply to all leaves out. You write from the account on screen, so From offers only that account's addresses: a list when it has aliases, as a team can, and one fixed address otherwise. `useMailAccounts` lists your accounts for the switcher: your own, then each team with a mailbox. What works outside the Mail app stays personal: a new-mail notification, the command palette in another app, and mailing a file or a contact all use your own mailbox, and an old `/box/…` link opens it. In the Mail app the palette uses the account on screen ([COMMAND-PALETTE.md](COMMAND-PALETTE.md#in-the-mail-app-the-palette-uses-the-mailbox-on-screen)).

Accepted: someone whose only mailbox is a team's is offered no "Import to mail", no mail to a contact and, outside the Mail app, no mail in the palette, and an old `/box/…` link shows them "This page could not be found." Reopen if servers have many such people.

## Only the store knows a message's file name

`Mail` calls `MaildirStore` for every read and write. No file name gets past the store, so a second backend, such as JMAP or [the user's own provider over IMAP](proposals/PROPOSAL_EXTERNAL_MAIL_PROVIDER.md), can take its interface from that class.

The row the list, the search and the live events return (`EmailSummary`) leaves the file name out. The name changes with every flag, so a row that carried it would never equal the tab's own patched copy, and every echo of a "mark all read" would draw the list again.

## Only the reader's parse sanitizes

`parseMail` (`mail-parser/`) is our own parser. Its contract is the golden corpus in `apps/api/src/test/fixtures/mail-corpus/`. `UPDATE_GOLDEN=1` rewrites every golden at once, so revert the ones your change did not mean to move.

The parse runs on the API's one thread at every delivery, so what costs many times more than the rest reads at most `CONVERTED_MAX_LENGTH` (2 MiB) of a message, which its parts share: each conversion between text and HTML, and the unwrapping of format=flowed and UTF-7 together, where a part counts once. Accepted: a longer flowed text keeps its wrapped lines, and a longer UTF-7 text shows its codes.

The headers of a message and all its parts may take 1 MiB together (`MAX_HEAD_SIZE`, `mail-parser/split.ts`), where ordinary mail has a few KB. Delivery answers a longer one with a 413, so Postfix tells the sender, as Gmail and Exchange do above 500 KB and 256 KB. An import refuses it too. Accepted: a message that shows a hundred or more forwarded messages inline can pass the limit. One a mail app files over IMAP stays in its folder but doesn't show in Eigen, and one stored before the parts shared the limit stays in the list but doesn't open; its download still works.

Sanitizing the HTML costs more than parsing, and almost nothing that parses a message wants its body. So `parseEml`, used by the index, the sync and attachment reads, returns `html: null` by type. Only `parseEmlForReader` hands out a body, and only `MaildirStore.getMessage` calls it; the `.eml` preview sanitizes on its own ([PREVIEWS.md](PREVIEWS.md#the-eml-payload-is-where-a-message-is-made-safe)). A caller that never asked for a body can't get an unsanitized one.

The sanitizing itself runs in a child process, with a deadline and a memory limit, because a crafted message can make it slow and huge ([DOCUMENT-TRANSFORMS.md § Mail has a runner of its own](DOCUMENT-TRANSFORMS.md#mail-has-a-runner-of-its-own)). The store has read the file and holds no lock while it waits. HTML over `MAIL_HTML_MAX_BYTES`, its inlined images aside, never goes to the child. When there is no HTML to show, for that reason or because the cleaning failed, `html` is null, `htmlOmitted` is true and the reader shows the message's text. A line above it then says "This message is shown without its formatting." beside Download original, since nobody could tell it from a real plain-text mail, and the text of an HTML-only mail has lost its links. A child that ended before it took the message is a 503 instead, for a draft too, since another try can work.

**A draft is refused instead, with a 422.** The composer takes the text when there is no HTML, and its next save writes the whole draft ([§ A draft's `.eml` is its only copy](#a-drafts-eml-is-its-only-copy)), so the draft would lose its formatting for good. For the same reason the app never turns a message it has open into a draft from a live event: it asks the server for it again. A reply or a forward quotes the text, since it writes a message of its own.

The app shows the server's reason when a message doesn't open, with a Try again unless another try can't help. It retries a busy server once by itself, and a reader who leaves cancels the request.

The parser leaves a body's `cid:` references as written, and only those two put the images in (`inlineCidImages`). The reader does so after the sanitizing, so an image's bytes never cross to the child. Every reference is a full copy of its image, so a body may hold each image once plus `REPEATED_IMAGES_MAX_LENGTH` of repeats. The first copy of an image is always placed, and a repeat past the limit stays a `cid:`, which shows as a missing image.

The text of an HTML mail is its words in lines and paragraphs, with no `>`, bullets, list numbers or ruled lines. `htmlToText` makes it at every delivery, on the event loop, so it builds no tree: it is a few passes over the HTML on `stripTagsServer`, each in linear time. It reads at most `CONVERTED_MAX_LENGTH` of a message, all its HTML parts together, and `textToHtml` as much of its plain parts. They count apart, so a body with a large photo in it never takes the room of the plain footer below it. It feeds the list's snippet, the search, the `text` of an `.eml` preview (`EmlPreview`), the composer's plain text (`bodyText` in `initFields`, `use-draft.ts`) when a draft is HTML only, and the reader that has no HTML to show. A prefix on every line at every level would let nested quotes outgrow the mail many times over. The other way round, a plain part that sits beside an HTML one, such as the footer a mailing list adds, goes into the HTML body escaped, and the browser links only its web addresses ([PREVIEWS.md](PREVIEWS.md#a-message-body-is-never-rewritten-as-text)).

## The reader holds back what a message would fetch until Load images

A remote image tells its sender that the message was opened. The sanitize keeps remote references so that Load images can show them, so the browser strips them before it draws: `stripRemoteContent` (`packages/lib/src/core/mail/remote-content.ts`) removes everything that would fetch, except raster images the parser already inlined. An inlined SVG waits for the click too, since an SVG is a document of its own. A link keeps its `href`, because only a click follows it. The strip runs before the HTML reaches `ShadowContent`, because an `<img>` fetches as soon as its `src` is set.

When something was stripped, the reader says "Remote images are hidden" beside a Load images button. The choice holds for that one message and is not stored. The `.eml` preview applies the same rules on the server ([PREVIEWS.md](PREVIEWS.md#the-eml-payload-is-where-a-message-is-made-safe)).

## The inbox is INBOX, and only URLs lowercase it

`packages/lib/src/constants/mailboxes.ts` holds the six standard mailboxes, their flags and their labels, so nobody spells one by hand. Inside Eigen a mailbox has its IMAP name, so the inbox is `INBOX`, as Dovecot and every mail client call it. Only the URL and the frontend query keys use lowercase (`box/inbox`, `mailboxRouteSegment`), because that reads better.

`canonicalMailbox` turns any spelling into the real name wherever a request enters the domain. It case-folds the six standard names and turns `/` into `.`, since both name one directory: otherwise `Clients/Acme` would reach the index as a second name for `Clients.Acme`.

## A mailbox name is a folder name, not an id

The sidebar shows the six standard mailboxes, which every account has, then every other folder on disk whose name Eigen can address, so a folder a mail client made just shows up. A custom name is literal: `Projects` and `projects` are two folders. Dovecot writes non-ASCII names in modified UTF-7, which `mailboxDisplayName` decodes. Which names the store refuses: [IMAP.md](IMAP.md#a-mailbox-name-is-refused-only-for-what-breaks-a-path).

The sidebar's column stands from the start, so the list beside it never moves aside. It is empty until Mail knows whose mailbox it shows, and then has the standard mailboxes before the server has listed them. The column goes only when there is no mailbox to show.

## The web app makes, renames and deletes folders the way a mail app does

The Folders heading in the sidebar always shows, with a **+** that makes a folder. Each custom folder's row has a pencil that opens the same dialog (`FolderDialog` in `apps/mail/src/components/mail/`) to rename or delete it, and a standard folder has none. Move to folder ends with New folder, which makes the folder and moves the selection into it through the same move the menu's other rows call, so the open draft is saved first ([§ A draft's `.eml` is its only copy](#a-drafts-eml-is-its-only-copy)). The routes are `POST /mail/:ownerId/mailboxes`, `PUT /mail/:ownerId/mailbox/:mailboxPath` and `DELETE /mail/:ownerId/mailbox/:mailboxPath`, a folder named by its dot path. They go through `resolveMail`, so any member of a team does all of it in the team's mailbox, as they can from a mail app. Each change sends one `mail:account-changed`, which refetches every tab's folders, lists and open message.

The store does the work on the Maildir itself, under `storeLock`, and updates the index rows in place, so no message is parsed again. A folder Eigen makes, renames or deletes is also added to, renamed in or removed from Dovecot's `subscriptions`, so a mail app that lists only subscribed folders shows the same ones ([IMAP.md](IMAP.md#eigen-touches-dovecots-files-only-to-change-a-folder)).

Accepted: a failed write of `subscriptions` is only logged, and the folder change stands. The folder is still in every mail app's full list, and only a subscribed-only view such as Thunderbird's misses it. Reopen if people report a folder missing there.

## A folder's name is written as a mail app writes it

The dialog edits the folder's own name, its last segment, decoded. The server trims it, folds it to NFC, so `é` typed two ways is one folder, and writes it in modified UTF-7 (`encodeModifiedUtf7`, beside its decoder in `packages/lib/src/constants/mailboxes.ts`), so `Ärger` is `.&AMQ-rger` on disk and a mail app shows it as `Ärger`.

`mailboxNameProblem` (`packages/lib/src/validation/mailbox-name.ts`) refuses a name in the field and again on the server: an empty one, one with `.` or `/`, which would nest the folder, one with a control character or a leading `~`, which Dovecot refuses ([IMAP.md](IMAP.md#a-mailbox-name-is-refused-only-for-what-breaks-a-path)), and the name or the label of a standard folder in any case, since a folder named Spam would show beside `Junk`, which Mail shows as Spam too. Only the server sees the disk, so it alone refuses a name that exists, in any case, with a 409 the form shows under the field. It compares the decoded names, since the base64 in modified UTF-7 is case-sensitive: `©` is `&AKk-` and `橉` is `&akk-`, two folders on ext4. On APFS they are one directory, a case only a development Mac meets. On a case-insensitive disk such as APFS a new `projects` would land on `Projects`. A mail app can still make the two, and Eigen lists both ([§ A mailbox name is a folder name](#a-mailbox-name-is-a-folder-name-not-an-id)).

A name has at most `MAILBOX_NAME_MAX_LENGTH`, 66 characters, in the field and in the route's schema. A lone non-ASCII letter between ASCII ones encodes to five characters, so 66 stay within the 200 the store allows a segment. The exceptions are `&` between non-ASCII letters and letters NFC writes as two or three, such as `क़`, so `folderName` also checks the encoded length: a rename past the limit would hide the folder, since the listing skips such a name. A rename also checks that every directory name it writes fits the 255 bytes ext4 and APFS allow one entry, since a subfolder's whole `.parent.child` is one name.

## A rename keeps the parent and takes the subfolders along

Renaming `testmap.child` to `notes` gives `testmap.notes`, and `testmap.child.x` goes along as `testmap.notes.x`. A case-only rename, `projects` to `Projects`, is a rename, and the same name answers the folder unchanged. The dialog closes on an unchanged name without a request, so Save also works on a folder a mail app gave a name Eigen refuses. The store checks every target before the first rename, since Maildir++ allows a subfolder without its parent and a rename would silently replace an empty directory. It then renames one directory per folder and rewrites their rows by exact name (`MailDB.renameMailboxRows`) in a `finally`, so the rows follow every directory that moved, however far it got.

Accepted: a crash halfway through a rename of a folder with subfolders leaves some of them under the old name. Each is still a valid folder and can be renamed again. Reopen if it happens.

Accepted: a rename that fails halfway, such as on a disk error, leaves `subscriptions` naming the folders it moved by their old names, so a subscribed-only view misses them until a mail app subscribes them again. Reopen if it happens.

Accepted: a rename rewrites the rows of the folder and its subfolders in one transaction, which holds the event loop for a very large folder: about 270 ms per 5,200 rows at 100k messages ([IMAP.md](IMAP.md#the-files-are-the-truth-because-dovecot-writes-them-too)). Reopen if renames of large folders stall other requests.

Accepted: a mail app that has the folder open while it is renamed or deleted sees the change on its next refresh. Probe 54 checks new connections alone; on the connection it held open, Dovecot listed the change after the next `NOOP`, which the probe prints but never fails on. Reopen if a mail app loses track of mail over it.

**A tab follows the folder it shows.** The mailbox route sends a tab to the Inbox when a folder list arrives without the folder on screen, so another member's rename or delete never leaves it on "Mailbox not found". It reacts only to an arriving list, never to a new URL. The rename's mutation settles as the server answers, without waiting for the refetched list, so the tab that renamed the folder moves to the new name before a list without the old one comes in.

## A folder delete drains its mail into Trash, then renames the folder out of sight

A delete moves the mail of the folder and of each of its subfolders to Trash, and the folders are gone. It goes by the files, not the index, since a message that doesn't parse has no row.

1. Each folder is drained in place. A chunk of `INDEX_CHUNK` files per `storeLock` hold is renamed into Trash's `cur/`, both folders are fsynced and the rows are moved by id, so deliveries go in between and rows and files agree at every yield. A crash leaves a smaller, ordinary folder.
2. Under one lock hold the store drops the rows still on those paths and renames each folder directory into `eigen.mail/deleted-folders/<uuid>`, beside the Maildir as `draft-attachments` is, where neither Eigen nor Dovecot lists anything. Dovecot counts a folder deleted once its directory is gone, so one rename takes it from every mail app at once, where removing `cur/`, `new/` and `tmp/` would race Dovecot making them again.
3. What arrived during the drain is drained from there into Trash, and the directory is removed whole, Dovecot's files and `tmp/` with it. From step 2 on the delete is done, since the folder is gone for every mail app: a holding directory that fails to clear is logged and left to step 4, and the delete still answers success.
4. A holding directory a crash or a failure left is drained the next time the Home opens (`drainHeldFolders`, in `Mail`'s upkeep), each on its own, so one that keeps failing never blocks the others.

A file whose id Trash has, in `new/` as well as `cur/`, or whose id another folder's row has, gets a fresh id and is indexed by Trash's next sync, so it never replaces a file Trash had when the drain began nor takes another message's row. A file with the same id that lands in Trash during the drain is not checked again; Dovecot and Eigen give every message a unique id, so only a copy of the same file in two folders could meet it. A Trash a mail app deleted is made again first. A large folder takes minutes, so the route lifts the idle timeout and holds the Home (`withHomeHeld`), as the import does, and each chunk stops if the Home is closing.

The confirm closes at once, and the sidebar hides the folder and its subfolders while the delete runs (`useMailboxesBeingDeleted`), since it empties before it goes. A delete that fails before step 2 shows a toast and the folder comes back, holding the mail not yet moved; every tab is still told, since some of its mail may be in Trash.

Accepted: a delete racing another tab's rename of the same folder answers 200 while the folder survives under its new name. The mail the drain had moved is in Trash and the renamed folder keeps the rest, and the two edits of `subscriptions` land in either order, so the renamed folder may end up unsubscribed. Nothing is lost on disk, and a second delete takes the rest. Reopen if people report a folder that came back.

Accepted: a backup or a download of the mailbox taken while a delete runs can miss a message moved during its walk, and a download also misses one waiting in a holding directory, since it reads only the Maildir. It is on disk and in Trash once the delete is done. Reopen if a restore misses mail.

Accepted: a held folder whose drain keeps failing stays in `deleted-folders/`, out of every mail app and download, until a drain succeeds at a later Home open, and never while the account has no mailbox (a team switched to copies, mail turned off). Nothing is deleted, and a backup takes the folder along, so a Home open after a restore tries again. Reopen if a leftover is ever reported.

Accepted: a deleted folder's mail lands loose in Trash, so nothing there says which folder it came from. Moving the whole folder into Trash would be less code, but Trash's list would not show its messages, and Mail would need a way to put such a folder back and one to delete it for good. Reopen, with that design, if the drain needs another fix.

## A mailbox downloads as a zip of its files

Space's Mail settings download a whole mailbox, the person's own or a team's they are a member of, as one zip from `GET /mail/:ownerId/export` (`serveMailExport`, `lib/mail/mail-export.ts`). It holds a folder for each Maildir folder and one `.eml` per message, named after its id as the download of one message is, with the bytes of its file as they are and the file's mtime as its date. The walk (`MaildirStore.exportMessages`) reads the disk, not the index, because the index misses mail a person would miss: a message that doesn't parse has no row, an unread message can wait in `new/`, and a folder whose name `isValidMailboxPath` refuses is never listed ([IMAP.md](IMAP.md#a-read-answers-from-the-index)). So every dot directory goes in, with both its `new/` and its `cur/`, while `tmp/` and Dovecot's own files stay out.

**The walk takes no lock and looks again until it finds nothing new.** A download can take hours, so it blocks no change: it moves nothing out of `new/`, takes no `storeLock` and starts no sync. Meanwhile a flag change renames a message's file, Dovecot moves one from `new/` to `cur/`, and a mail app moves messages and renames whole folders. A file gone by its read is passed by, and the next look over all folders finds it under its new name. What went in is known by its folder and message id, so a look that finds nothing new only lists.

A folder's path in the zip nests on the `.` delimiter, decodes each segment from modified UTF-7 and takes Eigen's label for a standard top segment, so `.Junk` is `Spam/` and `.INBOX.Sub` is `Inbox/Sub/`. A separator, a control character and every character Windows refuses become `_`, trailing dots and spaces go, and a segment is cut to 255 bytes, since decoding can make it longer than it is on disk. Names that fold alike (`foldName`, as APFS and NTFS compare them) are numbered by `uniqueNames`, as Drive numbers the picks of a selection, so two folders never merge when the zip is unpacked.

**Before each folder and each message is sent, the session and, for a team, the membership are checked**, as Drive's zip download checks its caller ([STORAGE.md](STORAGE.md#a-folder-or-a-selection-downloads-as-one-zip-made-while-it-is-sent)), so nothing is sent after a sign-out, a deleted account or a removal from the team. The download holds the Home through `zipResponse`, the same answer Drive's zip has, so a Home that closes, such as when a team is switched to copies, ends it at once. A read that fails breaks off the stream, so the browser never sees a zip that looks complete. A `HEAD` is answered as the `GET` whose body is never sent, so its download ends at once and reads no message.

Accepted: the zip is no snapshot, as a lock would block the mailbox for as long as the slowest browser takes. A message moved during the download, or every message of a folder renamed meanwhile, can be in twice. A message is missing only when its file is renamed at the moment it is read in every look, the last one included. Someone who keeps renaming a folder keeps their own download going. Reopen if people report doubled or missing mail.

Accepted: of two files with one id in one folder, only one goes in. Such a pair is left only by a crash while a draft is saved, and the next sync of Drafts removes the older one ([IMAP.md](IMAP.md#the-files-are-the-truth-because-dovecot-writes-them-too)). Reopen if another program turns out to write such pairs.

Accepted: read and starred marks are lost, as an `.eml` has no place for them. Reopen if people ask to keep them.

Accepted: each message is read whole into memory, as a mail is everywhere in Eigen. Postfix's `message_size_limit` and `EML_MAX_BYTES` are 25 MB, but Dovecot sets no limit on an IMAP APPEND, so a message filed by a mail app can be larger. Reopen if an export runs a server short of memory.

Accepted: nothing limits how many downloads run, and none writes a security log line, because a member can copy the same mail over IMAP, which has no limit and no line either. Each download holds its Home until it ends. Reopen if downloads show up in the server's load.

## The list pages by keyset and patches every change

A mailbox of 50,000 messages is 34 MB as one list. So the app loads it a page at a time, and a change patches the loaded pages instead of fetching them again.

- **Paging.** `MailDB.listMessages` pages on a cursor of arrival time and id; the id breaks ties, since the time holds whole seconds. Each page carries the cursor of the next one, and the tab pages by that cursor, never by counting rows, because a change can empty a loaded page that isn't the last.
- **One request for many messages.** A move, a delete or a flag change names all its messages in one request, up to `MAX_BULK_IDS`, so a select-all of a thousand rows doesn't trip the rate limit. The answer (`BulkResult`) lists each id that failed and why. An id already gone counts as done. The app sends a larger selection in turns of that many (`inTurns`, `packages/lib/src/core/bulk.ts`, which Contacts and Drive share): a turn that fails as a whole fails its own messages with its reason and the turns after it still go, and only when every turn fails does the request's own error come back.
- **Patch first, correct on failure.** The app patches its cached lists before it sends (`patchEmails` in `packages/lib/src/core/mail/hooks/keys.ts`). There is no rollback: when anything failed, the lists reload from the server, which brings those messages back, and one toast counts them and gives the first one's reason (`reportFailed`, worded by `failedMessage` as Drive's partial failures are).
- **Live events.** Each mail event names its account by owner id and carries the message's row, or only its id for a delete, and `upsertEmail` puts the row in place in every loaded list. It also writes the flags into a cached open message, since they decide whether opening it marks it read: a message read here and marked unread on a phone must be marked read again when it opens. Opening marks a message read once, so when a colleague marks it unread while you have it on screen, it stays unread. The folder counts and the search reload shortly after a burst of changes. The lists reload only when the cache can't be trusted: when a list fetch was already running as a change landed, or a change from this tab failed.
- **One event for a large change.** A change of more than 200 messages, one page of the list (`MAIL_PAGE_SIZE`), sends a single event that the account changed, and the tab refetches that account's counts, lists and open message once per burst. Past a page, patching the rows keeps a tab as busy as refetching, and in a team mailbox every row would go to every member online.

Accepted: a list fetch that was already running when a change landed can undo the patch for a moment, until the lists reload once the changes stop. Cancelling it on every event would starve a load-more during a long sync. Reopen if rows visibly flip back while a mail app syncs.

Accepted: a bulk answer gives a reason per id rather than an HTTP status, so a confirm dialog closes once the request is answered, and a single message that fails offers no retry there. Reopen if users ask to retry one message.

Accepted: a message deleted for good while open keeps its cached copy for five minutes after it closes, so a Forward to it in that time shows it again. Reopen if users report deleted mail coming back.

## A sender is a member only when the server says so

The reader shows a member's name and photo only when the server says the sender is one. `messageGet` (`lib/mail/mail.ts`) adds `senderRef` when the From address belongs to a member today and the message arrived after that member's account was made. Delivery sets the arrival time and a sender can't, so old mail from a deleted member never shows whoever holds the address now. Every other sender shows as an address, named from the user's contacts or the header.

The parser shows every `xn--` label of a received domain, a subdomain's too, in the letters people read ([IDENTITY.md](IDENTITY.md#every-spelling-of-an-address-is-one-person)), and leaves the rest as the sender wrote it. It folds only what the mailer folds, so `zoe@xn--mnchen-3ya.de/evil.com` is never shown as an address at `münchen.de`.

Accepted: a forged From on our own domain shows the member, as the From line itself does, and a message imported or appended over IMAP brings its own arrival time. Reopen if a forged member shows up in practice.

## The list sorts by when a message arrived, not by its Date header

`Date:` is what the sender's clock said, and a message that sat in a queue for a day would sort far below newer mail. So the lists, the paging and the search sort by `receivedAt`, the time the file reached the Maildir. That is also what mail clients see, so the web app and Thunderbird agree on the order ([IMAP.md](IMAP.md#a-messages-received-time-is-its-files-mtime)). The list row shows the arrival time; the open message and the reply quote show the sender's `Date:`.

An `.eml` import takes its time from the topmost `Received:` header, else `Date:`, else now, so an old message lands among the mail of its day.

## A draft's `.eml` is its only copy

A draft is an ordinary message file in Drafts, and every save, autosave included, rewrites the whole file. Nothing beside the file needs merging when it is read, and a mail client sees the draft as a normal message. The save request is the whole draft, so a field it leaves out is cleared. Attachments stay on the server, and the request names the ones to keep by file name and size, not by position, which shifts once a part is dropped.

The composer saves 2.5 s after the last edit and once more when it closes. A closing tab can't send a large draft, since a `keepalive` request stops at 64 KB, so the tab asks before it closes while an edit hasn't reached the server. Once that last save is in, the tab drops its copy of the draft, so a draft opens on what the server has. A save writes the whole draft, so a composer that opened on an old copy would undo what a colleague or another tab saved since, sender and attachments included. A draft opened again while that last save is on its way waits for the answer (`useIsDraftSaving`): the tab's copy lacks a file attached just before, so the composer's next save would not name it and the server would drop it.

Accepted: when that last save failed, the tab's copy stays until the draft is fetched again, so the draft opens with the text once more, but only a new edit saves it. Counting the copy as unsaved needs a mark beside the cache that this save failed. Reopen if people lose text this way.

Accepted: a save the browser holds back while it is offline, or one that gets no answer, keeps its draft from opening again in that tab until it is answered. A reload opens the draft as the server has it, without that edit. Reopen if people write mail offline.

The file also keeps what never goes out. The Bcc stays, as in any client's Sent copy. `X-Eigen-Replied-To` names the message a reply answers, because the index has no Message-ID to find it from `In-Reply-To`. Linked Drive documents sit in the HTML between `<!--eigen-refs:…-->` markers, so the composer can turn them back into chips ([MEDIA-REFERENCES.md](MEDIA-REFERENCES.md)). A mail client can write that block too, so `cutDraftReferences` (`reference-links.ts`) reads it as untrusted input: no regex, every field checked, every id passed through `isSafePathSegment`. Anything wrong leaves the HTML as plain links.

A save to a message that is no longer a draft answers 409, under the same lock as the write. So a stale tab can't pull a sent message back into Drafts, and a send replayed after it finished can't mail twice, unless a colleague saved the draft while it went out. The client picks the draft's id, which names a file, so an id `isSafePathSegment` refuses is a 400. It is never mapped to a safe name, since two mapped ids could land on one file.

A save always lands in Drafts, wherever the draft was: when a colleague moves a draft to Trash while you type in it, your text must not go with it. So before the app moves or deletes the draft that is open, its composer saves the last edit, and the move waits for that answer. The other way round, the closing save would bring a deleted draft back. When that save fails, the draft stays where it is and the toast says why. A drop on a folder in the sidebar leaves the composer open, so the composer saves as the drag starts, and typing on after the drop brings the draft back to Drafts.

Accepted: the sidebar's move doesn't wait for that save, so when a drag is quicker than the save, the draft is back in Drafts, with its edit. Reopen if people see it happen.

When a mail client edits a draft, it saves a new message and deletes the old one. A composer that started that draft, such as a reply still open, writes the old id again on its next save, so there are two drafts and no text is lost (`mail-draft-file.test.ts`).

Accepted: two tabs with one draft open, or two members of a team mailbox, overwrite each other, and two sends of one draft at the same moment both mail. Reopen if people lose draft text this way.

Accepted: a colleague who saves a draft while it is being sent keeps their newer version in Drafts, where it can be sent as a second mail, since moving it to Sent would lose what they typed. Reopen if a customer gets two answers this way.

## One Enter leaves a quote

People answer a mail line by line, so in the composer Enter in a quote splits it at the caret and puts the caret on a normal line between the halves (`LeaveQuoteOnEnter`). TipTap's own Enter leaves a quote only from an empty paragraph. That took three presses in a quote of paragraphs, and never worked in a quoted plain-text mail, which is one paragraph with line breaks. The breaks and blank lines at the split go, a numbered list counts on in the second half, and a quote in a quote is left in one go. Backspace on the new line while it is empty joins the halves, and Shift+Enter adds a line to the quote. Accepted: a quote the user starts with `> ` is left by one Enter too, since nothing tells it from a quoted mail. The editor's other places, such as a card's description, keep TipTap's Enter.

## A blank line is `<p><br></p>` in a mail and an empty paragraph in the editor

A mail client gives an empty `<p></p>` no height, and the editor draws the line break in `<p><br></p>` as a second line. So `LightEditor` drops a line break that ends a paragraph, which shows nothing in HTML, whenever it reads or pastes content, and `showBlankLines` puts one in each empty paragraph of a mail that goes out: in the composer's save (`fieldsToDraft`) and in `renderEigenEmail`. The editor's first output becomes the saved state (`markEditorReady`), so this clean-up never saves a draft the user didn't touch.

The plain-text part of a mail is `lightEditorText`, with `> ` before quoted lines and a marker before list items, so a reader without HTML can tell an answer from the quote. It stops adding prefixes at `MAX_PREFIXED_DEPTH`, for the reason the text of a received mail has none ([§ Only the reader's parse sanitizes](#only-the-readers-parse-sanitizes)).

## The open message and the composer share one detail column

The reader and the composer share one `DetailColumn` beside the list. `useMailDetail` drives it through the URL (`?mailId=`, `?mode=compose`) with `useDetailHistory`, so X, Esc, `u` and the close after an archive, a delete or a send all go back one step and keep the search. A send closes only its own composer, so a mail opened while it goes out stays open. Opening a message or a composer over another replaces the history entry instead of adding one, so X never steps back into the one before. Each compose entry carries its own prefill and a fresh session key, so a prefill never rides into the next one. The first save of a new draft adds `?mailId=` to its entry. The composer reads its draft only as it mounts, so after a reload the column shows a loading state until the message is there, or "Email not found" when it is gone, and the prefill in the history state no longer counts. The save puts its answer in the cache before the id reaches the URL, so in the middle of a session nothing waits and the composer stays mounted. The reader's and the composer's main actions sit at the left of the bar (`EmailDetailToolbar`, `EmailDraftToolbar`).

Accepted: the page knows that a send is on its way, not which mail it sends, so a composer opened meanwhile can't be typed in until that send is answered. Nothing is lost. Reopen if people run into it.

## A forward carries the original's parts through the browser

Forward attaches every attachment the reader lists. A mail part has no Drive path, so `useAttachMailPart` downloads it and uploads it to the draft, where it is an ordinary upload like a file the user picked. The bytes cross the network twice, and a part over the upload limit is left out with a toast. The forwarded parts count as prefill, so a forward the user leaves alone saves no draft. They stay in the history state until a saved draft holds them all, and a reload before that attaches the ones the draft lacks.

## Delivery attempts every copy and retries none

`messageSend` refuses a From whose mail doesn't land in this mailbox, so a crafted draft can't send as someone else ([§ A team mailbox is one mailbox its members share](#a-team-mailbox-is-one-mailbox-its-members-share)), saves the draft, then hands each copy to `trySendMail` (`lib/mailer/mailer.ts`). It answers whether the receiving server took the copy and which recipients it refused, instead of throwing, so every copy gets its try. A server that refuses one recipient of an envelope still takes the message for the rest, so a typo beside a real address is no failed send. If any copy is accepted, the draft moves to Sent and the answer lists the recipients that failed or were refused, which the composer names in its error. If none is, the draft stays in Drafts. When the server refused every recipient for good, with a 5xx such as Postfix's 550 for a name nobody holds, the route answers 400 "Delivery to … failed" naming them. Otherwise it answers 500 "Failed to send email": the server was not reached, or it refused someone only for now, with a 4xx such as greylisting or a lookup while the API restarts, which says nothing about the address. Nothing retries, because a retry would deliver the accepted copies twice. Once a copy is accepted, a reply marks its original as answered.

Accepted: when the message goes out to others, a recipient the server refuses for now, with a 4xx such as a failed lookup or greylisting, is listed as failed like one refused for good, and nothing tries it again. The composer names the address, so the user can send it again from Sent. Reopen if users see recipients fail that a second send reaches.

`lib/mailer/` also holds the HTML shell and the system emails: shares, invites, sign-in. Auth, Drive and Calendar send through it, so it imports only config and `core`; one import of `mail`, `drive` or `home` would close an import loop. A system email to a stored person mails a member at their address today. A former member gets nothing, since their old address may belong to someone else now ([ACL.md](ACL.md)).

**Only what the composer shows goes out.** The send names the attachments on screen, so a file a colleague, or another tab, added to the same draft meanwhile is not mailed by someone who never saw it. Sent holds the message as it was sent.

**Everything the composer shows goes out, or nothing does.** A colleague can also take a file off the draft, or delete the draft. A send that names a part the server no longer has answers 412 with the file's name, before anything is written, shared or mailed. The composer stays open with its text and saves the draft once, whose answer takes the lost file's chip off, so the sender can attach it again or press Send to go without. The send names the files as they were when Send was pressed, since its own save first can be what finds one gone. A draft save skips a missing part without a word, because its answer updates the chips.

**Send waits for a file that is still on its way.** An upload, a copy from Drive and a forwarded part get their chip only once the server has staged them, so Send is disabled until then, with "Attaching..." beside the chips, and a failed one frees it. So a mail's files are settled when Send is pressed, and the composer ignores a file pasted or dropped on a question it asks before the send.

## A send with links splits per external recipient

`canonicalizeRecipients` makes the one recipient list for delivery and for sharing: it flattens groups and removes doubles, To before Cc before Bcc. When a mail links documents and goes to outsiders, addresses on a member domain share one copy with plain links. Every other recipient gets a copy of their own whose links carry `?email=<address>`, which lands them on the guest login with their address filled in ([GUEST-ACCESS.md](GUEST-ACCESS.md)). Each copy has its own envelope, so a personal link can't reach the wrong person. Every copy carries the attachments again, so above `MAX_PERSONALISED_SEND_BYTES` everyone gets the plain copy, whose links still work.

## A send grants access only when the sender says so

Before it sends, the composer checks each linked document (the drive `access-check` route) and asks once, in `ShareAndSendDialog`, what to share. The dialog shows each file's name as the server knows it, since a team's draft can hold a link another member typed over. A document the sender can't open, such as a colleague's private one in a team's draft, is named as the draft has it, with a note that they can't share it. The send names the documents to share (`grantAccessRefIds`). `grantAccessForReferences` checks every link before it writes any, and refuses the whole send with a 403 when the person who sends may not share one, from a team mailbox too, ([ACL.md § Re-Share Prevention](ACL.md#re-share-prevention)) or one is in the trash or a part of a document, where no entry can be added. It runs before the first copy goes out, so every share exists before anyone clicks. Only To and Cc are granted, because an access entry would show a Bcc recipient to every reader. A team's address grants the team itself (`referenceForAddress`), as a share with the team in Drive does, so every member can open the document. A General access with an end date doesn't count as access a recipient already has, so they get an entry and keep the document after the date. The shares send no share email of their own, since the mail is the invitation, and they are never rolled back.

## A draft's message and parts are never stored, and any other revalidates by its id

A part's URL carries no version, and a draft save writes new bytes under the same id. So a draft's parts and its `.eml` download answer `no-store`. Any other message keeps its bytes under its id: a flag change renames the file and a move keeps its name. So its parts answer `private, no-cache` with an ETag built from the id, and a match is a 304 before the file is read. Nothing gets a `max-age`, so on a shared computer the browser never shows a part after sign-out without asking the server.

Accepted: a message a mail client marks as a draft, which the user then edits and sends from Eigen, keeps its old parts in that browser's cache. Reopen if anyone hits it.

Nothing caches a parse: each part request parses the whole `.eml`. At the 25 MiB limit that is about 30 ms when attachments fill it, and 80 to 240 ms when text does. The preview routes reuse Drive's renderers ([PREVIEWS.md](PREVIEWS.md)), through `getBytesTextPreviewMode`: the sender picks a part's type, so a part must never pass as an Eigen document.

## Submission is held to the login's own address

The app sends to Postfix on port 25 without a login. Mail clients send on 587 and 465, where a login may send only from an address whose mail lands in its own mailbox. `smtpd_sender_login_maps` is the `mailbox` map ([§ Postfix asks the API who is behind an address](#postfix-asks-the-api-who-is-behind-an-address)), which answers an address with the login of the mailbox it lands in, and Postfix compares that answer with the login without case. So one rule says what a mailbox receives and what it sends from, and the web app keeps it too ([§ A team mailbox is one mailbox its members share](#a-team-mailbox-is-one-mailbox-its-members-share)). A person sends as themselves. A mail app signs in to a team mailbox with the team's main address ([IMAP.md](IMAP.md#a-team-mailbox-opens-with-a-members-own-app-password)), so it sends from the main address and the team's aliases, while a member signed in as themselves sends from neither. A team on copies has no mailbox, so nobody sends as it, and a role address answers with itself, which no login is. The empty sender `<>` is allowed, because read receipts and away replies must use it (RFC 3834); the map gives it no owner, so `null_sender.regexp` lets it through first.

Postfix checks only the envelope sender, which no reader sees. The From line, which everyone sees, is OpenDKIM's, because our DKIM signature is what makes others believe it: a signed copy sent back in passes for the colleague in From, also to Calendar ([CALENDAR.md](CALENDAR.md#inbound-imip-acts-only-on-a-sender-our-own-mta-verified)). Its script `docker/postfix/submission_from.lua` signs a login's mail only when From is plainly the envelope sender Postfix checked (`{mail_addr}`), with any name beside it: the login's own address or, for a team mailbox, one of its aliases. With the empty sender, which skips that check, From must be the login, since nothing else says what the login may use. A From that is plainly another address on the mail domain is refused with 550 5.7.1.

Any other From goes out unsigned, such as one with two addresses or a stray bracket. Mail readers, Eigen's parser and OpenDKIM take such a line apart differently, so guessing would refuse honest mail and sign a trick. Unsigned mail still passes SPF when it goes straight to its receiver. The script never touches mail without a login, such as the web app's and other servers', or a From on another domain, as on a message someone redirects.

Accepted: redirecting a colleague's message from a mail app, so that it still shows the colleague as its sender, is refused, and so is a device that signs in with one address and writes another of ours, a team mailbox's own aliases aside. Neither can be told from a forgery. Forwarding works. Reopen if people redirect mail within the company.

Accepted: a read receipt or away reply that a mail app writes from a team's alias with the empty sender is refused with 550; one from the main address goes out. Letting it through needs a lookup from inside OpenDKIM. Reopen if people miss them.

Accepted: a member can still make a reader show a colleague, with a From in an odd shape, and so can anyone outside. It carries no signature, so nothing acts on it. Reopen if it happens in practice.

Accepted: when OpenDKIM doesn't run, a login's mail goes out unchecked and unsigned, because mail must not stop for it. Reopen if it is found down in practice.

Accepted: OpenDKIM loses about 1.5 KB of memory on each message, in and out, because Debian's build leaks a little each time a script runs, and ours runs twice. At 1,000 messages a day that is some 45 MB a month, and a restart frees it. Reopen if a busy server runs short.

Port 25 relays without a login only for loopback and the `eigen` Docker network, minus its gateway (`docker/postfix/entrypoint.sh`). Under Docker Desktop, under rootless Docker with its default `builtin` port driver, and from the host itself, outside clients arrive from that gateway, so trusting it would make Postfix an open relay. OpenDKIM leaves the gateway out too, or it would sign their forged mail as ours. The entrypoint finds the gateway from the default route. When another network's route wins, the gateway is unknown, so Postfix trusts loopback only and outbound mail stops until the `eigen` network has the default route ([SELF-HOSTING.md](SELF-HOSTING.md#docker-composeoverrideyml)).

Password guessing meets three layers:

- The API counts failures per address, all its spellings together, and per client IP for 15 minutes (`protocol-rate-limit.ts`). Only failures count, because mail and calendar apps sign in on every poll. A good sign-in clears neither count, or an app that polls would keep clearing what a guesser runs up. A valid app password is checked before the limit, so a full count never locks out an app that uses one.
- Postfix allows 20 sign-in attempts and 60 messages a minute per client IP on the submission ports, and hangs up after 5 errors. A 61st message gets a 450, so a burst is delayed, not lost. The limits count per client IP, not per login, so a stolen login used from many addresses gets 60 a minute from each.
- fail2ban (`docker/fail2ban/`, optional) bans in Docker's `DOCKER-USER` chain, because traffic to published ports never passes `INPUT`.

The mail ports listen on IPv4 only (`docker-compose.yml`). The `eigen` network has no IPv6, so Docker would forward every IPv6 client from one address, and one attacker could use up the shared sign-in budget and lock every IPv6 user out. A sending server or mail app falls back to IPv4.

`docker/postfix/queue-monitor.sh` tells the org owner when the outgoing queue grows, with a notification, since an email would wait in that same queue. `docker/test-mail-hardening.sh` tests all of this.

## Mail only arrives from the local MTA

Postfix delivers to `POST /mail/deliver/:to`, which takes no login but answers only callers on the server itself (`requireLocalhost`). `mailboxDeliver` (`lib/mail/mail.ts`) opens the Home of whoever `addressOwner` says holds the address, a person or a team, and puts the message in its INBOX, or in Junk when the spam filter marked it, and runs any calendar invitation in what lands in the INBOX ([CALENDAR.md](CALENDAR.md#inbound-imip-acts-only-on-a-sender-our-own-mta-verified)). Mail to `postmaster`, `abuse` or `noreply` goes to every org admin with a mailbox here, so bounces and DMARC reports reach a person; the owner, made on the mail domain, always has one. With no such admin, as after a `MAIL_DOMAIN` change, Postfix refuses them at RCPT rather than take mail nobody would get. No account can take those addresses.

`requireLocalhost` (`lib/auth/access.ts`) trusts loopback and the `eigen` network, minus its gateway, as Postfix does, and refuses anything Caddy forwarded. A user on the host reaches the API from that gateway and could otherwise post mail with a forged `Authentication-Results`.

Postfix runs each message through `docker/postfix/eigen-deliver`, which turns the API's answer into an exit code: a 404 bounces at once, a 400 or 413 fails for good, and anything else makes Postfix try again later. Postfix refuses an address nobody holds before the message arrives ([§ An address nobody holds is refused at RCPT](#an-address-nobody-holds-is-refused-at-rcpt)), so a 404 means that between the two an account was deleted or a team mailbox turned off. The sender picks the recipient, which goes into curl's URL, so the script bounces a recipient with a character a URL path can't carry as is, such as a bracket, '/' or '%', before it calls the API. Postfix hands over only addresses on the mail domain, which are never a guest's: a guest's address is on another domain, and should a `MAIL_DOMAIN` change put one on it, `mailbox` still does not find it. A member whose address is on another domain has no mailbox here either, and neither has a team without a team mailbox: `Mail.mailboxDeliver` answers 404 for both before it writes anything.

Accepted: when the API dies after it stored a message but before `eigen-deliver` had its answer, Postfix tries again and the recipient gets the message twice. Postfix delivers at least once, so losing mail is never the trade, and skipping a Message-ID the mailbox already holds would add a lookup to every delivery for a case only a crash makes. Reopen if duplicates show up without a crash.

Only delivered mail counts as new mail ([IMAP.md](IMAP.md#only-a-delivered-message-is-new-mail)) and raises a notification, though never for a team mailbox. An imported `.eml` lands unread, raises nothing and runs no invitation, since this server never checked its signature.

## An away reply goes to each sender once

A person turns on an away reply in Space's Mail settings, with a first and an optional last day and a message. Delivery answers: after a mail is stored in the inbox, `sendAwayReply` (`lib/mail/away-reply.ts`) decides, and nothing waits for it, because `eigen-deliver` gives up after 30 seconds and Postfix would deliver the mail again. Only a mail to the person gets an answer. A team, a role address and a guest have no reply, and a deactivated person's stops, which is why delivery hands over the person `addressOwner` just read and not the Home's older copy.

Who got the reply is a list of addresses in the person's own settings (`UserSettings.awayTold`), which no browser reads. The mailbox can't answer that question: a sender's list post or their own away reply is earlier mail too, and it got no answer. The settings route empties the list on a save that changes the switch or a day, so everybody may hear the new dates, while a corrected message goes to nobody twice. An address joins the list before the send, so a failure leaves somebody untold and never tells them twice. A person sends at most 100 replies a day, and a full list (`AWAY_TOLD_MAX`) sends no more, which bounds the file.

The days are stored as the midnights that start the first and end the last, in the time zone of the browser that saved them, so the server needs none. Space sends only the fields that changed, or a message corrected in another time zone would move the days, and a tab that missed a turn off in another would turn the reply on again.

## An away reply answers people and never programs

The reply goes out only while the spam filter runs, since without its verdict it would answer spam and forged senders. A bounce, a mailing list, a program's address and mail that says a program sent it get none (RFC 3834), and neither does mail without the person's own address in To or Cc, so five absent members of a team don't all answer one mail to it. The parser reads those marks into `automated`, and the envelope sender from the topmost Return-Path, which Postfix writes. `away-reply.test.ts` and `mail-parser.test.ts` name every case.

The reply goes to the envelope sender, in the sender's thread, with an empty envelope sender of its own and the headers that mark it automatic, so neither a bounce nor another away reply answers it. Probe 53 of `docker/test-mail-hardening.sh` checks both ends.

Accepted: an invitation or a share notice that Eigen sends in a colleague's name gets the reply, since it comes from that colleague's address and tells them something useful. Reopen if people find it odd.

Accepted: two first mails from one sender within the same moment can both get a reply, since the list is written to disk first. Reopen if senders complain.

Accepted: some relays refuse an empty envelope sender, reportedly Amazon SES among them, and then no reply leaves the server. Sending from the person's address would bring every bounce to their inbox. Reopen if a relay many self-hosters use refuses it.

Accepted: while rspamd is down, Postfix passes mail on unscored (`milter_default_action = accept`), so spam can get replies, within the daily limit. Reopen if an outage sends a burst of them.

Accepted: in a time zone further west than the one they were saved in, the days show one day early in Space and Mail, while the reply keeps its times. Reopen if travellers report it.

## Postfix asks the API who is behind an address

Postfix keeps no list of addresses. It asks the API over socketmap, Postfix's lookup protocol of length-prefixed strings on a TCP connection it keeps open: each request names a map and an address, and the answer is found, not found, or an error. The listener is `routes/mail-lookup.ts` on port 8001, and `lookupRecipient` (`lib/mail/recipient-lookup.ts`) answers it from `addressOwner`, the one answer to who owns an address ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#a-teams-mail-address-is-a-row-in-users3db)). `docker/postfix/main.cf.template` asks three maps:

| Map | Postfix asks it for | Found |
|---|---|---|
| `alias` | Every recipient of every new message (`virtual_alias_maps`) | An address of a team on Copy to every member, answered with its members' addresses, and an alias of a team mailbox, answered with the mailbox's main address |
| `mailbox` | Whether an address on the mail domain is a recipient (`virtual_mailbox_maps`), and which login may send from it on 587 and 465 (`smtpd_sender_login_maps`) | A member's account unless it is deactivated, a team mailbox's main address or alias, or a role address such as `postmaster` while an admin has a mailbox here, answered with the address that signs in to that mailbox (`mailboxOf`): the member's own, the team's main one, and the role address itself |
| `internal` | Mail from another server on port 25 (`check_recipient_access`) | An internal-only team, answered with a 550 5.7.1 refusal |

Each lookup reads `users3.db`, so a new team, member or account counts from the next message. A team on Copy to every member is found only through `alias`, so one that expands to nobody is refused at the door instead of reaching `eigen-deliver` and bouncing.

A team's alias ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#a-teams-aliases-are-marked-rows-of-the-same-table)) is answered as its main address would be: rewritten to the main address of a mailbox, which `mailbox` then finds, or expanded to the members of a team on copies. So `eigen-deliver` and the Maildir never see an alias, and the `internal` check refuses outside mail to every address of an internal-only team, since `addressOwner` reads Internal only from the team's main row.

Accepted: after the rewrite nothing says which address a message was sent to. Its To or Cc line usually does, but not for Bcc or a mailing list. Without the rewrite a message to two addresses of one mailbox would arrive twice. Reopen if a team needs to sort mail by the address it came to.

**A lookup that fails answers TEMP, never not found.** Not found refuses the mail for good, while TEMP makes Postfix answer 4xx and the sender try again. A map name the listener doesn't know answers PERM, which Postfix logs as a configuration error, since only a bug of ours sends one.

The listener checks `isInternalAddress`, an address on the mail domain, not whether hosted mail is on. Postfix runs only where this server hosts the mail domain, so an operator who turns `MAIL_ENABLED` off by hand still has every account found, and the delivery that follows waits on the 403 of the `/mail/` routes rather than bouncing.

The port is fixed because the Postfix config names it, and nothing publishes it. Like `requireLocalhost`, the listener answers only a peer on a trusted network and drops any other without a reply. Neither socketmap nor Postfix's simpler `tcp_table` authenticates its server, so the network is the guard either way; socketmap names the map in each request, so one port serves all three. A container on the `eigen` network learns which addresses exist and who is in a team, less than it can already do with `POST /mail/deliver`. The listener opens only with the `mail` compose profile (`isBundledMailServer` in `lib/config/env.ts`), so the tests never bind the port, and neither does `bun run dev` unless the root `.env` lists the `mail` profile, as `.env.example` does; a second such API then stops at boot because the port is taken.

## An address nobody holds is refused at RCPT

With `virtual_mailbox_maps` set, Postfix's `reject_unlisted_recipient` refuses with 550 5.1.1 any address on the mail domain that neither `alias` nor `mailbox` finds. It holds on every port: Postfix runs the check after the recipient restrictions even when they permitted the mail, so the web app's mail and a login's submission meet it too. The sending server tells its own user at once, and no bounce goes to a sender a spammer may have forged.

The restriction list names `reject_unlisted_recipient` before the `internal` check, though Postfix would run it anyway, so that while the API is down a sender gets the plain 451 4.3.0 of a failed lookup rather than the 451 4.3.5 configuration error of a failed access table.

**A deactivated person's address is refused the same way.** `mailbox` finds no deactivated account, so another server, the web app and a mail app get 550 5.1.1 for it and the sender hears at once. It is the answer for an unknown address on purpose: 5.2.1, a disabled mailbox, would tell anyone that the person was here. The check is in `mailboxOf`, not in `addressOwner`, so the account still holds its address and no team or new account can take it while the person may come back. A team's copy still reaches a deactivated member ([§ Copy to every member is a rewrite in Postfix's lookup](#copy-to-every-member-is-a-rewrite-in-postfixs-lookup)), because Postfix checks the recipients a sender names and not the addresses `alias` expands them to, and `mailboxDeliver` delivers to any account. Mail Postfix took before Deactivate is delivered too. `docker/test-mail-hardening.sh` probe 52 pins it against a real Postfix.

Accepted: an outsider can test which names exist on the mail domain, one RCPT at a time, and an internal-only team answers 5.7.1 rather than 5.1.1. Port 25 keeps Postfix's defaults, which slow a session to one reply a second after 10 errors and end it after 20, and nothing limits new sessions. A bounce would give the same answer, only slower, and most names are people's, which their mail shows anyway. Reopen if harvesting shows up in the logs, with a connection rate limit on port 25 or a fail2ban jail.

## A team mailbox is one mailbox its members share

A team mailbox is an ordinary mailbox in the team's Home. So read state, stars, folders, drafts and Sent belong to the mailbox: a message one member opens is read for all of them, and Sent shows every answer the team gave. A new member sees everything that came in before they joined. New mail shows as a dot on every member's switcher (`useUnreadElsewhere`) and in the unread counts of its menu, and rings no bell, since a busy `support@` would ring every member for every message. A team mailbox gets no welcome mail.

The dot means an inbox other than the one on screen has unread mail. So opening Mail asks for the mailbox list of each of your accounts, the same cached query as the sidebar's and the menu's, and the mail events keep it current. Only the account on screen is also asked again every minute, for folders outside the standard six, which have no file watcher. A list that fails to load shows no dot and no error.

**Only a team mailbox receives, keeps, sends or organizes anything as the team.** So there are three choices and not a fourth, copies plus sending as the team: an answer sent that way would sit in one member's Sent, where nobody else sees it, and two members would answer the same customer. A guest's answer to an event the team organizes lands in the mailbox and updates the team's calendar ([CALENDAR.md](CALENDAR.md#a-team-with-a-mailbox-organizes-its-events)).

A team mailbox writes from its main address or any of its aliases, so `privacy@` answers as `privacy@`. The Mail app gets the aliases with the team (`MyTeam.mailAliases`), and the composer's From is then a choice: new mail and Forward start on the main address, and Reply and Reply all start on an alias when the message went to exactly that one and not to the main address too (`useMailActions`). Bcc, a mailing list or two of the team's addresses leave no way to tell which was meant, so those start on the main address. Reply all leaves every address of the team out, or an answer to a mail for `press@` would go to `press@` again.

A send asks `mailboxOf`, which also answers the `mailbox` map, whether the From's mail lands in this Home's mailbox, so the web app and a mail app follow one rule ([§ Submission is held to the login's own address](#submission-is-held-to-the-logins-own-address)). It compares Homes, not logins, because an account beside a team's main address has the same login but not its mailbox. Any other From is refused with 403 before anything is written or sent. A save checks nothing and keeps the From it is given, so a draft whose alias was removed, or that a mail app wrote from an address of its own, opens on that address and needs another pick before it goes. Falling back to the main address would send from one nobody chose. A mail app signs in with the main address and sends from an alias once the user adds it as an identity there ([IMAP.md](IMAP.md#a-team-mailbox-opens-with-a-members-own-app-password)).

Accepted: a reply to a message in Sent starts on the main address, since the team's own address is not on that message's To or Cc. Reopen if teams follow up from Sent often, by taking the message's From when it is one of the team's addresses.

Accepted: nothing records which member sent an answer, read a message or deleted one for good, since the Maildir keeps no such thing and a mail app would show the shared state anyway. Reopen if teams ask who answered, with a header in the Sent copy as `X-Eigen-Replied-To` is one.

Accepted: a message waiting in Postfix's queue while the team's mailbox is turned off, or changed to copies, bounces to its sender, because it was already addressed to the mailbox. Reopen if an admin meets it.

Accepted: a renamed team keeps its old name on the From line until its Home next opens. Reopen if someone notices.

## Copy to every member is a rewrite in Postfix's lookup

When a team has Copy to every member, Postfix rewrites its address into its members' addresses after the message arrives, and hands each to `eigen-deliver` alone, so every member gets a copy in their own INBOX with its own read state. Only members with a mailbox here count: a member on another domain gets none. A deactivated member's copy still arrives and waits unread until they are reactivated. While no active member has a mailbox here, the active org admins with one get a copy too, so that somebody can read the team's mail now, and the team's page in Admin says so. The address is refused as unknown only when no member has a mailbox here, deactivated ones included, and no active admin does.

`enable_original_recipient = no` makes Postfix drop duplicates by the final address alone, compared without case and whatever DSN ORCPT or NOTIFY the sending server gave each recipient, so a member on Cc of a team mail, or in two teams it went to, gets one copy. A team mailbox sent mail at its main address and an alias at once gets one copy too, because this duplicate elimination runs after `alias` has rewritten the alias to the main one; the mail harness pins it (`docker/test-mail-hardening.sh`, probe 42). Nothing in Eigen reads the original recipient.

Internal only, a switch of this choice alone, refuses mail from another server with 550 5.7.1. A team mailbox can't have it, since a mailbox that writes to the world must hear its answers. The `internal` check sits after `permit_mynetworks`, so the web app's mail passes, and the submission ports have their own restrictions without it. So everyone with a mailbox here can write to it, in the team or not.

Accepted: a team whose expansion passes Postfix's default limit of 1000 addresses (`virtual_alias_expansion_limit`; the 100 KB socketmap reply comes later) can't take mail: Postfix answers 4xx once the message is sent, and the sender's server tries again until it gives up and bounces it. A server with a thousand mailboxes outgrows this single box first. Reopen with a larger limit in `main.cf.template`, or Admin refusing an address on such a team.

Accepted: when one member's copy fails for good, the bounce to the outside sender names that member's address. It needs a malformed message or a member deleted mid-delivery, and a direct address bounces the same way. Reopen if members ask to stay unnamed.

Accepted: a member who writes to their own team's address gets the message back in their inbox, since the lookup names every member and doesn't know the sender. Reopen if members complain.

Accepted: an invitation sent to a team's address, with copies or a mailbox, stays a message and files nothing in a calendar, since it lists the team and not a member. A team answering as one attendee would need one answer for many people, and Google and Microsoft 365 don't offer it either. Reopen if organizers ask to invite a team as one.

## While the API is down, new mail waits at RCPT

Postfix looks up every recipient of every new message in `alias`, outbound ones included, so while the API is down, restarting or still in an update pass, every new message gets 451 4.3.0 at RCPT and its sender tries again. Submission and the web app need the API anyway, to sign in and to send. On shutdown the API answers lookups until the requests still running are done, since a Send among them asks for each recipient, and closes the listener after them.

Mail already queued keeps moving: its team addresses were expanded when it arrived, and its delivery asks the API nothing. A bounce or delay notice for it is a new message, though, and its recipient, the original sender, goes through `alias` like any other, so while the API is down such a notice waits in the queue and goes out once the API is back; nothing is lost. That holds only because `virtual_alias_domains` is set empty. Its default, `$virtual_alias_maps`, makes Postfix ask the map about the domain of every address it routes, so a down API would hold the whole queue, outbound mail included.

Accepted: while the API is down, mail from other servers waits on their side, not in our queue, so the queue monitor sees nothing, and each sender's server tries again on its own schedule. Postfix can't tell a real address from an unknown one without the API, and taking both would mean bouncing the unknown ones later to senders a spammer may have forged. Reopen if mail is lost or late after long update passes.

## rspamd scores only what other servers send on port 25

rspamd is a spam filter in its own container (`docker/rspamd/`). It runs with Valkey, its store, in the `spam` Compose profile, which setup turns on with mail unless the operator says no. Postfix calls it as a milter, a filter that sees each message as it arrives, on port 25 only, where other servers deliver. The submission ports skip it, so a user's own mail is never scored, and so does mail from the API on the `eigen` network, so the app's sends don't depend on rspamd. That holds while Postfix knows the network's gateway; without it, rspamd scores the API's mail too ([§ Submission is held to the login's own address](#submission-is-held-to-the-logins-own-address)).

It only scores and marks; it rejects nothing and greylists nothing, not even the GTUBE test string. A rejected good mail is never stored, so it can't be rescued from Junk or teach the filter, and greylisting delays a first message by minutes, which on a small server reads as lost mail. rspamd looks up DNS through Unbound, because the DNS blocklists refuse public resolvers.

## The Docker gateway is scored without its address

Under Docker Desktop, and rootless Docker with its default port driver, every outside sender arrives from the network's gateway, so its address says nothing. rspamd's settings for the `eigen` network turn off the checks that read the sender's address (SPF, the IP blocklists, the hostname checks) and keep the content and DKIM checks (`docker/rspamd/local.d/settings.conf`). rspamd also treats only loopback as local (`override.d/options.inc`), since its default trusts every private range, and a sender from a LAN or VPN would skip the checks.

Accepted: behind the gateway, a sender whose DMARC passes only through SPF scores a little higher, though not enough on its own to land in Junk. Reopen if such senders land in Junk.

## Only rspamd writes the spam verdict

rspamd marks spam with `X-Eigen-Spam: Yes`. Postfix strips every copy of that header from a message's own headers before rspamd runs, so nobody else can set it. An attached message keeps its headers, and delivery ignores a mark inside one. rspamd adds no `Authentication-Results`, because the calendar trusts only the topmost one, and a second on top would hide ours ([CALENDAR.md](CALENDAR.md#inbound-imip-acts-only-on-a-sender-our-own-mta-verified)).

## Delivery files marked mail in Junk while the filter runs

`Mail.mailboxDeliver` puts a marked message in Junk and everything else in the INBOX. It reads the mark only while the filter is on (`isSpamFilterEnabled`); without the filter a mark can only be forged, so it is ignored. A message with more parts than the parser takes goes to the INBOX, because a good mail lost in Junk is worse than spam let through. Mail in Junk raises no notification and runs no invitation, so spam never puts a stranger's event in the calendar. `mail-spam-filter.test.ts` covers each case.

## Junk deletes a message 30 days after its file last changed

Junk fills on its own and counts toward the storage budget. So each time a home opens, `expireJunk` (`maildir-store.ts`) deletes every Junk file that hasn't changed for 30 days. It goes by the file's change time, not its arrival, because a move into Junk changes the file: old mail reported today still gets its 30 days. It runs with the filter off too, since users and mail clients file mail in Junk as well. The 30 days are fixed, and the Spam list says so.

Accepted: the check runs only when a home opens, as [Drive's trash purge](SOFT-DELETE.md#expired-trash-is-purged-only-when-a-home-loads) does. A delivery opens a closed home, so only a home a tab keeps open for weeks waits. Reopen if Junk grows on servers whose users never close a tab.

Accepted: the age is only as good as the file's change time. A file system that skips it on a rename, a folder renamed into Junk over IMAP, a clock that jumps forward or a rolled-back snapshot can each delete mail early. Reopen if one shows up, with a time Eigen stores itself.

## A move across the Junk boundary teaches rspamd

The folders a move crosses decide what rspamd learns, so the client never says. A move into Junk teaches "spam", and a move from Junk to the INBOX teaches "ham", wanted mail. Every other move teaches nothing: a move from Junk to Trash may be deleting spam, and only the INBOX says a message was wanted. A move from Sent or Drafts teaches nothing either, since those hold the user's own mail, and the filter is shared by everyone on the server (`canReportSpam` in `packages/lib/src/constants/mailboxes.ts`).

Report spam and Not spam are just those moves, and so is undo: undoing a report made from the INBOX relearns the message as ham. The rule lives on the server, in `Mail.messagesMove`.

Accepted: undoing a report made from Archive or Trash moves the message back and teaches nothing, and a Sent message moved into Spam and then marked Not spam is learned as ham. Reopen if either skews the statistics.

After the move, `learn` (`lib/mail/rspamd.ts`) posts the message to rspamd. Nothing waits for it: when rspamd is down or slow, the learn is lost with a log line and the move still succeeds. A move in a mail client goes through Dovecot and teaches nothing yet.

Accepted: a failed learn is lost. Reopen if learns go missing in practice.

## Not spam lets through the invitation delivery held back

An invitation that landed in Junk waits for the user. When the user moves the message from Junk to the INBOX, the invitation runs then, through the same path and sender check as delivery (`actOnInvitation` in `mail-domain.ts`). Only a message carrying rspamd's mark runs, since that marks exactly what delivery held back, so a message the user filed in Junk themselves runs nothing on its way back. It runs after the move answers, one message at a time, and a failure is logged without blocking the move. Running one twice is harmless, because the calendar ignores an invitation no newer than what it holds.

Accepted: a rescue in a mail client goes through Dovecot and runs no invitation. An old invitation rescued after the meeting changed can bring back what the organizer cancelled meanwhile, and an old answer can overwrite a newer one; fixing that needs a record of every held invitation. In a team mailbox any member can do either, but there no invitation files an event, so all a rescue can change is one guest's answer on a team event, which the guest can give again. Reopen if people rescue stale invitations.

## A dead or hung rspamd costs seconds, never mail

Postfix waits at most 5, 10 and 30 seconds for rspamd, then takes the message unscored (`default_action=accept` in `main.cf.template`). Its defaults would hold every incoming connection for minutes behind a hung filter.

## Only rspamd's controller is on the network, behind a password

The controller is rspamd's learn API and web UI. It is reachable on the Docker network or through an SSH tunnel, never through Caddy, and needs `RSPAMD_PASSWORD`, which `./eigen setup` makes. rspamd reads it from its environment, so it never shows in the host's process list. Nothing else of rspamd's is on the network: the milter is a socket only Postfix shares, and the controller can't be told to read a file.

## What rspamd learns lives in Valkey, outside backups

rspamd keeps what it learned in a Redis-style store, since its own SQLite backend is deprecated. The store is Valkey, the open-source fork of Redis, because Redis 7.4 and later is not open source. It runs in its own container, reached only through a socket rspamd shares. Its data is on a Docker volume, not in `data/`, so backups leave it out: a copy of a running Valkey's files can be broken. Losing it means learning again, not losing mail. A 256 MB cap keeps mail from outside from growing it for ever.

## Autolearn takes only clear cases

Besides what users report, rspamd learns from its own sure verdicts (`local.d/classifier-bayes.conf`): spam at a score of 12, twice the Junk score, and ham at -3 or below. A DMARC pass alone scores about -0.8, which a spammer's own domain gets too, so it teaches nothing. The balance check is off, because with little ham learned it would stop learning spam after two messages. rspamd's statistics start counting only after 200 learns of each kind.

Accepted: on a small server that can take months. Reopen if a server that has run for months still has its statistics off, and try rspamd's `replies` module before a second learn path in Eigen.

## rspamd asks rspamd.com whether a message is known spam

rspamd sends encrypted hashes of a message's larger parts to rspamd.com and asks whether other servers have seen them as spam. It catches bulk spam that a small server would take months to learn. The message itself never leaves the server, and nothing is stored there. The DNS blocklists likewise learn the sending server's address and the domains a message links to.

Accepted: there is no setting to turn it off. Reopen if a self-hoster must keep even these hashes in.

## What we could add next

- Forwarding and filter rules, a conversation view, and aliases for a person.
- The refusal of mail to a deactivated person naming a colleague or a team to write to instead, set by an admin, once somebody asks for it ([#38](https://github.com/eigen-is/eigen/issues/38)).
- rspamd rejecting the worst spam at the door, where it only goes to Junk today. The score, and whether to greylist, wait until real servers have measured theirs, because a rejected good mail is lost for good ([#18](https://github.com/eigen-is/eigen/issues/18)).
- rspamd learning from a move into or out of Junk in a mail client, through a Dovecot hook that applies the web app's rule.
- rspamd signing outbound DKIM and ARC in place of OpenDKIM, with automatic key rotation, for a DNS change on every server. It may add no `Authentication-Results` above the one invitations rely on ([CALENDAR.md](CALENDAR.md#inbound-imip-acts-only-on-a-sender-our-own-mta-verified)).
- rspamd on a network of its own: it parses every message other servers send, inside the subnet Postfix and the API trust ([#23](https://github.com/eigen-is/eigen/pull/23)).
- JMAP, through Stalwart in place of Postfix and Dovecot, once a user asks for it.

Forwarding, filters, the conversation view and the next steps for aliases are planned, with their sizes and decisions, in [ROADMAP.md § Mail pack](ROADMAP.md#mail-pack). The rspamd items and naming whom to write instead are not planned.

## See also

- [IMAP.md](IMAP.md): the Maildir layout, the sync engine, watchers and Dovecot
- [ACL.md](ACL.md) and [GUEST-ACCESS.md](GUEST-ACCESS.md): what sharing from a send writes
- [MEDIA-REFERENCES.md](MEDIA-REFERENCES.md): the link chips a draft carries
- [CALENDAR.md](CALENDAR.md#inbound-imip-acts-only-on-a-sender-our-own-mta-verified): invitations in mail
