# S3 Sync

> **TLDR:** On an `s3` mount, a document's SQLite database lives on local disk while it is open and reaches the bucket in the background, through a queue that survives a restart. So a slow or failing bucket becomes upload lag, never a hung request or lost bytes. The queue is `apps/api/src/lib/mount/upload-queue.ts`, with its process-global parts in `apps/api/src/lib/mount/upload-limits.ts`. `local` and `local-key` mounts write synchronously and have no queue.

Drive keeps files on mounts, and a mount of type `s3` keeps their bytes in an S3 bucket ([STORAGE.md](STORAGE.md#a-mount-is-a-paths-table-over-one-of-three-backends)). A plain file, such as an upload, is PUT to the bucket in the request that brings it ([STREAMING_UPLOADS.md](STREAMING_UPLOADS.md#a-plain-file-goes-to-the-bucket-in-the-request)). The hard case is a container database. A container is the folder behind an Eigen document or chat, such as `Notes.eigendoc`, and its SQLite files (`data.db`, `comments.db`) are its container databases. SQLite needs a real file on local disk and writes to it all the time. A bucket only takes whole objects.

So opening a container database downloads its object into the mount's `tmp/` folder, and SQLite works on that local file, the working copy. `ManagedDatabase` syncs a working copy that changed every 30 s and again when it closes. On `s3` a sync does not upload the working copy. It writes a frozen copy into the mount's `staging/` folder, the staged copy, records it as a row in the `pending_uploads` table of the mount's `metadata.db`, and returns. A per-mount `UploadQueue` PUTs the staged copies in the background and retries with backoff. Only when the bucket confirms a PUT, the ack, does it delete the row and the staged copy.

The design rests on one rule: bytes the bucket has not acknowledged stay on local disk. Until the ack, the newest state is in the working copy or the staged copy, and every read looks there before it asks the bucket. The `pending_uploads` row carries that through a restart. The price is that the bucket lags behind the server, by one sync on a good day and by the whole outage on a bad one.

The sections cover the sync and its seven numbered invariants, restart and crash recovery, reads, cancels and timeouts, shutdown, and the bucket's settings. Three things surprise people:

- Reads serve the staged copy before the stored object ([§ Reads serve the staged copy first](#reads-serve-the-staged-copy-first)).
- An empty or collapsed working copy can never overwrite a good object ([§ An empty or collapsed working copy](#an-empty-or-collapsed-working-copy-never-overwrites-a-good-object)).
- A timed-out PUT is tracked until it settles, so it can neither roll an object back nor bring a deleted one back ([§ A timed-out PUT](#a-timed-out-put-is-tracked-until-it-settles)).

## A sync stages a frozen copy and returns

```
write → ManagedDatabase (WAL, local temp)
  └─ onSync: VACUUM INTO staging/<uuid>.db → pending_uploads row in metadata.db
        └─ UploadQueue.drain → [per-destination Semaphore] → storage.write(S3) → ack: delete row + staged copy
```

A sync never awaits the PUT. `onSync` (`apps/api/src/lib/mount/document-db.ts`) calls `UploadQueue.stage`, which writes the staged copy with `VACUUM INTO`, writes its row before it returns and kicks the drain. So `close` and the sync tick return after the local write. `VACUUM INTO` captures committed frames still in the WAL, so the copy is complete without a checkpoint, and it is frozen while the live file keeps changing.

Only container databases, the plain files a per-home restore stages and an overwrite of a key the queue still owes ([§ An overwrite of a key the queue owes joins the queue](#an-overwrite-of-a-key-the-queue-owes-joins-the-queue)) go through the queue. A container create first checks that the key is free, a HEAD under the storage deadline. Reads and the other plain-file PUTs (uploads, editor saves, WebDAV) still wait on the bucket: reads under the idle deadline in [STORAGE.md](STORAGE.md#every-storage-read-has-a-30-s-idle-deadline), a direct PUT with no ceiling at all ([KNOWN-ISSUES.md](KNOWN-ISSUES.md#storage-versions-and-collaboration)).

## Only `s3` mounts queue

A queue exists only when `buildUploadDestinationKey` (`apps/api/src/lib/mount/helpers.ts`) returns a key, which it does for storage type `s3`. `local` and `local-key` keep synchronous writes: a local write never 503s, and queuing it would only weaken its on-completion durability. The crash-temp recovery ([A crash temp is adopted and re-synced](#a-crash-temp-is-adopted-and-re-synced)) applies to all three backends, since each opens a container database on a working copy in `tmp/` ([DATABASE.md](DATABASE.md#databases-come-in-three-kinds)).

## Code comments cite seven numbered invariants

Comments and tests name these by number ("invariant 7").

1. The payload is a frozen `VACUUM INTO` staged copy, captured at enqueue, never the live temp. The row's `paths.size` is stat'd from that staged copy too, so it matches the object that range requests are served against. On `local` and `local-key`, which have no queue, the sync writes the working copy itself to storage, and the size comes from that working copy. Only a sync writes the size: a close whose final sync failed leaves the row on the size of the stored object.
2. Staged copies live in the per-mount `staging/` folder, which the startup `tmp/` sweep never touches. A staged copy lives until its PUT acks. A copy that fails, or whose row cannot be written, goes at once, because on a full disk every retry would leave one more.
3. Local bytes count as synced only on ack. `ManagedDatabase` moves its dirty watermark once the copy is staged and its row written. The row is the durable marker, and only an ack clears it.
4. At most one pending upload per storage key, and the newest staged copy wins (a primary-key upsert on `pending_uploads`). The superseded copy is deleted unless it is mid-PUT, in which case the worker deletes it afterwards.
5. Every enqueue is on disk in `metadata.db` before the producer returns, and `UploadQueue.reconcile` runs before the `tmp/` sweep at mount init, so replay can't lose to it.
6. Uploads are idempotent: stable UUID keys and whole-file overwrites, so a replay is harmless.
7. Every delete of an object first cancels the key's pending upload and its staged copy and flags a PUT of it on the wire, so a queued or in-flight PUT never brings deleted bytes back.

## Pending uploads survive a restart

`pending_uploads` lives in `metadata.db`, so a restart or a Home reopen resumes every un-acked upload. `reconcile` re-enqueues each row whose staged copy is there and drops, with a log line, each row whose copy is gone. Gone means `ENOENT` alone (`isGone`): a copy the disk can't read, such as on `EACCES`, keeps its row and its file, and each try counts as a failed upload until it can be read. It deletes staged files no row names, which a crash between staging and the row insert leaves behind.

A row stores the staged copy's file name, joined onto the mount's current `staging/` folder. So moving the data folder to another host, a per-home restore or a changed bind mount keeps every pending row. A whole-server restore (`./eigen restore`) replays the archive's pending uploads, except those the live mount uploaded since ([BACKUP.md](BACKUP.md#an-s3-mount-keeps-its-bucket-as-it-is)).

A Home that idles out keeps the rows its close staged on local disk until it is next opened, and during an outage every queued row. That is the same durability as the temp files: losing the host disk in that window loses them.

## A crash temp is adopted and re-synced

A temp that survived an unclean shutdown holds bytes storage may lack. So does one left by a failed final sync, since `onClose` keeps the temp when `syncFailed` is set. On the next open `buildDocumentDb` adopts it and calls `ManagedDatabase.markDirty`. Without that, the fresh connection's `total_changes()` starts at 0, the database looks clean, and the close-time `cleanupTemp` would silently drop the unsynced bytes.

The mount's startup sweep removes `tmp/` files older than an hour, but never one named after a `paths` row, nor its journals. That is a crash temp, and only the next open of its document adopts it.

## An empty or collapsed working copy never overwrites a good object

**Invariant: an empty or invalid working copy never overwrites a non-trivial stored object. The worst case is a document that answers errors, never a wipe.** Adopting a crash temp is only safe if it holds real data. A failed or empty GET leaves a 0-byte temp, which is itself a valid empty SQLite file, and `markDirty` would then upload that emptiness over the good object.

- `buildDocumentDb` adopts a temp only if `isViableRecoveryTemp` passes: it has the SQLite header and is not collapsed against the size the row knows, with its `-wal` counted. Otherwise it re-fetches through `downloadToTemp`, which first removes the temp, journals included (`Mount.cleanupTemp`). A `-wal` left beside the re-fetched file would be replayed into it.
- A temp that is there but can't be read fails the open and stays, since it may hold unsynced edits. The next open tries it again.
- A temp with a valid header and a corrupt body passes that check and is adopted: the open throws, the stored object stays good, and the temp stays, so that document keeps answering errors until someone removes the temp. Only a disk fault or a power loss writes one.
- An open (`Mount.holdDatabase`, `withDatabase`) and `createDatabase` pass their intent down as the mount's `mode`, which becomes `ManagedDatabase`'s `mustExist`. A `mustExist` open uses `{ create: false }` and refuses a missing or 0-byte working copy with a 503.
- A download or a staged-copy recovery writes a `tmp/<uuid>` side file and renames it onto the working-copy path (`replaceTempFrom`). A process killed mid-GET leaves no partial temp for the next open to adopt.

Which failure answers 410 and which 503 is in [STORAGE.md](STORAGE.md#a-gone-object-answers-410-an-outage-503).

## Reads serve the staged copy first

A pending staged copy holds bytes newer than the stored object, so every read on the mount serves it first: `readKey` and `readRange` (`apps/api/src/lib/mount/mount.ts`) and `downloadToTemp` (`apps/api/src/lib/mount/temp-files.ts`). A pending copy that can't be read fails the read: an edit on the older stored object would be staged over the newer bytes. A document open looks at the crash temp first and then downloads through `downloadToTemp`. A staged copy that vanishes during the read usually had its PUT land, so `downloadToTemp` then reads the stored object. A cancel on delete or a dropped corrupt copy removes one too, and both leave the stored object as the copy to read. So a reopen, a copy, a copy across mounts and a backup read the newest bytes during an outage, never a stale or missing object.

## An overwrite of a key the queue owes joins the queue

A restore stages every file of an `s3` mount as a pending upload, and the queue may take hours to drain them. A direct PUT of a user's overwrite would lose to that queue twice: reads would still serve the older staged copy, and its PUT would land over the overwrite for good. So every write from a temp file (`uploadFromTemp`) asks `UploadQueue.owesUpload` first. When the key has a pending row or a timed-out PUT that may still land, the write stages a copy of its temp and enqueues it, as a database sync does. The upsert replaces the older copy, the queue PUTs one key at a time, so a PUT already on the wire lands first, and the orphan repair re-uploads the overwrite over a late landing. A key the queue owes nothing still gets its direct PUT, and only the queue makes a key owed, so none can become owed during that PUT. A cancel is no substitute: it is a delete, and it deletes the object again when a PUT on the wire or an orphan lands, which would take the overwrite with it. The tests are `upload-queue-overwrite.test.ts` and the live one in `s3-minio.test.ts`.

## Version snapshots are queued too

On an `s3` mount a version snapshot takes its bytes from the freshest copy and enqueues its own upload on the mount's upload queue (`apps/api/src/lib/versioning/snapshot.ts`). So a close-time snapshot's upload never blocks on the bucket. The upload is queued before the version's row is made (`Mount.insertFile`): a version listed without bytes could count as the newest of its hour, and once both are a day old a prune would delete the good one for it. A crash between the two leaves at most an object no row names. Two other steps can wait for it. With no upload pending, the copy is a GET of the stored object, because the slot no longer shows the closing database, and that GET gives up after 30 s of silence. The prune waits for its DeleteObjects request, capped at 30 s. The snapshot copies a pending staged copy with no await between the existence check and the copy, so a concurrent enqueue cannot unlink it mid-read. How versions are kept is in [STORAGE.md](STORAGE.md#version-snapshots-live-inside-the-container).

## A cancel beats a PUT in flight

Deleting a file first closes every cached database under it (`closeCachedDbsUnder`), so a dirty one can't re-stage its dead key on a later tick. Then every delete of objects, such as a permanent delete or a failed create, goes through `Mount.removeObjects`, which cancels the pending uploads of all its keys in one step (`UploadQueue.cancel`) and then deletes the objects ([STORAGE.md](STORAGE.md#a-folder-delete-removes-its-objects-a-thousand-at-a-time)).

`performUpload` reads the row again just before its PUT, with no await between that read and the PUT, so a cancel until then stops the upload. A cancel during the PUT flags it, and a flagged PUT that lands has just brought the object back, so the queue deletes it again. That is safe because the key is a dead UUID that is never reused.

**Only the queue's own cancel deletes, never a missing row.** A row can go for another reason: a second queue on the same `metadata.db`, which two Homes for one owner would run, acks the same row first while the file is still live, and a delete then takes the object its row names. `openHome` never builds a second Home on a folder, not even while the first one flushes its queue at shutdown, and the flag keeps a breach of that rule to a double PUT. The test is `upload-queue-two-queues.test.ts`.

## Each destination has its own semaphore

`getUploadSemaphore` keeps one limiter per S3 destination (endpoint plus bucket), not one per process. What it protects is one provider's rate limit. So a slow or dead provider backs up only its own uploads, never those of team mounts and user-owned endpoints pointing at other buckets. A delete of objects takes no slot, as a single delete never did, so a delete forever or a failed create's rollback never queues behind a bucket's uploads.

Each queued PUT races `UPLOAD_PUT_TIMEOUT_MS` (120 s), because `S3Storage` can't abort a request. A timeout counts as a failure and backoff takes over. Without it a black-holed request would park the drain and hold its semaphore slot, and a few such hangs would starve every mount sharing the limiter.

## A timed-out PUT is tracked until it settles

A timed-out request may still land in the bucket later, so the queue tracks it as an in-process orphan (`trackOrphan`).

- An ack while an orphan is unsettled keeps the acked bytes in memory and re-uploads them through the guarded path once the orphan settles. Without that, a late landing would roll the object back, **permanently if no further sync occurs**.
- A cancel re-issues the object delete when the orphan settles, so invariant 7 holds whichever of cancel and timeout comes first.
- An ack whose orphans all settled while its own PUT was in flight re-PUTs at once. Settlement order says nothing about commit order, so a landed orphan may have committed after it.

A request may hang for good, so an orphan counts as on the wire, holding the Home and keeping a close waiting, for one more `UPLOAD_PUT_TIMEOUT_MS` at most (`giving up on the timed-out PUT`). It stays tracked after that, and one that lands while the queue is open is still repaired. An orphan that settles while `close()` waits for it still re-stages the acked bytes, and the next open uploads them. Two cases stay unrepaired. An orphan that settles after `close()` stopped waiting is only logged (`landed after a newer upload acked`, `cannot re-upload … queue closed`). An orphan whose fully sent body the server commits after the process died lands with no log line. Bucket versioning is the recovery for both.

## A staged database that isn't SQLite is dropped, not uploaded

Before a PUT, a staged copy whose row says `isDatabase` must pass the SQLite header check (`isSqliteFile`). One that fails is a disk fault after `VACUUM INTO`, and uploading it would ack garbage over the good object. The queue drops it loudly, so the object stays last-good and the next dirty sync re-stages from the live temp. A copy whose header can't be read is not dropped but tried again later, as after a failed PUT. `isDatabase` is false only for the plain files a per-home restore stages (`materializeMount`), which have no header to check.

## Backoff belongs to each queue

A failed upload backs off with full jitter, capped (`uploadBackoffMs`), and the queue schedules its own retry for when the earliest row is due. A drain that stops because `metadata.db` takes no write, such as on a full disk, tries again after the longest backoff, and an upload whose ack was not written goes up again on each try. There is no global registry of mounts and no sweep. The only process-global state is the destination-to-semaphore map (infra strings, no user data), the backoff function and the shutdown deadline.

## An upload on its way holds its Home

A PUT on the wire is a user of its Home, as a tab or a WebDAV lock is. The queue takes one `Home.hold` while at least one PUT runs, timed-out ones included until it gives up on them, and lets go when the last one ends. Every PUT asks for the hold, and a closing Home refuses it with its 503, so no PUT starts once a close began. The hold does not keep a Home open through an outage: a release never starts a fresh idle ([STORAGE.md](STORAGE.md#a-home-is-loaded-on-demand-and-dropped-when-idle)), so a Home whose queue retries on a failing bucket still closes its idle time after the user's last request, and its rows wait on local disk for the next open.

## Idle teardown leaves the queue, shutdown drains it

- **Idle teardown** never meets a PUT, because the Home closes only while no PUT holds it. The closing Home refuses the hold, so the close's final syncs stage their copies and start no PUT, and their rows replay on the next open. The queue's `close()` then finds nothing on the wire and returns at once, so a request that waits in `openHome` for the close is not held up by the bucket.
- **An eviction** (`evictHome`, for a restore or a deletion, or a team home that closes itself for a drive's new storage or on/off switch) closes a held Home anyway. Its `close()` waits for the PUTs already on the wire, for at most `UPLOAD_PUT_TIMEOUT_MS`. A Home can reopen in the same process right after, and an old PUT that landed after the new queue acked would overwrite the newer bytes. Nobody waits in line meanwhile: a home being restored answers 503, one being deleted 404. A team home that closes itself is the exception: the admin's request and the next request to the team wait for that close. A mount whose bucket changed replays its pending rows to the new bucket. A PUT that lands during the wait skips its ack, so its row and staged copy replay on the next open with the rest.
- **Process shutdown**: `server.ts` stops listening at once and first waits for the requests still running, such as an upload, a mail move or an export, because they use the databases the homes close, and a request can wait on a transform or start a backup job or a delivery. An event stream or a collab socket never ends by itself, so before the wait it runs the holders' close callbacks of every loaded home (`beginShutdown`), without closing one, since a running request may still open a home. From then on no Home closes itself for idleness, so a Home whose last stream just ended keeps its pending uploads for the drain below, and every Home refuses a new holder that must end, such as a stream or a collab socket still opening, with a 503 (`Home.beginShutdown`). The wait for the requests gives up after `SHUTDOWN_REQUEST_BOUND_MS` (10 s) with a warning. Accepted: a request still running then, such as a big download to a slow client, meets closed databases and fails as in a crash. A longer wait would take its time from the 90 s the container gets to stop. Then the transform runners close and running backup jobs settle. Next it waits for every delivery into another home, since a delivery reopens its recipient's home, and for the mails a share or a calendar change still sends (`drainHomeDeliveries`). That wait gives up after `SHUTDOWN_DELIVERY_BOUND_MS` (10 s) with a warning, so a delivery stuck on a stalled bucket can't hang the shutdown. Then it sets a deadline (`SHUTDOWN_DRAIN_BUDGET_MS`, 20 s) and runs `shutdownAllHomes`. Each mount flushes its queue after its final close-time enqueues and stops waiting at the deadline, even with a PUT or a semaphore slot stalled. Every Home is closing by then and refuses the hold, but the flush uploads anyway: the process ends next, so no Home reopens under a late PUT. Then it closes the queue: no PUT starts after that, the wait for one still in flight ends at the same deadline, and that PUT leaves its row. Anything undrained replays on boot.

The budget covers the whole process. It starts after the requests finish, the transform runners close, running backup jobs settle and the deliveries drain, so a slow delivery never leaves less of it for the mounts. A Home with several mounts drains them one after another.

## The API container gets 90 s to stop

`docker-compose.yml` gives `eigen-api` a `stop_grace_period` of 90 s. Before the 20 s drain come the running requests, up to 10 s, the transform runners' close, side by side, up to 6 s (`CLOSE_GRACE_MS` for a running job, then `KILL_WAIT_MS` after the kill), a running backup job, up to 30 s ([BACKUP.md](BACKUP.md#the-whole-server-backup-runs-inside-the-api)), and the deliveries, up to 10 s. That is 76 s at most, which leaves 14 s for the rest of the homes' closes before SIGKILL. A long restore, which is waited out in full, can still end in SIGKILL, and its rows replay on boot. The sum does not hold while a background delete for good runs, such as the purge of expired trash: `closeAllDatabases` waits for it through `Mount.backgroundDone` with no deadline, so on a hung bucket the shutdown runs into SIGKILL ([STORAGE.md](STORAGE.md#a-folder-delete-removes-its-objects-a-thousand-at-a-time)).

## The bucket needs versioning and a noncurrent-version expiry rule

Versioning makes an accidental overwrite recoverable, and it is the recovery for the two orphan cases a timed-out PUT leaves unrepaired ([A timed-out PUT is tracked until it settles](#a-timed-out-put-is-tracked-until-it-settles)). Because every sync re-PUTs the whole file, old versions pile up, so a lifecycle rule expires them. The same rule aborts incomplete multipart uploads after 7 days.

The admin app's S3 config card sets both (**Bucket safety**, **Enable safe defaults**, `hardenS3Bucket` behind `POST /settings/s3harden`, `/team/:ownerId/mount/:mountId/s3harden` and `/setup/s3harden`). It matches its rule by ID (`S3_LIFECYCLE_RULE_ID`, `packages/lib/src/constants/s3.ts`), so a repeat updates the rule instead of adding one. A lifecycle configuration that holds any rule Eigen can't read as its own counts as foreign and is never rewritten, because a PUT replaces the whole configuration. Two servers on one bucket under different prefixes write the same rule ID, so each harden replaces the other's rule, and the other's old versions stop expiring until it hardens again. That is accepted: it costs storage, never data. A server with no prefix writes a rule over the whole bucket, which expires another server's old versions on its own schedule, so each server sharing a bucket needs a prefix of its own. An S3 prefix holding a control character is refused wherever an S3 config is accepted: a rule's `<Prefix>` can't carry one, and stripped it would expire another prefix's versions. The card reports a foreign configuration and shows the `aws s3api` commands to run by hand instead, as it does for a key that can't read the bucket's settings. The operator's side is the [bucket safety article](../apps/index/src/data/support/admin/s3-bucket-safety.md).

## See also

- [STORAGE.md](STORAGE.md): mounts, backends, the storage deadline and 410 against 503
- [DATABASE.md](DATABASE.md): `ManagedDatabase`, the dirty watermark and the document-db slot
- [BACKUP.md](BACKUP.md): what a backup and a restore do with pending uploads
- [STREAMING_UPLOADS.md](STREAMING_UPLOADS.md): plain-file uploads, which PUT directly
