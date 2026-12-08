# Drive: TODO

The backlog for Drive: its routes, the mount layer under them and the Drive app. [STORAGE.md](STORAGE.md) describes how Drive stores and changes paths, [SOFT-DELETE.md](SOFT-DELETE.md) its trash and [ACL.md](ACL.md) its sharing. Data-loss and security bugs, and work shared across apps, are in [ROADMAP.md](ROADMAP.md).

**Legend**: Effort: S / M / L / XL (rough T-shirt size).

## Speed

- **A bulk action in Drive sends one live event per item** ([SSE.md](SSE.md#a-burst-of-drive-events-refetches-an-open-listing-once)) (M): A 10,000-item move sends 10,000 `drive:*` events to every tab of every member, and each tab refetches its open listings at most every `BURST_MAX_WAIT_MS` (5 s) while the burst lasts (`handleDriveSSEvent` in `packages/lib/src/core/drive/sse-handlers.ts`). Mail now sends the changed row in its event, and its lists patch from it ([MAIL.md](MAIL.md#the-list-pages-by-keyset-and-patches-every-change)). Owner (8 Dec 2026): Drive follows Mail's event design once Mail's is on `develop`, in its own unit: events carry the changed row and the client patches its listings. Mail has the same row for its chunks ([ROADMAP.md](ROADMAP.md), "A Mail bulk action sends one live event per chunk, not per message"), so design one batched event shape for both. Copy Mail's lesson from the start: every cache patch goes through one helper that keeps a pending invalidation (`patchCached` in `packages/lib/src/core/mail/hooks/keys.ts`). In a headless browser on a Docker install (8 Dec 2026), the tab that trashes, restores or moves 1,000 items fetches each open listing twice: its own refresh right after the answer, and the burst's refetch 250 ms later.

- **An upload of many files holds the event loop for seconds** (M): Drive's Upload sends every chosen file in one multipart POST (`uploadFiles` in `packages/lib/src/core/drive/upload.ts`). On a Docker install (8 Dec 2026), uploads of 200 small files per request, four at a time, kept `/health` waiting up to 6.9 s (19 s before the bulk branch). The cause is not attributed yet: measure the multipart parse and the per-file write in `Drive.uploadFiles` with `countLoopTurns` (`apps/api/src/test/setup.ts`) first.

- **A copy or upload checks the quota by summing every file of the drive** (S–M): `enforceMountQuota` (`apps/api/src/lib/config/enforcement.ts`) reads `Drive.size`, which runs `getFileTotals` (`apps/api/src/lib/mount/sizes.ts`) over every file row on each copy or upload, about 1 ms per copy for every 10,000 files in the drive. So a bulk copy into a big drive is not quite flat. The options each change something larger: a covering `(type, size)` index (a migration, still a full read of the index), a per-mount byte counter kept in memory (a new mechanism), or quota read from the root folder's cached size (ties quota to a display cache). Owner (8 Dec 2026): a row for now.

## Clean-up

- **Routes hand `user` to `SharedDrive` methods that ignore it** (S): `getSharedDrive` (`apps/api/src/lib/drive/get-drive.ts`) returns the owner's own `Drive`, whose methods take `user`, or a `SharedDrive`, which holds its user and drops the argument (`receiveCopy` names it `_user`). So every route in `apps/api/src/routes/drive.ts` passes `user` to a slot that half its callees ignore. Give `Drive` its user when it is opened for a request, or say why not.
