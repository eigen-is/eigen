# Drive: TODO

The backlog for Drive: its routes, the mount layer under them and the Drive app. [STORAGE.md](STORAGE.md) describes how Drive stores and changes paths, [SOFT-DELETE.md](SOFT-DELETE.md) its trash and [ACL.md](ACL.md) its sharing. Data-loss and security bugs, and work shared across apps, are in [ROADMAP.md](ROADMAP.md).

**Legend**: Effort: S / M / L / XL (rough T-shirt size).

## Features

- **Upload a whole folder** (S–M): The browser's upload takes files only, so a folder with subfolders has to go over WebDAV. Take a dropped or chosen folder and make its subfolders.

## Speed

- **A bulk action in Drive sends one live event per item** ([SSE.md](SSE.md#a-burst-of-drive-events-refetches-an-open-listing-once)) (M): A 10,000-item move sends 10,000 `drive:*` events to every tab of every member, and each tab refetches its open listings at most every `BURST_MAX_WAIT_MS` (5 s) while the burst lasts (`handleDriveSSEvent` in `packages/lib/src/core/drive/sse-handlers.ts`). Owner (8 Dec 2026): Drive follows Mail's event design, in its own unit. A mail event carries the changed row and the lists patch from it ([MAIL.md](MAIL.md#the-list-pages-by-keyset-and-patches-every-change)), and a change of more than 200 messages is one event that names only the account ([SSE.md](SSE.md#a-mail-event-reaches-the-mailboxs-owner-or-its-team)). Copy Mail's lesson from the start: every cache patch goes through one helper that keeps a pending invalidation (`patchCached` in `packages/lib/src/core/bulk.ts`).

- **A copy outside one bucket streams every file through a temp file and hashes it** (S–M): `copyFile` (`apps/api/src/lib/mount/copy.ts`) lets the bucket copy a file within one s3 mount, with no hash on the copy, and streams every other file into a temp file through `writeTempWithHash`, a copy on a local disk included, where a clone (APFS) would be near free. Two s3 mounts on one endpoint and credentials could use CopyObject across buckets, and a local mount could clone straight to its key and store no hash, as the bucket copy does.

- **A copy copies a folder's items one at a time** (S–M): `copyTree` (`apps/api/src/lib/mount/copy.ts`) writes each child in turn, each file through a temp copy, so a folder of many small files copies at the speed of one. Copy children at once under one bound for the whole tree, so a deep folder never opens thousands of streams, and give the event loop a turn inside each copy's slot, as an upload does ([STREAMING_UPLOADS.md](STREAMING_UPLOADS.md#each-file-part-streams-to-a-temp-file)).

## Bugs and small fixes

- **An upload of many files doesn't say which one failed** (S–M): When one file of a request fails, `Drive.uploadFiles` keeps the files that did arrive and answers with the first error alone, so the user has to compare the folder with their own files. Answer with the names that failed.

- **A half-typed word can miss the file** (M): `meeti` and `meetin` don't find `Meeting.txt`, because the index stores the stem `meet` (`porter` in `apps/api/src/lib/mount/db-config.ts`). Without `porter` a half-typed word is found, but `meetings` no longer finds `Meeting.txt`. A tokenizer change is a migration that rebuilds the index of names and of bodies, and mail and comment search use the same tokenizer, so decide it for all of them.

- **A letter with two accents isn't found without them** (S): `ke hoach` misses `Kế hoạch.docx`, because `unicode61` strips only one accent by default. `remove_diacritics 2` strips both. It is a tokenizer change too, so it needs the same migration as the row on half-typed words, for names and bodies, and mail and comment search have the same limit.

- **The file picker shows two rows as picked** (S, a design choice): In a picker that takes one file, pick a file and press an arrow key onto the folder beside it: both rows have the same stripe and wash, so nothing says that **Select** takes the file while Enter opens the folder. Drive's own list needs the wash under the cursor (`moveCursor` in `use-keyboard-list-navigation.ts`), so only the picker would draw the cursor's row with the stripe alone.

- **The arrow keys don't walk the list after a click on the view button that is already on** (S): Click **List view** in the list, and the focus stays on the button, where the arrows move between the two view buttons. A click on a row or on any empty place gives the list its keys back. A switch of view does hand the focus over, because the new view takes it as it mounts (`useKeyboardListNavigation`), but here nothing mounts and the hook takes the focus back only from the page's body. Hand it to the list from the toggle in `drive-list.tsx`.

- **A chat's red dot shows only in its folder** (S): **All chats**, Recent, Watched and the shared lists show no dot on an unread chat, nor on a document with an unread comment. Only the folder route (`fs.$ownerId.$mountId.$pathId.tsx`) passes `unreadPathIds` to `DriveLayout`. Let `DriveLayout` ask `useUnreadChatIds` itself, so every listing has it.
