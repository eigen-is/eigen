# Drive: TODO

The backlog for Drive: its routes, the mount layer under them and the Drive app. [STORAGE.md](STORAGE.md) describes how Drive stores and changes paths, [SOFT-DELETE.md](SOFT-DELETE.md) its trash and [ACL.md](ACL.md) its sharing. Data-loss and security bugs, and work shared across apps, are in [ROADMAP.md](ROADMAP.md).

**Legend**: Effort: S / M / L / XL (rough T-shirt size).

## Features

- **Upload a whole folder** (S–M): The browser's upload takes files only, so a folder with subfolders has to go over WebDAV. Take a dropped or chosen folder and make its subfolders. Do the row on uploads of many files under Speed first, since a folder brings thousands at once.

## Speed

- **A bulk action in Drive sends one live event per item** ([SSE.md](SSE.md#a-burst-of-drive-events-refetches-an-open-listing-once)) (M): A 10,000-item move sends 10,000 `drive:*` events to every tab of every member, and each tab refetches its open listings at most every `BURST_MAX_WAIT_MS` (5 s) while the burst lasts (`handleDriveSSEvent` in `packages/lib/src/core/drive/sse-handlers.ts`). Mail now sends the changed row in its event, and its lists patch from it ([MAIL.md](MAIL.md#the-list-pages-by-keyset-and-patches-every-change)). Owner (8 Dec 2026): Drive follows Mail's event design once Mail's is on `develop`, in its own unit: events carry the changed row and the client patches its listings. Mail has the same row for its chunks ([KNOWN-ISSUES.md](KNOWN-ISSUES.md#mail), "A bulk action sends one live event per message"), so design one batched event shape for both. Copy Mail's lesson from the start: every cache patch goes through one helper that keeps a pending invalidation (`patchCached` in `packages/lib/src/core/bulk.ts`).

- **An upload of many files holds the event loop for seconds** (M): Drive's Upload sends every chosen file in one multipart POST (`uploadFiles` in `packages/lib/src/core/drive/upload.ts`). On a Docker install (8 Dec 2026), uploads of 200 small files per request, four at a time, kept `/health` waiting up to 6.9 s (19 s before the bulk branch). The cause is not attributed yet: measure the multipart parse and the per-file write in `Drive.uploadFiles` with `countLoopTurns` (`apps/api/src/test/wait-test-helpers.ts`) first.

- **A copy outside one bucket streams every file through a temp file and hashes it** (S–M): `copyFile` (`apps/api/src/lib/mount/copy.ts`) lets the bucket copy a file within one s3 mount, with no hash on the copy, and streams every other file into a temp file through `writeTempWithHash`, a copy on a local disk included, where a clone (APFS) would be near free. Two s3 mounts on one endpoint and credentials could use CopyObject across buckets, and a local mount could clone straight to its key and store no hash, as the bucket copy does.

- **A copy copies a folder's items one at a time** (S–M): `copyTree` (`apps/api/src/lib/mount/copy.ts`) writes each child in turn, each file through a temp copy, so a folder of many small files copies at the speed of one. Copy children at once under one bound for the whole tree, so a deep folder never opens thousands of streams.

## Bugs and small fixes

- **A half-typed word can miss the file** (M): `meeti` and `meetin` don't find `Meeting.txt`, because the index stores the stem `meet` (`porter` in `apps/api/src/lib/mount/db-config.ts`). Without `porter` a half-typed word is found, but `meetings` no longer finds `Meeting.txt`. A tokenizer change is a migration that rebuilds the index of names and of bodies, and mail and comment search use the same tokenizer, so decide it for all of them.

- **A letter with two accents isn't found without them** (S): `ke hoach` misses `Kế hoạch.docx`, because `unicode61` strips only one accent by default. `remove_diacritics 2` strips both. It is a tokenizer change too, so it needs the same migration as the row on half-typed words, for names and bodies, and mail and comment search have the same limit.

- **A `.md` preview shows its frontmatter as a heading** (S): The text preview (`apps/api/src/lib/preview/text-preview.ts`) hands a leading `---` YAML block to markdown-it, which reads it as a rule and a setext heading, so `title: Test` shows as a bold line at the top. Render the block apart, as a code block or a small table as GitHub does, or leave it out of the preview.

- **The file picker opens any folder the arrow keys land on after a pick** (S): With a file picked, every arrow move counts as a select (`useDriveItemController`), and `DriveBrowser.handleItemClick` opens a folder on select. A key should select a folder, and only Enter or a click open it.
