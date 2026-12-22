# Maildir Storage and Dovecot

> **TLDR:** Each mailbox, a person's or a team's, is a tree of plain files, one per message, that the API and Dovecot both read and write. Eigen has no IMAP server of its own: Dovecot serves the tree to mail clients as it is, so the filenames, flags and folder layout are Dovecot's. The store is `apps/api/src/lib/mail/` and the Dovecot container is `docker/dovecot/`. Because Dovecot writes the files too, they are the truth and `mail.db` is an index a sync rebuilds from them. The mail app on top of the store is [MAIL.md](MAIL.md).

IMAP is the protocol a mail client such as Apple Mail, Thunderbird or a phone uses to read and file mail on a server. Dovecot is a widely used open-source IMAP server. It runs in its own container, only on a server that hosts its own mail (the `mail` Compose profile). Beside it runs Postfix, which sends and receives mail and hands each message that arrives to the API ([MAIL.md § Mail only arrives from the local MTA](MAIL.md#mail-only-arrives-from-the-local-mta)).

Maildir is the format the two share on disk. Each message is one file, and its flags, such as read or starred, are letters at the end of its filename. A folder is a directory with three subdirectories: a message is written to `tmp/`, renamed into `new/` once it is complete, and moved to `cur/` once a mail program has picked it up. So nobody ever reads half a message, and a flag change is a rename. Maildir++ is the variant Dovecot uses: the inbox is the root, and every other folder is a dot directory inside it. A mailbox's tree is `eigen.mail/Maildir/` in the home folder of its person or team, with `mail.db` beside it in `eigen.mail/`.

The sections go from the files up: how a message is written and named, how folders are laid out and named, how a read and a sync use the index and when a message counts as new, the watchers, and what belongs to Dovecot, down to the password check, a team mailbox's login and the kick that ends open sessions once a password stops working. That check is the one CalDAV, CardDAV and WebDAV share too. Four things in them surprise people:

- Eigen and Dovecot both move a message from `new/` to `cur/`, and whoever loses that race just skips the file ([§ Eigen and Dovecot both move new/ to cur/](#eigen-and-dovecot-both-move-new-to-cur)).
- Only the API's own delivery is new mail: a file anything else puts in `new/`, such as an unread message an IMAP client moves, announces none ([§ Only a delivered message is new mail](#only-a-delivered-message-is-new-mail)).
- Only the six standard folders have a watcher, the `fs.watch` that syncs a folder as soon as its files change, so another folder catches up only when it is opened or listed. The watchers start with the home's first event stream or mail listing and stay until the home closes ([§ Only the six standard folders have a watcher](#only-the-six-standard-folders-have-a-watcher)).
- The exit code of Dovecot's login helper decides whether a mail client asks for the password again or retries later ([§ Dovecot asks the API whether a password is right](#dovecot-asks-the-api-whether-a-password-is-right)).

## The files are the truth because Dovecot writes them too

Dovecot moves, renames and deletes messages behind the API's back, so only a diff of the directories against the index sees its work. That diff, and the watchers that start it, are what mail has and contacts and calendar don't: only the API writes their databases. `mail.db` holds parsed metadata and flags for fast queries, and every row can be rebuilt by scanning the `.eml`s. That holds for a draft too, whose file is its only copy. A client's edit of a draft is a new message under a new id, and what the composer holding the old one then does is in [MAIL.md § A draft's `.eml` is its only copy](MAIL.md#a-drafts-eml-is-its-only-copy).

**The file lands before the index row, always.** A crash between the two leaves the index behind the disk, and the next `reconcileMailbox` repairs it.

**A draft save writes before it deletes.** The new file lands, then the row, then the old file goes, all under `storeLock`, so a save that throws on the way, such as on a staged attachment that is gone, leaves the draft whole. A crash in between leaves two files with one id, which only a draft save can do. The next Drafts sync keeps the newer by modification time and unlinks the other, because the older could otherwise win a later sync over every save after it, or bring back a draft that was deleted or sent. A tie keeps either, which takes a crash and two saves in one clock tick, so at worst the draft loses that last save. Until the next save the row may keep the old subject, preview and size. The byte counter stays right, because it sums the rows.

Every Maildir write fsyncs the staged file and each indexed directory its rename or unlink changes (`lib/core/local-filesystem.ts`). A batch of moves, flag changes or deletes goes 250 messages at a time (`changeFiles`): it renames or unlinks a chunk's files, fsyncs each folder they touched once, the target before the folder a file left, then writes the chunk's rows in one transaction and yields a turn of the event loop before the next chunk. So the index never names a file a crash brought back, and a list read between two chunks finds every row naming a file on disk. A row write that throws stops the batch: the chunks before it still count, with their events, and the messages of that chunk and of the chunks not started come back as failed, with the error only logged. In one piece, rewriting 5,200 rows held the loop for 270 ms at 100k messages, and deleting 10,000 took 363 ms, because each row fires the full-text delete trigger. A file an IMAP client renamed before a sync saw it, such as on setting a flag, is found by its id, so a move, a flag change or a delete still reaches it, and a flag change its file already carries still writes the row and its event. Accepted: a flag change its row already shows touches no file, so when an IMAP client renamed the file back in between, that one message keeps the client's flags until the next sync shows them. Reopen if a mark-read is reported not to stick. A message whose file is gone under every name, or whose folder an IMAP client deleted, loses its row: a delete counts it done, and a move or a flag change skips it. A sync drops such a row too, and the rows of a deleted folder that the batch did not name go at a later listing ([§ A read answers from the index](#a-read-answers-from-the-index)). A move never makes a folder: the rename into a folder deleted halfway through a batch fails those messages, where making its `cur/` would leave a folder without `new/`, `tmp/` or its marker.

A crash or a failed row write inside a chunk leaves up to 250 rows naming the folder their files left. Whichever folder syncs first repairs them: the folder they reached moves the rows, or the folder they left drops them and the folder they reached indexes the files as found. Neither announces new mail, because neither is a delivery ([§ Only a delivered message is new mail](#only-a-delivered-message-is-new-mail)).

A directory fsync the file system refuses (NFS, some FUSE mounts) is logged once, not thrown: the rename already happened, and a delivery answering 500 makes the MTA send a duplicate. `apps/api/src/test/mail/mail-durability.test.ts` pins each write.

The sync parses with `parseEml`, which never sanitizes and returns no body. Only the reader's parse sanitizes ([MAIL.md § Only the reader's parse sanitizes](MAIL.md#only-the-readers-parse-sanitizes)).

## Eigen and Dovecot both move new/ to cur/

A message another program files, such as one an IMAP client appends or moves unread, lands in `new/`. Every sync first moves what is in `new/` into `cur/` with an empty `:2,` flag suffix, and Dovecot does the same when a client opens the folder. There is no mode switch between "Dovecot running" and "standalone": whoever renames second gets ENOENT and skips the file (`moveNewToCur`). So the store behaves the same with Dovecot or without it.

Eigen's own writes skip `new/`. A flag change, a move and a delete rename or unlink in `cur/` directly, and a delivery and a saved draft land in `cur/` with their flags already in the name. None of them takes Dovecot's `dovecot-uidlist.lock`. When both rename one file at once, the losing rename fails and the next sync reads the winner's name. A move gets a new UID in the target folder, as an IMAP MOVE (COPY plus EXPUNGE) would. A team mailbox has several mail apps and the web app writing at once, so the race comes more often there, and the trade still holds, since the losing side only syncs again. Each of these writes fsyncs the file and the directories it touches ([§ The files are the truth](#the-files-are-the-truth-because-dovecot-writes-them-too)).

Without Dovecot nothing else sweeps a `tmp/`, so Eigen does: a file a crash stranded there is removed once it is 36 hours old, the age the Maildir spec gives. The sweep reads that age from the file's change time, which every write sets and no writer can choose. The mtime can't tell it, because `deliver` can backdate a staged file to the day its message arrived ([§ A message's received time is its file's mtime](#a-messages-received-time-is-its-files-mtime)).

## A filename carries the id, the size and the flags

```
new/:  {unique},S={size}
cur/:  {unique},S={size}:2,{flags}
       1709234567.M412345P9876Q0.host,S=4523:2,RS
```

`createUniqueMessageId` builds the unique part as `{time}.M{usec}P{pid}Q{seq}.{host}`. That part alone is the message id: `getMailIDfromFileName` cuts the name at the first `,` or `:`. So a flag change, which renames the file, never changes the id the index and the API use.

A draft save adds a field of its own, `{unique},M={stamp},S={size}:2,DS`, with a fresh stamp each time. Dovecot keys a UID on the name before the `:`. Without the stamp, an edit that keeps the byte size keeps the name, and Dovecot serves new bytes under the UID a client already cached. With it, every save is a new message to IMAP, as a save that changes the size always was, and the id stays. The stamp is a UUID, not a time, because the save removes the old file by name, and two saves of one size in one millisecond would then remove the file just written. So there is no case where the new file has the old name.

## Flags live in the filename and the index mirrors four

The letters after `:2,` are the truth. The index mirrors `S` (`isRead`), `R` (`isReplied`), `F` (`isFlagged`, the star in the UI) and `D` (`isDraft`) for queries. `T` (trashed) and `P` (passed) are parsed and kept in the name, but not indexed. The letters stay ASCII-sorted, as the spec asks.

Dovecot appends lowercase letters for IMAP keywords and maps them in its `dovecot-keywords` file. `filenameWithFlags` keeps those letters when Eigen changes a standard flag, so Eigen never strips a keyword a client set.

## The Maildir root is the inbox and a folder is a dot directory

```
eigen.mail/Maildir/        INBOX: cur/ new/ tmp/
  .Sent/                   cur/ new/ tmp/, plus the maildirfolder marker
  .Drafts/ .Trash/ .Junk/ .Archive/
  .Projects/               a folder the web app or an IMAP client made
  .Clients.Acme/           nesting is the `.` delimiter, not a nested directory
```

Each time a Home with a mailbox opens, Eigen makes whichever of the standard six (`STANDARD_MAILBOXES`) has no `cur/`, since Dovecot makes a folder only once a mail app uses it, and a mail app can delete one. Any other folder is made in the web app ([MAIL.md](MAIL.md#the-web-app-makes-renames-and-deletes-folders-the-way-a-mail-app-does)) or by Dovecot, which makes one for any client that asks, and Eigen lists it under the name Dovecot gave it. A message sits in exactly one folder. Folder membership is the only organization mail has, and there are no labels.

Accepted: a mailbox whose first use is a mail app gets no welcome mail, since that mail goes only into a Maildir Eigen makes itself and Dovecot made this one. Reopen if new people ask where it is.

## A mailbox name is refused only for what breaks a path

`maildirFolder` (`apps/api/src/lib/mail/mailutils.ts`) maps `INBOX` to the root and any other name to `.{name}`, and the seed script and the mail tests call it rather than copy the layout. It joins a `/`-delimited name with `.`, so `Clients/Acme` and `Clients.Acme` are one directory. `isValidMailboxPath` splits a name on both delimiters and refuses a segment that is empty, over 200 characters, holds a control character, or starts or ends with a space. Splitting on both leaves no way to spell `..`. It refuses nothing else, because Dovecot writes non-ASCII names in modified UTF-7 (`Ärger` is `.&AMQ-rger`), and those are ordinary folders ([MAIL.md § A mailbox name is a folder name](MAIL.md#a-mailbox-name-is-a-folder-name-not-an-id)).

Dovecot 2.3.19, in our image on Debian bookworm, accepts `* % # \ " & | ? :` and spaces in a name, and refuses a leading `~` and control characters. So a name the web app makes is refused for those two as well (`mailboxNameProblem`), and a folder Eigen makes is always one a mail app sees ([MAIL.md](MAIL.md#a-folders-name-is-written-as-a-mail-app-writes-it)). Probe 54 of `docker/test-mail-hardening.sh` proves it against the image: a new connection lists and subscribes a folder the web app makes, renames or deletes, subfolders included, and a connection open all along lists the change after its next `NOOP`.

`canonicalMailbox` folds every spelling of a standard name onto one and passes any other name through ([MAIL.md § The inbox is INBOX, and only URLs lowercase it](MAIL.md#the-inbox-is-inbox-and-only-urls-lowercase-it)). So a folder's own spelling is the one Eigen addresses it by. On a case-sensitive file system this has a limit: a folder whose name differs from a standard one only in case (`.archive` beside `.Archive`) is neither listed nor addressable, because every spelling of it lands on the standard one ([ROADMAP-POST-1.md](ROADMAP-POST-1.md)).

## A read answers from the index

`mailboxesList` returns the standard six first, then every other `.Folder` sorted by name, each with `total` and `unread` from the index. It skips a directory whose name fails validation: Dovecot accepts names this store can't address, and one of them must not break the listing. That folder stays reachable over IMAP, and a mailbox download lists every dot directory itself, so it goes in the zip too ([MAIL.md](MAIL.md#a-mailbox-downloads-as-a-zip-of-its-files)). It also skips a directory that canonicalizes onto a standard mailbox (`.archive`, `.INBOX`), since that is the standard mailbox under another spelling.

For each folder without a live watcher, a listing starts a background reconcile, at most once a minute per folder, and the sync's SSE events carry the counts. A listing never waits for it. The throttle exists because every burst of mail SSE events re-lists the mailboxes, and each reconcile takes the lock user mutations need.

That includes a folder an IMAP client deleted, which only the index still names (`MailDB.indexedMailboxes`): its sync finds no files and drops its rows, so search and the storage count lose its messages. Those syncs queue after the ones of the folders on disk, so a renamed folder takes its rows along as a move before its old name is synced. Accepted: the rows under the name of a deleted or renamed folder stay until somebody lists the mailboxes a minute or more after its last sync, so until Mail is opened a search in another app finds messages that won't open, and the storage count is too high. A custom folder's rows come from a listing or an open too, so an account used only over IMAP has none to go stale. Reopen if such a count refuses somebody's upload.

`listMessages` waits for the sync only while the mailbox has no rows, so a first open shows content, or holds a row without a received time, so the first list after the upgrade is in order ([§ A message's received time is its file's mtime](#a-messages-received-time-is-its-files-mtime)). Otherwise it answers from the index at once ([MAIL.md § The list pages by keyset](MAIL.md#the-list-pages-by-keyset-and-patches-every-change)). It syncs in the background only a folder without a live watcher, and only for the first page: the client patches its lists from the events and refetches one only to heal a race or a failed change, once the changes go quiet, and at 100k messages each sync holds the event loop for some 130 ms, reading every row of the folder and comparing it with the folder's file names. A watched folder is already synced by its watcher, and a later page needs no sync the first page started.

## Every file is staged in tmp/ first

Every message Eigen writes is staged in `tmp/`, fsynced and renamed into `cur/` with its flags in the name, and its row is written under `storeLock` before the lock lets anything else run. `append` serves every message that is not a draft: a delivery from Postfix (`POST /mail/deliver/:to`), an import and the welcome mail. Its caller hands it the one parse of the bytes, the same one a delivery reads its spam verdict and its invitation from, so a message is parsed once on its way in. `saveDraft` stages the same way with `D` and `S` set. A send moves that draft to Sent and clears `D` in one rename. A delivery whose bytes don't parse is kept for IMAP clients without a row, which is what a sync makes of such a file too. An import refuses such bytes with a 400 (`Mail.messageImport`), so the person who picked the file hears it is no email.

Accepted: a delivery skips `new/`, so an IMAP client never sees it flagged `\Recent`. Mail clients sort and notify by UID and `\Seen`, and filing into `new/` would leave the file to a sync that parses it a second time. Reopen if a client is found that relies on `\Recent`.

## A message's received time is its file's mtime

Dovecot serves a Maildir file's mtime as the message's IMAP INTERNALDATE, the arrival time a mail client sorts by. So the index stores that mtime as `receivedAt`, and the web list sorts by it too ([MAIL.md § The list sorts by when a message arrived](MAIL.md#the-list-sorts-by-when-a-message-arrived-not-by-its-date-header)). The file stays the truth: a rename, which is every flag change, move and `new/` to `cur/`, keeps the mtime, a rebuilt index reads it back with its stat, and a backup's tar and its restore keep it (`lib/backup/archive.ts`, `lib/backup/snapshot-home.ts`).

`append` can backdate a file: `deliver` sets the mtime on the file in `tmp/`, before the rename into `cur/`, so no sync ever sees it at the time of the write. An import and the demo seeder use it ([MAIL.md § The list sorts by when a message arrived](MAIL.md#the-list-sorts-by-when-a-message-arrived-not-by-its-date-header)).

A row from before mail.db v7 has `receivedAt` 0. The next sync of its mailbox stats its file and fills it in, with no re-parse (`MailDB.setReceivedAt`). v7 also recreates the `emails_au` trigger as `AFTER UPDATE OF` the indexed text columns, so that backfill and every flag change re-tokenise nothing in the full-text index.

Accepted: a custom folder nobody has opened or listed since the upgrade dates its messages 1970 in a search across folders until its first sync. Opening the mailbox list syncs it within a minute, and a full backfill at migration would stat every file of every home on the first open. Reopen if users search old folders before the sidebar ever lists them.

## A sync diffs cur/ against the index

`reconcileMailbox` moves `new/` into `cur/`, maps every file in `cur/` by message id, and diffs that map against the mailbox's index rows. It reports each difference through `MailStoreEvents`, which the `Mail` domain class turns into SSE events and notifications.

| On disk | In the index | The sync |
|---|---|---|
| yes | no | parses and inserts it, then reports `received` |
| yes | in another mailbox | parses it and moves the row here, then reports `moved` |
| under another filename | yes | re-reads the flags from the name, reports `flagsChanged` |
| no | yes | deletes the row, reports `deleted` |

New files go in chunks of 250: one upsert transaction and one burst of events per chunk. Row-by-row inserts would be most of the time a cold 100k-message sync takes. Renamed and deleted rows go in chunks of 250 too, with a turn of the event loop between, so a folder an IMAP client emptied never holds the loop. The `Mail` domain gets each chunk's events together, so it asks once per chunk whether the inbox still holds unread mail before it marks the new-mail notification read, and asks with an existence probe (`MailDB.hasEmails`), not a count. An IMAP client marking 10,000 messages read then costs 40 probes, under 5 ms at 100k messages, where a count per message took 4.2 s. A file that fails to parse is logged and skipped, so one bad `.eml` can't drop the rest of its chunk.

A sync runs on a watcher event and on reads of a folder without a live watcher on both `cur/` and `new/`: a custom folder, or a standard folder whose watcher is not attached yet or was dropped. One mechanism syncs each folder, so a read of a watched folder starts no second pass; the watcher's change arrives late on macOS under load, which is eventual, and a change whose event is dropped waits for a later pass ([§ A watcher event diffs the folder only when the index disagrees](#a-watcher-event-diffs-the-folder-only-when-the-index-disagrees)). A sync requested while one runs for that mailbox joins it (`reconcilingMailboxes`) and asks for one more pass, because the running pass may have read the folder before the change the caller wants seen. So a sync settles only after a pass that started after it was requested, or with the error of the pass that threw. The request is taken when a pass gets the lock, so joining a pass that still waits for the lock costs nothing. Syncs run under `storeLock`, which every mutation also holds around its file-and-row pair: a sync between a move's rename and its row update would see the message as deleted.

A folder that is gone has no files, but one that can't be read, such as on EACCES or a network mount that fails, throws and keeps its rows (`readCur`).

Accepted: a message that Dovecot moves while Eigen changes its flags can end up in both folders. Dovecot links the file into the new folder and then unlinks the old name, and a rename by Eigen in between leaves the old file under a name Dovecot doesn't know. The user sees a duplicate and loses nothing. Reopen if people report doubled messages.

## A read of every row has an index that holds all it reads

Each index row carries its message's whole plain text for search ([SEARCH.md](SEARCH.md#mail-matches-the-whole-body-a-draft-only-its-preview)), so a read that walks a whole folder or the whole index pages through every body, unless an index holds every column it reads. Three reads walk that far: the folder's rows a sync diffs (`listReconcileRows`), the byte sum that seeds the mail usage counter at every Home open ([QUOTA.md](QUOTA.md)), and the folder names a mailbox listing reads to find the deleted ones (`indexedMailboxes`), which a mailbox index covers, in a few milliseconds at 100k messages. Since mail.db v8 the first two have covering indexes of their own, `idx_emails_reconcile` and `idx_emails_size`. At 100k messages that took the sync's read from 265 to 10 ms and the sum from 410 to 3 ms. A column added to the first two leaves its index and pages through the bodies again, and the third must stay on a mailbox index, so `mail-schema.test.ts` pins all three query plans. v8 also drops `idx_emails_mailbox`, since every read by mailbox finds it as the prefix of `idx_emails_mailbox_isRead`, `idx_emails_mailbox_receivedAt` or `idx_emails_reconcile`. v8 builds the two at the Home's first open after the update: about 1 s at 100k messages with the file in the page cache, about 10 s from a cold disk.

Accepted: a Home whose mail is not hosted never opens its index, so a `mail.db` left from when it was keeps its old version, and `readMailIndexSize` sums it by reading every row. That takes a server that turned mail off, or a user moved off its mail domain, with mail kept from before. Reopen if that sum shows up in a Home's open time.

## A watcher event diffs the folder only when the index disagrees

At 100k messages a pass holds the event loop for over 100 ms: it reads `cur/` and every row of the folder and compares the two. Every write Eigen makes wakes the folder's watcher too, so a pass per event would make every mark-read and every arrival cost that. So a watcher passes the name of the file it saw, and the pass that collects those names (`pendingSyncs`) first checks each against the index under `storeLock` (`indexAgrees`). A file in `cur/` agrees when the row of its id is in this mailbox under exactly that name, which carries the flags. A file gone from `cur/` agrees when no row here names it, and a name in `new/` only when it is gone, moved on into `cur/`. A name whose stat fails for any other reason disagrees. When every name agrees the pass ends there, and otherwise it diffs the whole folder.

Eigen's own writes always agree, because each holds the lock until its row is written and the check waits for the lock. A change by an IMAP client never does: a new file has no row, a flag change renames a file to a name no row has, and an expunge leaves a row naming a file that is gone. An event without a name, more names than one chunk of 250, and every request that is not a watcher's diff the whole folder.

Accepted: a change whose watcher event the system drops stays out of the index until a later pass over the folder: the reconcile a folder gets when its watcher attaches, a read of the folder while it has no watcher, or a later event that disagrees. Eigen's own next write to the folder starts no pass, so it heals nothing. macOS drops an event queued while its FSEvents stream is rebuilt, and Linux's inotify drops the tail of a burst that overflows its queue (`IN_Q_OVERFLOW`, at `max_queued_events`, 16384 by default), such as a bulk IMAP move or expunge, an overflow Bun is not known to report. Measured on macOS while a folder delete moved 52,000 files into Trash with a delivery every 200 ms: most deliveries got no event, the rest came seconds late, and the last one stayed unlisted for over a minute, until a later delivery's pass picked it up. Under such a burst Bun also names the watched `new/` or `cur/` itself instead of the file, which the watcher takes for a whole pass. Reopen if a client's change is seen to stay missing in a watched folder on Linux.

## Only a delivered message is new mail

Every real delivery reaches the store through the API: Postfix posts it to `/mail/deliver/:to`, and `Mail.mailboxDeliver` appends it as an arrival. `append` writes the row and reports it `received` as new mail in the same step under the lock, so no sync can reach the file first. Every file a sync finds, in `new/` or `cur/`, is indexed without a notification: a file another program dropped, and a message an IMAP client moved, copied or appended, which Dovecot files in `new/` when it is unread, sometimes under a new name. An import and the welcome mail are appended without that mark.

A file whose id has a row in another mailbox moved, and the `Mail` domain sends the `mail:moved` a move in Eigen sends. `mail-sync.test.ts` and `mail-custom-mailboxes.test.ts` pin both sides.

Accepted: a delivery the API stops between its file and its row is announced by nothing, since the next sync finds a file like any other. Postfix retries a delivery the API did not answer, so the message then lands twice, once announced. Reopen if users miss new mail after a restart.

## Only the six standard folders have a watcher

`watch` puts `fs.watch` on `cur/` and `new/` of the standard six: twelve handles per home, whatever the folder count. A watcher per folder does not scale. A tree with hundreds of IMAP folders would cost hundreds of handles per home, against a per-user inotify limit that every home on the host shares.

Loading a home attaches none. The watchers start when the home gets its first event stream, so when the user has any Eigen app open, and `mailboxesList` makes sure of them too. They stay until the home closes, after the last tab too. A team's Home has no event stream, since nobody signs in to Eigen as a team, so `mailboxesList` alone starts its watchers.

Accepted: nothing holds a team's Home open while a member has its mailbox on screen. After 30 minutes without a request it closes, and a change another member makes in a mail app then shows at the next click instead of live. Reopen if teams notice. A home the relay opens for a notification or a share has no stream and costs nothing, which matters on macOS: each `fs.watch` blocks the event loop for longer the more the process already watches, because Bun rebuilds one FSEvents stream over every watched path. A folder that gets a watcher reconciles once, for what an IMAP client changed while nobody watched; that is also what clears the new-mail notification for mail the user read on their phone.

A folder outside the six reconciles when it is opened, and when a listing's once-a-minute reconcile comes due. So a message an IMAP client files into `Projects` shows up on a later listing (the sidebar refetches on its stale time and on every mail SSE event) or on open, not within milliseconds of the write.

Bun attaches each `fs.watch` synchronously. On macOS the twelve Maildir watchers can block the event loop for 0.2 to 9 s when a Home gets its first event stream or mailbox list under load, whatever the folders hold, and closing them at shutdown blocks it for seconds too. On Linux they cost about 1 ms, and some 70 ms when the inbox's `cur/` holds 55,000 messages, since the cost there grows with the folder's files. The `[loop] lag=` line names it when it happens ([SELF-HOSTING.md](SELF-HOSTING.md)).

## A watcher checks that its directory is still the same one

inotify reports the removal of a watched directory as a plain event, and the handle then goes dead without an error. So every watcher event stats its directory and compares the inode and birth time with those read at attach. The inode alone is not enough: Linux hands a removed directory's inode number to the next directory created.

A directory recreated by then is re-attached and reconciled at once, in a fresh pass after any sync already running. A directory still gone closes the watcher, and so does a watcher `error`. A standard folder, or its `cur/` or `new/`, missing then or when the watchers start gets its watcher from the next `mailboxesList` or event stream once the directory exists. Until then it still reconciles when opened. A listing during teardown attaches nothing. `unwatch` closes every watcher and waits for in-flight syncs when `Mail` destructs, since a running sync would otherwise reach a closed database.

On macOS, Bun keeps every watched path of the process in one FSEvents stream and rebuilds it each time a watcher opens or closes. Under load the system delivers an event 3 to 10 s late, and an event still queued when the stream is rebuilt can be dropped, or handed to another watcher. Linux's inotify delivers within milliseconds on the same machine, and drops only what overflows its queue. So a test that needs a live watcher waits for the SSE event an open tab hears, and files a fresh message every half second until the tab hears it (`fileUntilHeard` in `mail-test-helpers.ts`). A test of the sync itself uses a user whose mailboxes nobody lists and who has no tab open, so opening a folder (`listMessages`) starts its sync ([§ A read answers from the index](#a-read-answers-from-the-index)).

On macOS, `rmSync` of a watched folder usually fires no event and no `error`, so no sync runs. Its old watchers stay in `watchers`, so a listing takes the folder for watched: it attaches nothing and starts none of the syncs that drop a deleted folder's rows. FSEvents watches by path, so those watchers fire again once a folder is recreated at the path, and the identity check then re-attaches and reconciles it. Accepted: on macOS a removed watched folder keeps its rows in the index and sends no `MAIL_DELETED`. Eigen's servers run Linux, where inotify reports the removal and the sync it starts drops the rows. Reopen if Eigen is served from macOS.

## Eigen touches Dovecot's files only to change a folder

| File | Owner | Eigen |
|---|---|---|
| `dovecot-uidlist` | Dovecot | Never touches it, but a folder delete removes it with the folder. Deleting it on its own makes every IMAP client re-download the mailbox. |
| `dovecot-keywords` | Dovecot | Never touches it, but a folder delete removes it with the folder. It maps the lowercase flag letters to keyword names. |
| `dovecot.index*` | Dovecot | Ignores them, but a folder delete removes them with the folder. Dovecot rebuilds them if deleted. |
| `subscriptions` | Dovecot | The one Eigen writes: it adds a folder it makes, renames one it renames and removes one it deletes, subfolders included, so a mail app that lists only subscribed folders, as Thunderbird does, shows them. Dovecot's format: a `V`, a tab and `2`, then a blank line, then one name per line, in modified UTF-7 as on disk, with a tab between the parts of a nested name. Dovecot's dotlock: the new contents are written into `subscriptions.lock`, created exclusively, which is then renamed over the file. A lock nobody changed for 30 seconds is broken, as Dovecot breaks it, so a crash never blocks a change for good. `auto = subscribe` in `dovecot.conf` subscribes every mail app to the standard folders. |
| `maildirfolder` | Eigen | An empty marker in each subfolder, which Maildir++ requires. |
| `mail.db` | Eigen | Dovecot ignores it. |

A sync reads only `cur/` and `new/`, and skips names that start with `.`. A listing reads only directories that start with `.`. So no Dovecot file reaches the index.

## Dovecot's config makes its folders Eigen's folders

`docker/dovecot/dovecot.conf` carries the compatibility in three settings. The login helper hands Dovecot the mailbox's `eigen.mail/Maildir` as the mail location, under `home/<id>` for a person and `team/<id>` for a team, as the API names it in its answer. The inbox namespace uses `separator = .`, so Dovecot's folder hierarchy is the on-disk `.Folder` layout. And one `mailbox` block per standard folder sets `auto = subscribe` and its `special_use` flag, so clients label the six the way Eigen does.

IMAP workers run as `vmail`, uid 1000, which owns the Maildirs in the API container. The rest of the file is TLS-only login, the `checkpassword` passdb, the auth listener Postfix uses for submission logins, and doveadm's HTTP listener, which the API ends sessions through. Two limits are raised for team mailboxes, whose members all log in as one address: Dovecot's default of 10 connections per user and IP would cut off an office with a few desktop mail apps, and one process per login caps the whole server at 100 connections. The file's comments give each reason.

How an operator turns mail on (DNS records, ports, certificates, fail2ban) is in the help center: [host your mail](../apps/index/src/data/support/self-hosting/host-your-mail.md) and [behind your web server](../apps/index/src/data/support/self-hosting/behind-your-web-server.md). Running the whole stack locally: [CONTRIBUTING.md § Eigen in Docker](CONTRIBUTING.md#eigen-in-docker).

## Dovecot asks the API whether a password is right

Dovecot's passdb runs `docker/dovecot/eigen-checkpassword`, which posts to `/internal/auth/verify`. That route is localhost-only ([MAIL.md § Mail only arrives from the local MTA](MAIL.md#mail-only-arrives-from-the-local-mta)) and calls `verifyMailLogin` (`apps/api/src/lib/auth/protocol-auth.ts`), where the login names the mailbox and the password proves that this person may open it. For a person's address that is `verifyProtocolAuth`, the check CalDAV, CardDAV and WebDAV share, and only an app password passes it. The account password never does, with or without 2FA: these protocols can't ask for a second factor, so a guessed or phished password would open a person's mail, calendar and files past their 2FA. A guest's address is treated as unknown. An unknown address, a guest and an account password all get the 401 a wrong password gets and count as a failure, and the password is looked up before the address counts for anything, so neither the answer nor its time tells them apart. Only a value shaped like an app password, `APP_PASSWORD_LENGTH` ASCII letters (`apps/api/src/lib/auth/auth.ts`), is looked up as one, because Better Auth logs every missed lookup as an error. Postfix submission logins take the same path through Dovecot's auth listener. A check creates no session, because a client signs in on every login or request. So `lastLoginAt` is the last browser sign-in, never a protocol poll.

**An app password is checked in full every time.** It goes through better-auth's `verifyApiKey` on every login and every DAV request, so its rules (on or off, expiry, quota, Last used) stay better-auth's alone, at the cost of the row writes that check makes. The check is one indexed lookup of a fast hash, which a random key of this length allows, so nothing is remembered between requests.

**A full failure count never blocks a good app password.** Ten failures for an address or fifty from an IP within 15 minutes answer 429 (`protocol-rate-limit.ts`), but a valid app password is accepted before either count is read. So at the API a flood of guesses, or an old phone that keeps retrying, locks nobody out, and all the limit does is answer a flood with 429, keep it out of the security log and count it for `GET /metrics`. fail2ban, where an operator installed it (`docker/fail2ban/`), still bans an IP that keeps failing, good app passwords from it included. A good sign-in clears neither count, or an app that polls would keep clearing what a guesser runs up.

**An account with no mailbox on this server gets a 403 after the password check.** Only Dovecot calls the route, for IMAP and for SMTP submission, so after `verifyProtocolAuth` `verifyMailLogin` asks `requireMailbox`: a member on a sign-in provider's domain that is not the mail domain has the right password but no Maildir ([SSO.md](SSO.md#an-account-the-server-does-not-host-gets-no-mail)). CalDAV, CardDAV and WebDAV call `verifyProtocolAuth` themselves and never this route, so they are unaffected. The script exits 1 on the 403, as on a wrong password, so Dovecot logs an auth failure: a phone that keeps retrying a refused login can trip the fail2ban jail in `docker/fail2ban/` like any failed login.

**The exit code tells a wrong password from a broken server.** A 401, 403 or 429 exits 1, Dovecot's "auth failed": the client gets `535` and asks for the password. A connection failure or any other status exits 111, "temporary failure": Postfix answers `454 4.7.0` and clients retry. A 200 with no `email` or no mailbox folder in `home` is 111 too, because an answer the script can't read is a broken API, and never an open door. That is why the script reads the HTTP status instead of using `curl -f`, which exits the same way for a 401 as for a 500. A refused password mapped to 111 would also lose failures: Dovecot re-runs or drops the helper, so some attempts would never reach the failure limiter.

Accepted: a users database that can't be written, such as on a full disk, reads as a wrong password. better-auth's `verifyApiKey` writes the key's row on each check and answers an error there as an invalid key, so the API says 401 and the script exits 1. Telling the two apart means rebuilding that check. Reopen if mail apps ask for a password while the server is in trouble.

**A home that is being restored or deleted gets no yes.** After a 200 Dovecot opens the Maildir, and creating the inbox creates every missing folder above it. In the middle of a restore's two renames that remakes the home folder, which then blocks the second rename, and after a deletion it brings the deleted user's folder back. So the route asks `refuseShutHome` (`apps/api/src/lib/home/get-home.ts`) once the password is right: a restore answers 503 and a deletion 404, which the script exits 111 on, and the client retries. A restore also ends the owner's open sessions once it refuses new ones, since a session left open would act on the old Maildir's UIDs ([BACKUP.md § A restore disconnects the owner's mail apps before the swap](BACKUP.md#a-restore-disconnects-the-owners-mail-apps-before-the-swap)). A wrong password still gets its 401 first, so the client asks for it as it would at any other time.

The script sends the client's address as `ip`, from `TCPREMOTEIP`. Dovecot's `IP` variable is the local address, so using it would key the limiter on the server. For a submission login the client is the SMTP client, which Postfix hands to Dovecot as `rip`. The variable is unset for internal sessions such as `doveadm`, and then the field is left out. Accepted: where Docker's port publishing hides the source behind the bridge gateway, every client of that port shares one IP count. A good app password passes before the count, so nobody is locked out, but while one client keeps it full, the others' refused sign-ins stay out of the security log. Reopen if an admin misses them.

## A team mailbox opens with a member's own app password

A mail app signs in to a team mailbox with the team's address and one of the member's own app passwords, so the server knows which member it is. `verifyMailLogin` asks who made the app password and lets them in while they are a member, not a guest and not deactivated. Every member then logs in to Dovecot as the same address, and Postfix lets that login send as the team, from its main address and its aliases ([MAIL.md](MAIL.md#submission-is-held-to-the-logins-own-address)), with no shared namespace and no ACL plugin.

The right password is checked before the failure counts, as for a person, so nobody locks a team out by guessing. A refused login counts under the team, whatever spelling of the address was typed, and under the IP, and the security log names the team, since nothing says who tried. With hosted mail off, the team's address is refused like an unknown one.

Only the main address opens a team mailbox, since its sessions go by that address. An alias ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#a-teams-aliases-are-marked-rows-of-the-same-table)) is no login, only a sender the team's login may use: it falls through to a person's login, which finds no account, and its failures count under that alias in its clean spelling (`recordProtocolAuthFailure`), never under the team.

Accepted: an app password that expires keeps the sessions it opened, on a person's mailbox and a team's alike, until the mail app reconnects, since Dovecot asks only at login and nothing runs at the moment of expiry. Reopen if an expiry must end a session.

## A sign-out ends the open IMAP sessions

Dovecot checks a password only at login, so a mail client on IDLE would keep reading after its password stopped working. So the code that ends access calls `kickImap` (`apps/api/src/lib/mail/dovecot.ts`), which asks Dovecot to disconnect every IMAP session on that person's address and on the address of each team mailbox they are in: `revokeSignIns` (`apps/api/src/lib/auth/sso.ts`), which a password reset runs, as its last step, Admin's Sign out everywhere (`DELETE /settings/user/:userId/sign-ins`) after `deleteSignIns`, `deactivateUser` (`apps/api/src/lib/user/deactivate-user.ts`) after `setUserActive`, which Admin's Deactivate (`PUT /settings/user/:userId/active`) calls and SCIM's POST, PUT, PATCH and DELETE call when they deactivate someone, and better-auth's `hooks.after` in `apps/api/src/lib/auth/auth.ts` once a call succeeds that deletes or turns off an app password. The kick comes after the database change, so a client that reconnects at once meets the new state: one whose app password is gone or turned off is refused, and one whose app password still holds signs straight back in. Space's per-browser sign-out on Signed-in browsers kicks nothing, since a web session is no IMAP login. Deleting a user kicks too, before the home goes ([ORGANISATIONS-AND-TEAMS.md § Deleting a user runs one teardown from every entry point](ORGANISATIONS-AND-TEAMS.md#deleting-a-user-runs-one-teardown-from-every-entry-point)). Changing the password, turning 2FA on or off, Reactivate, and a promotion to admin that sets no password kick nothing, since none of them ends an app password.

A team mailbox has kicks of its own. A member who leaves the team ends its sessions (`afterRemoveTeamMember` in `auth.ts`), and so does deleting the team and restoring its home. Turning the mailbox off, changing it to copies or giving it another address ends the sessions on the old address (`PUT /team/:ownerId/address`).

Accepted: a kick on a team's address disconnects every member's mail app, since they all log in as that address. The others sign in again on their own. Reopen if teams notice it.

The kick is skipped when mail is off (`isMailEnabled`), the API has no key, as in a dev clone without Dovecot, or the address has no mailbox here (`isHostedAddress`), such as that of a guest, whom the inactive-guest sweep deletes daily. A refusal or a Dovecot that is down costs one log line with the owner's id, never the action, as the rspamd calls do ([MAIL.md § A move across the Junk boundary teaches rspamd](MAIL.md#a-move-across-the-junk-boundary-teaches-rspamd)). Most kicks find no session, which doveadm answers with exit code 68, so that counts as done. The login helper names each session by the stored address the API returns, not the login as typed, and the kick's mask is that address. Dovecot lower-cases only ASCII, so a login typed as `JOSÉ@…` for a stored `josé@…` would otherwise make a session the kick misses. Postfix's submission login is that stored address too.

Accepted: a login Dovecot is checking while the kick runs survives it. It takes a login within milliseconds of the change. Reopen if one is seen.

Accepted: an open SMTP submission connection outlives the kick, which ends IMAP sessions only. So someone who was removed from a team, or whose app password was deleted, can go on sending as that address until the connection closes. They can't read mail through it, and mail apps close it soon after a send. Reopen if mail goes out that way.

Accepted: deleting a user kicks their own address before `deleteHomeData` sets the home's deletion mark, and the password and the app passwords go only at the end of the deletion, so a mail app that reconnects in that moment gets a session on a home about to go. It takes a reconnect within milliseconds of the kick, and it reaches only the deleted user's own mail, since the team mailboxes are kicked once the memberships and app passwords are gone. Reopen if the teardown grows a slow step between the kick and the mark.

Accepted: Dovecot reads `*` and `?` in the address as wildcards, and an admin may make an account whose address holds one, which would also disconnect look-alike accounts. They reconnect on their own, so nothing is lost or leaked. Reopen if addresses with wildcards turn up.

## Only doveadm's HTTP API is on the network, behind a key

The kick goes to doveadm's HTTP API on port 8080, which `docker/dovecot/dovecot.conf` opens. No host port publishes it, but the Docker network is not private: other containers and the host reach it. So the key is the only lock, as for rspamd's controller ([MAIL.md § Only rspamd's controller is on the network, behind a password](MAIL.md#only-rspamds-controller-is-on-the-network-behind-a-password)), and `doveadm_allowed_commands = kick` lets it run nothing else. `doveadm_password` stays unset, so HTTP Basic is refused.

The key is `DOVEADM_API_KEY` in `.env.production`. `configure` makes it once and keeps it, so `./eigen setup` writes it, `./eigen update` adds it to a release install that lacks it, and a local build gets it from `./eigen setup`. Compose passes it to Dovecot, and `docker/dovecot/entrypoint.sh` writes it to a file at every start, since Dovecot clears its environment and its config reads only a file. The API reads it from `.env.production` and sends it in an `X-Dovecot-API` header. Without a key Dovecot still starts, with a random key nobody holds and a warning: IMAP and SMTP submission keep working, and the API skips every kick until setup writes the key.

## See also

- [MAIL.md](MAIL.md): the mail app, the send path and the routes over this store
- [CALDAV.md](CALDAV.md), [CARDDAV.md](CARDDAV.md) and [WEBDAV.md](WEBDAV.md): the other protocols on the same app passwords
- The help center's [host your mail](../apps/index/src/data/support/self-hosting/host-your-mail.md): setting up Dovecot and Postfix on a server
