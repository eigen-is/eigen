# Databases

> **TLDR:** Every Eigen database is SQLite through Drizzle, opened by `ManagedDatabase` (`apps/api/src/lib/core/managed-database.ts`), which owns versioned migrations, WAL mode, a bounded cache of prepared statements, dirty tracking, the sync tick and the snapshot trigger. Each domain keeps its schema and migrations in its own `db-config.ts` (`comments.db` in `lib/chat/comment-db-config.ts`). There are three kinds: server databases in `data/server/`, a Home's local databases, and container databases that live in Drive and sync through their mount. Not obvious from the code: an open refuses a schema newer than the binary, a migration that turns an address into an account gets the accounts from the update pass and refuses without them, every database names its durability class, `synchronous` NORMAL or FULL, because the SQLite builds default differently, the `-wal` and `-shm` files are SQLite's to remove, and an instance lock keeps a second API off a data folder.

Eigen has no central database of user content. Each user and team has a Home, its own data folder ([STORAGE.md](STORAGE.md#every-owners-data-lives-under-one-folder)), with small databases of its own: one per mount for the Drive tree, plus one for each domain it serves, such as mail, contacts and calendar. Each collab document and chat carries its databases inside its container, the Drive folder that is the document ([COLLAB.md](COLLAB.md)), so they go along when the document is copied or backed up. No database mixes two owners' content, and that keeps a Home movable ([SCALABILITY.md](SCALABILITY.md)) and a document portable. Read this doc before you add a table, a migration or a database.

## Databases come in three kinds

| Kind | Files | Opened by | Leaves the disk |
|---|---|---|---|
| Server | `users3.db` (better-auth), `eigen.db` (the [share registry](ACL.md#share-registry)), `waitlist.db`, all in `data/server/` (`SERVER_DATABASES`, `apps/api/src/lib/config/paths.ts`) | Once per process: `users3.db` as `auth.ts` loads, the others through `createAsyncSingleton` (`apps/api/src/utils/singleton.ts`) | Only in a backup ([BACKUP.md](BACKUP.md)) |
| Home | `mounts/shared.db`, each mount's `metadata.db`, and the mail, contacts, calendar and notification databases (`PATHS`, `apps/api/src/lib/config/paths.ts`) | `Home.getLocalDatabase(config, relativePath)`, once per path | Only in a backup |
| Container | A collab document's or chat's `data.db` and a collab document's `comments.db`, stored as Drive files keyed by their `pathId` | `Mount.withDatabase` for a reader, `holdDatabase` for an open collab document, one slot per `pathId` | Through the mount, queued on `s3` ([SYNC.md](SYNC.md)), and in a backup |

A container database lives in its container folder:

```
test.eigendoc/          (pathId: abc123)
├── data.db             (pathId: xyz789, stored via storage backend)
└── comments.db         (pathId: def456, comment index)
```

On every backend the open copies the stored object to a working copy in the mount's `tmp/` folder, and the database works on that copy. Each sync writes the copy back whole: `s3` queues a frozen copy of it ([SYNC.md](SYNC.md)), and `local` and `local-key` write it through a side file and a rename ([STORAGE.md](STORAGE.md#a-local-write-lands-whole-by-a-rename-out-of-tmp)). So a stored object is always a whole database, on a local mount at most one sync behind, and the server never opens it with SQLite where it is stored: no `-wal` sits beside it, and an open reads its bytes alone. A crash leaves the newest bytes in `tmp/`, which the next open adopts ([SYNC.md](SYNC.md#a-crash-temp-is-adopted-and-re-synced)).

drizzle's bun-sqlite driver types `.run()` as void, so a write that must count the rows it matched uses `.returning().all()`.

`users3.db` is the one database `ManagedDatabase` does not open. `auth.ts` opens one connection to it as it loads, with the pragmas of every other open, and better-auth and Eigen's own queries (`getAuthDrizzleDb`) share it: better-auth's adapter holds no transaction across an await on SQLite, so a second connection would only add lock waits. Setup clears the accounts through it too. `foreign_keys` stays off there, because `authDeleteUserReferences` deletes the rows better-auth leaves behind itself. There are no versioned migrations: `ensureAuthSchemaColumns` (`apps/api/src/lib/auth/auth-schema-columns.ts`) adds any missing column at boot. It also makes the tables that came after setup's DDL, such as `former_member` and `sso_provider`, whose `domain` is unique, and setup calls it too, so a fresh install has them. A column for such a table goes into its `CREATE TABLE` there and into an `ALTER TABLE` there for a running server. better-auth refuses to boot when `apps/api/auth-schema.ts` misses a plugin's column, so a column a better-auth plugin adds lands in three places at once: `auth-schema.ts`, the DDL in `apps/api/src/lib/setup/setup.ts` and `ensureAuthSchemaColumns`.

`ensureAuthSchemaColumns` also makes an index on every column a hot read looks rows up by, `LOOKUP_INDEXES`, because better-auth's schema declares none: an app password by its hash on every DAV request, a user's memberships on every collab frame and keepalive, a user's password, sessions and app passwords, a team's members and a sign-in code. The membership read took 1,952 µs at 20,000 users with a full scan, and 58 µs with the index. An existing server builds the indexes at its first start, in about 70 ms at 10,000 users, and switches the file to WAL in the same open. One index holds a rule instead: a partial unique index on `mail_address` lets each team have one unmarked row, its main address ([ORGANISATIONS-AND-TEAMS.md](ORGANISATIONS-AND-TEAMS.md#a-teams-aliases-are-marked-rows-of-the-same-table)).

## A connection keeps its 32 most recent statements

Drizzle prepares a statement for every query, and a prepare and its finalize cost more than most of Eigen's queries. A select of one path by id took 13.8 µs as prepare, run and finalize, and 4.5 µs on a kept statement, or 46 µs against 35 µs through Drizzle. So the handle `ManagedDatabase` gives Drizzle (`withStatementCache`) keeps each connection's statements by their SQL text, the least recently used going first, up to `STATEMENTS_PER_CONNECTION`, 32.

The cap bounds the server's memory, not one connection's. A kept statement of Drizzle's on `metadata.db` holds about 14 KB, as a select names every column, and a loaded Home holds several connections until it closes. An `IN (...)` list or a multi-row insert makes new SQL for every length, so a long-lived connection fills to the cap. Over the mount, drive-bulk, calendar and mail test files a connection ran at most 47 distinct statements (a mount's `metadata.db`), and 38 on `calendar.db`; the others stayed under 23. A cap of 32 kept the hit rate within 0.2 points of 64 in every file (97.5% against 97.7% on the mount file), while 24 lost up to 2 points and 16 up to 41. At 64 nearly every miss was a statement's first use, and `IN` lists were under a tenth of the misses.

Bun's own cache (`Database.query`, 20 per connection) does not serve: it drops an evicted statement and clears itself at close without finalizing, so the strict close would meet statements left to GC again.

A statement leaves the cache finalized, at eviction and at close before the strict close: SQLite refuses a strict close while a statement lives, and one left to GC can keep its handle after its wrapper is collected, so a close would fail now and then. Drizzle runs a statement to its end at once and never holds one, so a kept statement is never mid-step when its SQL comes again. SQLite prepares a kept statement again after a schema change, and Bun picks up the new columns. `apps/api/src/test/core/managed-database.test.ts` pins that, a failed run and a `VACUUM INTO`. Migrations run on the raw handle before the cache exists, and `users3.db`, which `ManagedDatabase` does not open, keeps no statements.

## A migration runs in its own transaction

`__schema_version` holds the version stamp. Each pending migration runs between `BEGIN` and `COMMIT` together with the stamp update, so a failing one rolls back and leaves the version where it was. Any failure inside `open()` closes the raw handle before it rethrows, so the same file reopens cleanly once repaired.

A database gets at most one new version per release. A change made between releases goes into that release's new version until it ships, and a version that shipped is never edited.

`PRAGMA foreign_keys` can't change inside that transaction and is on, so a table rebuild that runs `DROP TABLE` on a referenced table cascades: on `paths` it silently empties `file_events` and `path_watchers`. Add, copy and drop columns instead.

## An open refuses a schema newer than the binary

Before applying anything, `runMigrations` refuses a database whose stamp is higher than `config.currentVersion` with a 503. After a deploy migrated a database forward, an older server would otherwise open it and keep writing to a schema it doesn't understand. The domain answers 503 until the binary is rolled forward, and nothing on disk is touched meanwhile. The same guard sends a rollback to the backup: `./eigen rollback` first has the build before check that it opens today's data, a migrated database fails that check, and the rollback restores the Full backup `./eigen update` made first ([BACKUP.md](BACKUP.md#a-rollback-keeps-the-data-when-the-build-before-opens-it)). So a migration needs no mark in CHANGELOG.md. A container database is the exception. On an `s3` mount it lives in the bucket, which a rollback leaves as it is, so a chat or document opened since the update answers 503 on the older build until Eigen is updated again.

A stamp that is not an integer is refused the same way (503 `unreadable schema stamp`). Only Eigen's migrations write it, and a non-number compares false against every migration, so the database would open with nothing migrated and fail on its first query instead.

A missing stamp row is recreated at 0 by `INSERT OR IGNORE`, and every migration runs again. The `CREATE ... IF NOT EXISTS` steps pass. The first step that can't run twice, such as an `ADD COLUMN` or a `DROP COLUMN`, fails inside its transaction, and the open fails. A database whose migrations can all run twice just opens: collab and `waitlist.db`, whose every step is `IF NOT EXISTS` or `OR IGNORE`. The share registry is one only while it is empty, because its v2 refuses a registry that holds rows ([A migration that converts an address gets the accounts from the update pass](#a-migration-that-converts-an-address-gets-the-accounts-from-the-update-pass)). `shared.db` is not one: its v3 rebuilds `shared_paths` from the old columns, which a second run doesn't find.

## A migration that converts an address gets the accounts from the update pass

Until 0.5.0 a share, a history row and a notification name a member by address, and from 0.5.0 on by the member's id ([ACL.md](ACL.md), [FILE-HISTORY.md](FILE-HISTORY.md), [NOTIFICATION-CENTER.md](NOTIFICATION-CENTER.md)). Only the accounts as they are at the update can turn one into the other: converted on a later day, an address goes to whoever holds it then. So the conversion is a migration of the database that holds the row, and that migration gets the accounts as an argument. A config with such a migration is built by a function (`mountDbConfig`, `notificationCenterDbConfig`), and the constant every opener imports is built with none (`NO_ACCOUNTS`, `apps/api/src/lib/user/update-accounts.ts`). Only the update pass builds one with accounts. The share registry's config (`shareRegistryDbConfig`) takes the share rows the update pass gathered from the Homes instead, and its constant passes `null`.

A chat and a document's comment index keep their addresses: chat `data.db` v3 only renames `authorEmail` to `author`, and `comments.db` v6 only renames `lastAuthorEmail` to `lastAuthor` and drops `createdBy` and `comment_mentions`, which nothing read. An address left in either is a reference of the kind email ([CHAT.md](CHAT.md#a-message-names-its-people-by-reference), [COMMENTS.md](COMMENTS.md#every-person-a-comment-names-is-a-reference)). Neither needs accounts, so each runs at the container's first open at any time, and on `s3` the migrated database is written back under its key like any change.

A migration asks only for a row that holds something to convert. So a new or empty database, and one from before 0.5.0 with no address in it, runs every migration with no accounts. Every history row holds an actor to convert, so a `metadata.db` from before 0.5.0 with any history asks. A notification asks only when it names an actor or ends its tag in an address, so one that holds only mail and alerts does not. Asked with none, the migration throws `NotConvertedError`, a 503, and rolls back: the database keeps its rows and is refused at every open. The migrations before it stay, each committed with its stamp, so a refused `metadata.db` from before 0.5.0 ends at v10 with its list of old sheets, or at v11 when only its history waits. A mount's `metadata.db` that is refused is a drive missing from its Home, with a line in the log (`Drive.init`). A refused `notifications.db` keeps the whole Home shut with the 503, since the Home opens its notification center at every start. `apps/api/src/test/home/update-pass-rerun.test.ts` pins both.

The accounts module imports nothing that opens a file. `./eigen restore` loads the mount's and the registry's config beside a live server, and it must not create or change a file in `data/server/`.

## The update pass converts every home once, before the server listens

`runUpdatePass` (`apps/api/src/lib/home/update-pass.ts`) is a step of the server's start. It runs after the restart has put an interrupted restore right ([BACKUP.md](BACKUP.md#boot-recovery-finishes-or-undoes-an-interrupted-restore)) and before anything opens a Home. It walks every folder in the four folders that hold Homes and opens each mount's `metadata.db`, the `calendar.db` and the `notifications.db`, one file at a time, with a config built with the accounts. It goes by folder and not by account, so a guest's Home, a Home whose account is gone, a mount that is switched off and the copy a restore set aside are all converted with no rule of their own. It opens no Home: an open resumes uploads, purges trash and refuses a Home that a restore holds shut, and a conversion needs none of that.

The mark that the pass ran is `eigen.db` at version 2 or higher, read from the file. Its v2 migration replaces the share registry with one row per share with an address or a team, which the pass reads from the Homes in place, and that write is the last step of the pass. The mark decides only whether the pass runs. What happens to a database is decided by its own version, so a converted file is skipped whatever the mark says.

| `eigen.db` at the start | The pass |
|---|---|
| At 2 or higher | Does not run |
| At 1 | Converts with the accounts |
| Missing, and no Home database is past its last version before 0.5.0 | Writes it at 1, then converts with the accounts |
| Missing, and a Home database is converted already | Converts nothing that needs the accounts, and builds the registry again |

A missing `eigen.db` beside a converted database means the mark was lost after the update, such as by a removed file, so the accounts are a later day's. A database from before 0.5.0 that turns up then stays refused, which is logged and does not stop the start. The pass writes `eigen.db` at 1 before its first conversion, so a crash halfway leaves the file at 1 and the next start converts the rest with the accounts. Accepted: with the mark lost, a crash between the registry's two migrations leaves `eigen.db` at 1 beside converted Homes, and the next start converts with that day's accounts. That is the gap between two commits of one open, on a path that starts with a file removed by hand. Reopen if a mark can be lost any other way.

Accepted: the registry the pass builds holds only the rows with a share behind them in a Home in place, so three kinds of row are gone after the update. One is a mail grant to a guest who could already read the file, which wrote a registry row and no share entry. Another is the shares of a copy a restore set aside before the update and that is restored after it, since the pass gives such a copy no rows and its restore adds none. The last is a Home whose interrupted restore was put right only on a start after the pass. Under closed signup such a guest is refused a code, and a guest or team member who comes later does not find those shares in Shared with me, until someone shares with them or mails them a link again. It is rare, loses no data and opens no access. Reopen if the registry comes to hold something no share stands for.

A database that cannot be converted is logged with its ways out, and the walk goes on, so one start names every failure. The pass then sets no mark and the start exits with code 1, as it does for a changed mail domain. `server.ts` exits itself: an error thrown out of that module leaves the process up for as long as a timer runs. The container starts again, and each try skips the files that are converted. A Home folder that is there but can't be read (`isGone` answers true for `ENOENT` alone) stops the pass before it converts anything, with its path in the error: the pass runs once, so a skipped Home could never be opened after it. The pass also checks the mail domain itself and stops in every mode, because `assertMailDomainUnchanged` only warns outside production and a conversion with the wrong domain cannot be undone. `apps/api/src/test/home/update-pass.test.ts` and `update-pass-process.test.ts` beside it pin the table and the failures.

## A migration lists what the mount must delete

A migration sees only its own file, and deleting a path's bytes needs the mount's storage. So `metadata.db` v10 only lists the sheets of the format before 0.5.0, in `old_sheets`, and `Mount.init` deletes the listed paths when the mount next opens to serve: their rows in one transaction before anything reads the mount, their bytes in the background, so a bucket that does not answer holds up no open. A mount that is only opened (`Mount.open` with no `init`), such as a backup of a mount that is switched off, deletes nothing and the list waits.

The list is written once per file. A sheet made since is never on it, so the delete cannot repeat when the update pass runs again. On `local` the background job takes the tree lock before the mount serves, because a create of a deleted sheet's name writes under the same folder ([STORAGE.md](STORAGE.md#on-local-a-key-is-a-name-path-so-renames-lock-the-whole-tree)).

## The dirty watermark moves only after `onSync` returns

A database with an `onSync` callback (a container database) syncs every 30 s and on close. `sync()` skips a clean database. Dirty means `total_changes()` differs from the watermark, or `markDirty` forced it ([SYNC.md](SYNC.md#a-crash-temp-is-adopted-and-re-synced)). A dirty one runs `PRAGMA wal_checkpoint(PASSIVE)` before `onSync`, so the main file holds the committed frames, without waiting on another connection. On `local` and `local-key`, `uploadFromTemp` copies that file to storage. An `s3` sync and a tick's snapshot read a staged copy or `VACUUM INTO`, which need no checkpoint.

The sync's checkpoint is the only one such a database gets while open. `open` sets `PRAGMA wal_autocheckpoint = 0` when there is an `onSync`, because `onSync` may copy the main file off the JS thread while commits go on. A checkpoint SQLite ran by itself on one of those commits would rewrite pages under that copy. A database without an `onSync` keeps SQLite's own checkpoint.

The watermark is read before `onSync` runs and stored only after it returns. `onSync` copies the bytes first, so a write landing during its later awaits is not in the copy, and reading the watermark afterwards would count it as synced. A throwing `onSync` stores nothing, so the database stays dirty: the next tick retries, `flush()` passes the error on, and `close()` still tears down and hands `syncFailed` to `onClose`. That flag means the working copy holds bytes storage lacks.

A tick, a flush and a close run one at a time under one lock. So two syncs can't stage the same bytes and race their watermark, and a close can't tear the database down under a tick in flight. `onSync` and `onSnapshot` run under that lock, so they must not call `flush()`: it would wait for itself. A tick's snapshot needs no flush anyway, because the sync just before it has run. A flush waits for a tick's snapshot as a close does, so a caller may hold the database's slot or container lock while it waits, because that snapshot only tries the container lock and never takes the slot.

## The database triggers snapshots, the mount takes them

A config with a `snapshot` key opts into file versioning. `snapshotIfDue` calls `onSnapshot` once `writesPerSnapshot` writes have piled up, and once more at close for any change left. `onSnapshot` answers `'skipped'` when the container lock is held or a version of the last ten minutes exists, and a skipped tick stays due, so the next one tries again. A skipped close takes none. A close whose final sync failed takes no snapshot, because storage lacks the tail a snapshot would copy. Where versions live and why the close path try-locks is in [STORAGE.md](STORAGE.md#version-snapshots-live-inside-the-container).

## SQLite removes its own WAL and shared-memory files

`close()` syncs and closes strictly. Every statement Drizzle ran is finalized by then (`withStatementCache`), so the file is released before the next open of the same path. The last connection to close removes the `-wal` and `-shm` files, after an exclusive lock proves no connection in any process still has the file. `open` sets `SQLITE_FCNTL_PERSIST_WAL` to 0, because macOS's system SQLite otherwise keeps both files after the last close.

Accepted: an open database's `-wal` keeps its largest size until the last connection closes. Its checkpoints are PASSIVE, the sync's in `ManagedDatabase` or SQLite's own auto-checkpoint on a database without one, which reuse the file from its start without shrinking it, and no `journal_size_limit` is set. The soak fails a run in which any `-wal` passes 256 MB, which would reopen this.

**Never unlink them by hand.** A connection in another process keeps writing into the unlinked WAL, and its writes are lost or corrupt the file.

The one exception is a file with no connection on it that is being thrown away or replaced: a working copy in `tmp/`. Its `-wal` and `-shm` go with it (`Mount.cleanupTemp`), because SQLite replays a leftover `-wal` into whatever main file next appears at that path. A download or a staged-copy recovery runs it before writing the fresh main file, and a download refuses to write while a `-wal` it could not remove is still there.

## An open waits for a busy file

Every open sets `busy_timeout=5000`, `journal_mode=WAL` and `foreign_keys=ON`, the timeout first. The journal pragma takes a lock even on a file already in WAL mode, and without the timeout it fails at once with "database is locked" instead of waiting: while another connection closes the file, since the last one takes it whole to remove its `-wal`, and on a file in DELETE mode, such as one a backup archive holds, while any other connection reads it.

## Every database names its durability class

Each config names how hard a commit must reach the disk, `synchronous: 'NORMAL'` or `'FULL'`, and `open` runs `PRAGMA synchronous` with it right after the WAL pragma. The field is required because the SQLite build's own default in WAL mode differs: Bun's bundled SQLite on Linux, so production and CI, stays at FULL, while macOS's system library is built with `SQLITE_DEFAULT_WAL_SYNCHRONOUS=1` and drops to NORMAL. The pragma is set per connection and never stored in the file, so changing a class needs no migration. Every open also runs `PRAGMA temp_store = MEMORY`, so a sort or a temporary index never writes a temp file.

In WAL mode NORMAL loses nothing when the process crashes. A power loss can roll back the commits since the last checkpoint, but never corrupts the file; for a container database, whose only checkpoint is the sync, that is up to the last 30 seconds. FULL syncs the WAL on every commit, so an acknowledged write survives a power loss too. That cost 9,010 µs per commit on a Docker volume against 7 µs for NORMAL, so a database pays it only when a lost commit can't come back.

| Class | Database | Why |
|---|---|---|
| FULL | contacts, calendar | The vCard and VCALENDAR bytes live in their rows, so an acknowledged CardDAV or CalDAV PUT must survive. |
| FULL | each mount's `metadata.db` | It is the Drive tree. A desktop sync client that got a 201 and later finds the row gone deletes its local file. |
| FULL | the share registry, `waitlist.db`, notifications | Their rows exist nowhere else, and they write little. |
| FULL | a chat's `data.db`, a document's `comments.db` | A message, a resolve or an assignment exists nowhere else, and no client sends it again, so each post pays the sync. |
| FULL | `users3.db` | Its accounts, passwords and app passwords exist nowhere else. |
| NORMAL | mail | An index of the Maildir files, which the next sync fills again. |
| NORMAL | a collab document's `data.db` | Each edit is a commit, and FULL would hold the event loop for a disk sync on every keystroke of every editor. An editor still connected sends its updates again when it reconnects. |
| NORMAL | `shared.db` | It only points at other owners' paths: a lost row hides a share until the next push for its path. |

Accepted: a power loss can roll back a collab document's last 30 seconds of edits when the editor who made them closed the tab in that time and no other open tab holds them. The file stays whole, any open tab heals the rest through the two-way sync handshake, and the price of FULL is paid on every keystroke. Reopen if the browser keeps its own copy of a document, or edits reach the database in batches.

## A container database has one slot per `pathId`

Every open, create and close of one container database runs through `withDocumentDb` (`apps/api/src/lib/mount/document-db.ts`), one at a time and in call order. So a fresh instance never shares a closing one's temp or journal files. The slot holds the live instance only while it is open. A close clears it before closing, so a snapshot read mid-close never sees the closing instance. It is a promise chain rather than `withPathLock`, because `has` must also see queued opens and closes.

Once `closeAllDatabases` starts its sweep, after the downloads abort, the reindex drain and the wait for the mount's background jobs, a new open is refused with a 503. The lock order is in [STORAGE.md](STORAGE.md#on-local-a-key-is-a-name-path-so-renames-lock-the-whole-tree).

## A reader holds a container database only while it runs

A slot counts its holders. A reader, such as the content reindex, an export's `captureCollabSource`, a chat request or a comment route, runs its queries inside `withDatabase`, which opens the database, counts the reader in, and counts it out when the callback ends. A hold's `release` counts out once, so a second call does nothing. An open collab document is a holder for its whole life (`holdDatabase`), because its `DbProvider` writes every edit to `data.db`. It lets go in its own close, right before the registry closes the database. Without that hold, a reader of an open document would start the idle close under the provider.

When the last holder lets go, the database stays open for `IDLE_CLOSE_MS`, five minutes, and then closes, unless a new holder came in. It is five minutes whatever the Home's own idle, which is 30 minutes for a team. A close can take a version snapshot, and on every backend an open copies the stored object and a close writes it back. So a chat that gets a message now and then must not pay that per message. The content reindex reads a changed container again two minutes later (`CONTENT_REINDEX_CAP_SECONDS`), and a shorter wait would close a busy document just before that read opens it again.

A database that `createDatabase` makes has no holder, so the create arms the same idle close. A new document that nobody opens closes its `data.db` and `comments.db` after the idle window, instead of keeping them open until the mount closes. A collab document's `comments.db` is opened early the same way as a reader's, and closes after the idle window too.

A close, such as a trash, a version restore's `replaceContainerDataDb` or `closeAllDatabases`, waits inside its slot call for the holders to let go. After `HOLDER_WAIT_MS` (5 s) it closes anyway and logs, so a holder that hangs can't hang a shutdown. A close that gave up waiting forgets those holders, and a late release counts only against the database it was given, so the next open of that slot starts its count again. Because that wait can run under the container path lock, a holder never takes the container path lock and never calls `withDatabase` again for the same path: either one waits on the close that waits on the holder. A `ChatRoom` therefore runs the queries of one step in one `withDatabase`, after its path-locked create of a missing `data.db`. `postMessage` runs one for the insert and the participant read, and a second for the thread's search text inside the comment index's hold. Those are `comments.db` and then `data.db`, two different databases, never nested on one. The open collab document is the one holder that may take the path lock, for the version before a workbook compaction, because what closes its database closes the document first. A trash marks its folder before it closes the documents in it, and each document before its databases, so no open document is left holding a database the trash closed ([SOFT-DELETE.md](SOFT-DELETE.md#trash-marks-the-item-first-then-closes-what-is-open-under-it)). `apps/api/src/test/storage/docdb-open-close-race.test.ts` and `apps/api/src/test/collab/collab-restore-race.test.ts` pin the waits.

## One API process owns a data folder

Two API processes on one data folder corrupt its databases, so the first one locks it. The lock is a POSIX file lock, so it only reaches processes on one kernel that see the folder through one file system: a Mac host API and a Docker Desktop container on one bind mount, or two WSL2 distros over 9p, both start and both write. Nothing guards that case, so give each its own data folder. `index.ts` imports `src/instance-lock.ts` first and only then loads `src/server.ts` with `await import`, whose modules open server databases as they load. The import is dynamic because a static one guarantees no order in the `buildfordocker` bundle: `--splitting` hoists `auth.ts` and its top-level `users3.db` open into a shared chunk that evaluates before the entry's own code.

`lockDataDir()` (`apps/api/src/lib/config/data-lock.ts`) opens `data/server/instance.lock` as a SQLite database, runs `PRAGMA locking_mode = EXCLUSIVE; BEGIN IMMEDIATE;` and keeps the connection for the life of the process. Something must read that connection: the bundle drops a binding nothing reads, and the garbage collector then closes the connection and the lock with it. So `releaseInstanceLock` closes it, which keeps it referenced (a test bundles the module as `buildfordocker` does and runs the collector). `IMMEDIATE`, not `EXCLUSIVE`: two processes starting together both read the empty file first, and `BEGIN EXCLUSIVE` then fails them both, while `BEGIN IMMEDIATE` lets exactly one through. A second API gets `SQLITE_BUSY` and exits with code 1, naming the data folder.

The lock is a POSIX file lock, so the OS drops it however the holder ends, SIGKILL included, and a `bun --watch` reload takes it again. The open transaction keeps a 512-byte `instance.lock-journal` with no pages beside it, which a SIGKILL leaves behind. The next holder rolls it back as a no-op, so it is harmless.

The swap of `./eigen restore` takes the same lock (`lockData` in `apps/api/src/cli/restore-swap.ts`) and refuses while an API holds it, so it only runs with Eigen stopped. `./eigen backup` runs inside the API and needs none ([BACKUP.md](BACKUP.md#the-whole-server-backup-runs-inside-the-api)). Seeding and migration scripts don't take it. Tests that boot `app` in-process never take it, while `test/backup/process-lifecycle.test.ts` spawns `src/index.ts`, so each child takes it on its own data root.

## See also

- [SYNC.md](SYNC.md): how a container database reaches an `s3` bucket
- [STORAGE.md](STORAGE.md): mounts, the `metadata.db` paths table and version snapshots
- [CONTACTS.md](CONTACTS.md), [CALENDAR.md](CALENDAR.md): the two databases whose rows are the truth
- [CHAT.md](CHAT.md), [COMMENTS.md](COMMENTS.md), [NOTIFICATION-CENTER.md](NOTIFICATION-CENTER.md), [FILE-HISTORY.md](FILE-HISTORY.md), [SEARCH.md](SEARCH.md): the domain schemas
