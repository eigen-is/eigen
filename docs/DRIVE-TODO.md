# Drive: TODO

The backlog for Drive: its routes, the mount layer under them and the Drive app. [STORAGE.md](STORAGE.md) describes how Drive stores and changes paths, [SOFT-DELETE.md](SOFT-DELETE.md) its trash and [ACL.md](ACL.md) its sharing. Data-loss and security bugs, and work shared across apps, are in [ROADMAP.md](ROADMAP.md).

**Legend**: Effort: S / M / L / XL (rough T-shirt size).

## Features

- **Shared by me lists items that are only public** (S): `Drive.getSharedPathsByMe` (`apps/api/src/lib/drive/drive.ts`) lists the paths with an ACL, so an item whose only sharing is "Anyone with the link" or "Anyone signed in with the link" is missing from Drive's **Shared by me**. List a path whose `visibility` is not `private` too ([ACL.md](ACL.md#a-public-link-opens-a-path-to-anyone-without-a-login)).

- **Decide whether Drive keeps a rich editor for `.md` files** (S to decide): Edit on a `.md` opens `MarkdownEditor`, a second rich-text editor beside Docs, with its own toolbar, link prompt and Markdown conversion, and no collaboration. A rich editor over a text format rewrites the file on every save, which is the cause of the lossy save below. Choose between keeping it and fixing the save, editing `.md` as text in the code editor beside the preview, or moving rich editing of Markdown to Docs once Docs imports and exports it. Owner (19 Dec 2026): not sure the editor fits Drive.

## Speed

- **A bulk action in Drive sends one live event per item** ([SSE.md](SSE.md#a-burst-of-drive-events-refetches-an-open-listing-once)) (M): A 10,000-item move sends 10,000 `drive:*` events to every tab of every member, and each tab refetches its open listings at most every `BURST_MAX_WAIT_MS` (5 s) while the burst lasts (`handleDriveSSEvent` in `packages/lib/src/core/drive/sse-handlers.ts`). Mail now sends the changed row in its event, and its lists patch from it ([MAIL.md](MAIL.md#the-list-pages-by-keyset-and-patches-every-change)). Owner (8 Dec 2026): Drive follows Mail's event design once Mail's is on `develop`, in its own unit: events carry the changed row and the client patches its listings. Mail has the same row for its chunks ([KNOWN-ISSUES.md](KNOWN-ISSUES.md#mail), "A bulk action sends one live event per message"), so design one batched event shape for both. Copy Mail's lesson from the start: every cache patch goes through one helper that keeps a pending invalidation (`patchCached` in `packages/lib/src/core/bulk.ts`).

- **An upload of many files holds the event loop for seconds** (M): Drive's Upload sends every chosen file in one multipart POST (`uploadFiles` in `packages/lib/src/core/drive/upload.ts`). On a Docker install (8 Dec 2026), uploads of 200 small files per request, four at a time, kept `/health` waiting up to 6.9 s (19 s before the bulk branch). The cause is not attributed yet: measure the multipart parse and the per-file write in `Drive.uploadFiles` with `countLoopTurns` (`apps/api/src/test/setup.ts`) first.

- **A copy outside one bucket streams every file through a temp file and hashes it** (S–M): `copyFile` (`apps/api/src/lib/mount/copy.ts`) lets the bucket copy a file within one s3 mount, with no hash on the copy, and streams every other file into a temp file through `writeTempWithHash`, a copy on a local disk included, where a clone (APFS) would be near free. Two s3 mounts on one endpoint and credentials could use CopyObject across buckets, and a local mount could clone straight to its key and store no hash, as the bucket copy does.

- **A copy copies a folder's items one at a time** (S–M): `copyTree` (`apps/api/src/lib/mount/copy.ts`) writes each child in turn, each file through a temp copy, so a folder of many small files copies at the speed of one. Copy children at once under one bound for the whole tree, so a deep folder never opens thousands of streams.

## Bugs and small fixes

- **Two quick Mod+S saves in a Drive text file can answer a conflict** (S): `doSave` (`apps/drive/src/components/editor/use-editor-save.ts`) sends the etag it loaded; a Mod+S after a keystroke while the first save is in flight sends the same etag, so the server answers a conflict and the user sees "File conflict" against their own save. Chain a save onto the one in flight, as Mail's `useDraft` does with its `inFlightRef`, so it sends the etag the first save got back.

- **A save in the markdown editor rewrites the whole `.md` file and loses parts of it** (M): After any edit, `MarkdownEditor` writes the whole document through `tiptap-markdown`, and switching to source mode does the same. On 19 Dec 2026, of 1,129 real files (this repo's docs and npm READMEs) opened and saved after one edit, 1 came back unchanged and 713 lost something. The losses: a line that ends in a link, bold, code or an image is glued to the next word; the link around an image (a README badge); links and bold around inline code; HTML tags and comments; `> [!NOTE]` and footnotes, which get escaped; `\|` in a table cell; an image alone in a table cell; and a `<url>` with `~` or `_(`. Hand wraps, reference links, escapes and the final newline change in nearly every file. Fixing only the `<url>` escape and making `Image` inline still leaves 584 files with a loss. A prototype that writes back each untouched block's own source lines kept 728 files byte for byte, but it wrote some HTML twice; it needs a stricter design plus a few serializer fixes for the blocks a user did edit. Wait for the decision on the rich editor under Features.

- **The markdown editor loads remote images** (S): Opening a shared `.md` tells the image's server who opened it and when, which the preview prevents. `MarkdownEditor` (`apps/drive/src/components/editor/markdown-editor.tsx`) uses TipTap's plain `Image`. Show a placeholder until the reader asks, as Mail does, and keep the address in the file. Take this one first.

- **A child of a public folder reads Restricted in its own dialog** (S): General access (`DriveAccessListEdit`, `packages/ui/src/components/drive/drive-access-list-edit.tsx`) shows only the item's own setting, though anyone with the folder's link can open it. Show what it inherits and from which folder, as the dialog does for people.

- **Search lets a recent body hit outrank an exact name match** (S): The index ranks names first (`apps/api/src/lib/mount/search-index.ts`), then `Drive.search` and `aggregate.ts` sort by date again. Merge by rank, and by date only inside one; the rank has to travel with each result through the relay for ⌘K.

- **The file picker opens any folder the arrow keys land on after a pick** (S): With a file picked, every arrow move counts as a select (`useDriveItemController`), and `DriveBrowser.handleItemClick` opens a folder on select. A key should select a folder, and only Enter or a click open it.

## Clean-up

- **Routes hand `user` to `SharedDrive` methods that ignore it** (S): `getSharedDrive` (`apps/api/src/lib/drive/get-drive.ts`) returns the owner's own `Drive`, whose methods take `user`, or a `SharedDrive`, which holds its user and drops the argument (`receiveCopy` names it `_user`). So every route in `apps/api/src/routes/drive.ts` passes `user` to a slot that half its callees ignore. Give `Drive` its user when it is opened for a request, or say why not.
