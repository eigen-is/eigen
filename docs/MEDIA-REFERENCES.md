# Media References

> **TLDR:** An Eigen document refers to its embedded files (images, backgrounds, comment threads, chat attachments) by **file name**, never by path id or URL. Names are unique per folder, and the folders are fixed (`{doc}/media/`, `{doc}/chat/`, `{chat}/media/`), so a name resolves to a path id at render time through `MediaResolverProvider` (`packages/lib/src/core/drive/media-resolver.tsx`). A copied container therefore needs no rewriting, and no stored reference bakes in the API host. Not obvious from the code: an image added to Docs, Slides or Vector from a file or a paste has its stored name before its file is uploaded, a container document attached to a chat or card is the one reference by id, and a download never goes through the preview URL the image renders from.

Every Eigen document is a container, a Drive folder named like a file that holds the document's own files ([STORAGE.md](STORAGE.md#a-container-names-a-member-by-id-and-a-guest-by-address)). Its content is a Yjs document ([COLLAB.md](COLLAB.md)), or for a chat room a SQLite database ([CHAT.md](CHAT.md)), and a reference is a field in that content that names one of those files. Inserting an image, starting a comment thread and attaching a file to a message all write such a name. The sections cover why names beat ids, the fields per document kind, the one reference by id, how a name becomes an image on screen, and the sweep that deletes a file nothing names any more, which runs after Delete history and after a copy.

## A name survives a copy, a path id does not

A copy gives every file a new id but keeps its name. A reference by name therefore resolves against the copy's own files, and a copy writes each file's bytes as they are, with no Yjs rewriting ([STORAGE.md](STORAGE.md#copy-goes-anywhere-a-move-stays-in-its-mount)). A URL would also bake in the API host, which differs per deployment.

Two things keep it safe. `Mount.assertUniqueName` refuses a second live item with the same name in a folder, case-insensitively. And the folders are fixed: media in `{doc}/media/`, comment threads in `{doc}/chat/`, a chat's attachments in `{chat}/media/`. An upload that collides is renamed (`getUniqueFileName`, `apps/api/src/lib/drive/naming.ts`), so a caller stores the name the upload returned, not the one it sent. A picture that Docs, Slides and Vector put in from a file or a paste is the exception: its name is made so that no upload changes it ([§ A new picture has its stored name before its upload](#a-new-picture-has-its-stored-name-before-its-upload)).

An Office import writes its pictures without that rename, so it picks names no folder holds: the docx, pptx and xlsx readers prefix every picture with the format and a uuid of the import's own (`xlsx-<uuid>-image-1.png`, `importMedia` in `import/image-types.ts`). An import into an open document therefore lands beside its media and overwrites none, and a version restored after a replace still finds its own pictures ([EXPORT.md](EXPORT.md#a-replace-saves-a-version-first)).

## Each document kind keeps its names in fixed fields

| Document | Field | Names |
|---|---|---|
| eigendoc | `figure` node's `mediaName` | an image in `media/` |
| eigensheets | a floating image's `mediaName` (`SheetImage`) | an image in `media/` |
| eigenslides, eigenvector | `image` element's `mediaName` | an image in `media/` |
| eigenslides | a frame's `background`, image variant only | an image in `media/` |
| docs, sheets, slides, vector | `comments` card's `chatName` | a thread in `chat/` |
| eigenstickies | `tasks` card's `chatName` | a thread in `chat/` |
| docs, sheets, slides, vector, stickies | a card's `attachments` that are plain names | files in `media/` |
| eigenchat | a message's `attachments` | files in the room's `media/` |

The docs `figure` (`packages/lib/src/docs/eigendoc/nodes/figure.ts`) keeps `mediaName` as its only durable reference; `src` is filled in at render. A comment anchor is not a name: the docs `comment` mark and a canvas element's `commentCardIds` hold a card id, and the card holds the `chatName`. The infinite canvas' own `meta.background` is a color token and never names media.

## A container document is attached by id

A chat message's or a comment card's attachment (`ChatAttachment`) is either a name or an `AttachmentReference` (`packages/lib/src/types/drive-reference.ts`), which carries the owner, mount and id. A plain drive file is copied into `media/` and stored by name, because the container's ACL has to cover it for every member (`useResolveAttachments`). A container document stays a reference to the original, so the thread opens the live document rather than a copy of it. A mail draft's linked documents are the same `AttachmentReference` ([MAIL.md](MAIL.md)).

## A name resolves at render, and a miss refetches once

`MediaResolverProvider` wraps every editor, provided once by `EigenDocEditorRoute`, the route body the docs, sheets, slides, vector and stickies routes share, which also remounts the editor for another document. It resolves a name to a preview URL (`resolveMediaUrl`), a path (`resolveMediaPath`) or a thread id (`resolveChatId`) through `useFolderLookup`, the folder listing plus a refetch on a miss. A collaborator's upload reaches this tab through Yjs before the listing does, so an unknown name triggers one refetch, and only one per name, so a name that never appears can't loop. Only a name whose picture may still be uploading is asked for again, for an hour at most.

A name still absent once its own refetch settled reads as missing (`isMediaMissing`), and the docs figure and the sheets image draw it as a muted `ImageOff` instead of the loader, so a deleted file stops looking like it is still on its way. Until then they show the loader. Missing needs a known folder id: the editor routes mount the provider only after the document's listing loaded, so a null `mediaFolderId` means the document has no media folder, and a name reads as missing without a refetch. In both cases a picture that may still be uploading is not missing yet ([§ A new picture has its stored name before its upload](#a-new-picture-has-its-stored-name-before-its-upload)). A name that shows up later in the listing clears. A `pending:<uuid>` name, which a document from before 0.6.0 can hold, resolves nowhere and reads as missing. The canvas draws one dashed box for a picture on its way and a missing one.

For a file a mutation just returned, use `resolveMediaUrlByPath`: the listing still predates that write, so the by-name lookup would miss. A chat resolves its attachments the same way, through `useAttachmentSubjects` on the room's `media/` folder.

## A new picture has its stored name before its upload

In Docs, Slides and Vector a picture from a file or a paste goes into the document at once, under the name its file is then stored by. `newMediaName` (`packages/lib/src/validation/media-name.ts`) makes it from the person's own file name and a mark, such as `photo~mjq2x8k1-1a2b3c4d.png`. So the document is written once. A temporary name would need a second write when the upload lands, which a closed tab never makes and an undo takes back. The server must store the name as it is, so the mark's random half keeps it free in the folder, and `newMediaName` replaces beforehand what an upload would change and cuts the name to what a disk takes.

The other half of the mark is the time it was made, in base 36. It lets every tab tell from the document alone whether an absent picture may still be on its way: for an hour it may (`mayStillUpload`), and after that it is missing until the listing holds it. A list of running uploads in awareness would need a channel of its own, and would call a picture missing as soon as its uploader's connection drops.

`startUpload` gives the name and draws the tab's own file from a blob URL until the server's preview has decoded, so the image doesn't flash. The uploads live in a ref, so the start of one doesn't render every image again; its landing does, through state, and writes nothing to the document. An image pasted from another document has no file in this tab, so it waits for its copy in the pasting tab too. A picture copied from a slide or a drawing reaches Docs as an SVG, which goes in once the pictures it names are stored. A picture from Drive goes in once it is copied, and a slide's background once it is uploaded.

The other tabs draw the picture when their listing of `media/` holds it, and `drive:file-uploaded` refetches that listing. Two kinds of tab get no such event: a visitor's without a login, and that of a person who came in through "Anyone signed in with the link" ([ACL.md](ACL.md#share-propagation)). So `useFolderLookup` also refetches the listing every 30 s while it waits for a name that may still be uploading, and stops once the name is there or its hour is over.

An upload can fail for its tab after the server stored the file, when the connection drops before the answer arrives. So after a failure the tab that ran it reads the listing of `media/` again (`removeUnlessStored`). Only when that listing lacks the file does the tab take every image with that name out of the document, copies included: Docs as an undo step ([DOCS.md](DOCS.md#an-image-has-its-stored-name-from-the-first-write)), the canvas untracked ([CANVAS.md](CANVAS.md#one-discrete-op-is-one-undo-step)). No other tab ever removes one, because a slow upload in a colleague's tab looks the same as one that was cut off.

Accepted: a picture whose file never came can stay in the document until someone deletes it, when its tab closed during the upload or could not read the listing after a failure. Docs shows a loader for an hour and then the missing look, the canvas its dashed box. Removing it from another tab could delete a colleague's slow upload for everyone. Reopen if people keep finding such pictures.

Sheets makes no name beforehand: an image goes into the workbook once its upload has settled, under the name the upload returned, because a sheet edit is a batch in the book's log. It uploads through `useUploadFile` with its own chip of the shared upload provider (`useUpload`), which shows the progress and cancels; it never calls `startUpload`, whose blob URL nothing would read.

## A download bypasses the preview

`resolveMediaUrl` serves `/preview`, which re-encodes a raster image as WebP of at most 2560 px. So every embedded image's context menu carries `DownloadOriginalImageMenuItem` (`packages/ui/src/components/context-menu/object-menu-items.tsx`), which resolves the path and calls `downloadDriveFile` for the original bytes. Inside a document the server names that download after the uploaded file (`downloadName`, `apps/api/src/lib/drive/serve-file.ts`): without the mark, and without a number the upload added. The mark is in the name itself, so it comes off in a copied document too. The number comes off only through the row's `originalName`, which a copy doesn't take along, so there it stays. A picture still uploading or a deleted file has no path, so the row hides. Downloading is a read, so viewers get it too: the canvas object menu shrinks to the download rows, a sheets image opens its own menu instead of the cell's, and a docs figure opens Download plus the comment rows ([COMMENTS.md](COMMENTS.md#a-docs-image-opens-its-own-menu-and-paints-its-own-mark)).

## The clipboard carries ids, the document stores names

The clipboard is transient, so its image item carries the source's path ids to find and download the file. On paste into another container the image re-uploads, in Docs, Slides and Vector under a name made beforehand, while Sheets stores the name the upload returned ([CLIPBOARD.md](CLIPBOARD.md#a-pasted-image-re-uploads-as-the-pasting-user)).

## A file stays until Delete history or a copy, and then only while the state names it

A delete in a document drops only the name, so an undo or a version restore brings the image back. Nothing removes a file on its own: a document only shrinks when its owner deletes its history. A sweep that ran by itself, such as after every close, would need a record of what each version names, a fence against edits while it reads, and checks against a trash or a restore in flight; running it only when no version is left needs none of them. Two moments run the sweep (`sweepDocument` and `sweepCopy`, `apps/api/src/lib/drive/sweep.ts`): Delete history, once the versions are gone ([STORAGE.md](STORAGE.md#delete-history-deletes-the-versions-and-then-sweeps-at-once)), and a Drive copy, on each document it made ([STORAGE.md](STORAGE.md#copy-goes-anywhere-a-move-stays-in-its-mount)). With no version left, or none copied, only the current state can bring a file back, so the sweep keeps a file in `media/` while that state names it, through any field in the table, a card's fields only while the card is in use, such as anchored in the content ([COMMENTS.md](COMMENTS.md#each-app-anchors-a-card-in-its-own-content)). Delete history also keeps a file younger than 72 hours by its `createdAt` (`SWEEP_GRACE_DAYS` in `@workspace/lib/constants/sweep`, which its dialog names too), because an upload can land before the edit that names it reaches the server, and a tab that was offline may still hold that edit. A copy keeps no young file, but deletes only a file it wrote itself, known by the ids the copy returns. A listing of the target folder shows a copy while it lands, so an image someone adds to it before the sweep runs stays. A file whose `createdAt` is null reads as now (`Mount.toDrivePath`), so it never ages. The same sweep removes a comment thread in `chat/` that no card in use names and nobody wrote in for 72 hours ([COMMENTS.md](COMMENTS.md#delete-history-and-a-copy-remove-a-thread-nothing-names)), and runs again inside each thread it keeps, where a file no message names goes.

An SVG in `media/`, such as a pasted canvas selection, names its sibling images through `eigen-media:` hrefs, which the preview inliner resolves at serve time ([CLIPBOARD.md](CLIPBOARD.md#the-svg-names-its-images-never-their-bytes)). The inliner resolves names only for an SVG directly in a collab document's `media/` folder, and builds in only a sibling whose stored type is an image, since whoever wrote the SVG picks the names; a loose SVG elsewhere in Drive resolves none ([PREVIEWS.md](PREVIEWS.md#an-svg-builds-in-only-the-images-beside-it-in-a-documents-media)). A kept SVG keeps those siblings too, to the depth the inliner reads (`withSvgSiblings`, `apps/api/src/lib/preview/svg-media-inline.ts`), or the drawing would show blank images. The walk starts from every file the sweep keeps, so an SVG that only the grace keeps, such as one pasted a moment ago, keeps the old images it draws. Each name is matched by its folded form against the `media/` listing, because a lookup by name on a bucket or a `local-key` mount folds only ASCII case.

## The sweep reads the state once and deletes nothing more after a failure

The sweep lists `media/` and `chat/` first and stops when no file is old enough and no thread is there. Otherwise it reads the current state in a `references` transform job ([DOCUMENT-CONTENT-LAYER.md](DOCUMENT-CONTENT-LAYER.md#the-references-reader-names-the-parts-a-state-uses)) from the same `data.db` read an export makes (`captureCollabSource`). That read sees every edit an open document has saved, because each Yjs update is a row as it happens, so an open and a closed document read the same way. It deletes the unnamed files and idle threads through `Mount.deletePath`, so the folder sizes and the quota follow, then the `comments.db` rows of the threads that are gone, then sweeps each kept thread.

It takes no lock and checks no fence. An edit that names an old file again between the read and the delete, such as another tab's undo of an image delete, finds the file gone. The Delete history dialog says what you deleted is removed now. Any failure, such as a reader that throws, an SVG it can't read or a busy transform process, logs and deletes nothing more, so a sweep can keep a file but never deletes one the state names.

## See also

- [STORAGE.md](STORAGE.md): container layout and copy
- [CLIPBOARD.md](CLIPBOARD.md): the image item and re-upload
- [COMMENTS.md](COMMENTS.md) and [CHAT.md](CHAT.md): cards, threads and attachments
