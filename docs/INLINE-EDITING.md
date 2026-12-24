# Inline File Editing in Drive

> **TLDR:** Drive edits plain text files in place at `/drive/edit/:ownerId/:mountId/:pathId`, a Markdown file as well as a `.txt` or source code, all as raw text in one CodeMirror 6 editor. The server side is `apps/api/src/routes/editor.ts` over `apps/api/src/lib/drive/inline-edit.ts`, the client `apps/drive/src/components/editor/`. Not obvious from the code: a `.md` edits as text on purpose, saving is explicit with no auto-save, a save is guarded by the file's etag rather than a lock, and what is editable is exactly what has a text preview.

A plain file is not an Eigen document. It has no Yjs document behind it ([COLLAB.md](COLLAB.md)), so two people editing it at once don't see each other's changes. The editor loads the whole file and writes the whole file back on save. The file lives in a mount like any upload ([STORAGE.md](STORAGE.md#a-mount-is-a-paths-table-over-one-of-three-backends)), the Drive ACL decides who may edit it ([ACL.md](ACL.md)), and a save counts against the mount's quota ([QUOTA.md](QUOTA.md)).

## A file opens read-only, and Edit needs write access

Drive opens a file at the inline-edit route when `isInlineEditable(mimeType, name)` accepts it (`getDriveItemUrl`). The page starts in view mode, which renders the server's text preview, the same body the Drive preview shows. The preview stops at 1 MiB ([PREVIEWS.md](PREVIEWS.md)) and the editor at 5 MiB, so a file between the two shows "This file is too large to preview." in view mode and still opens in Edit. The Edit button shows only when `useCheckPermissions` reports write access and `GET /editor/.../content` has answered with the text. Edit mode mounts the editor on that content. The page is `TextFilePage` (`text-file-page.tsx`), and it loads the edit page, `CodeEditor` (`code-editor.tsx`), lazily on the first Edit.

Until the file's own row has loaded, the route shows the status screen the Eigen documents use (`EigenDocRouteStatus`): the loader, or why the load failed with **Try again**. A 403 offers to request access instead. A file that is gone reads as not found, because the path route answers a missing path with null, not with a 404. A file already open stays when a later read fails, since its editor may hold unsaved text. Another file at the route opens its own page (`key={path.id}`), so an editor's text and etag never move to another file.

## The crumbs read the file's own chain

The view toolbar asks for the breadcrumb of the file itself, not of its folder, and draws it with `DriveBreadcrumb`, the folder list's component. The server cuts another owner's chain at the first folder the viewer can't read (`SharedDrive.breadCrumb`), so a file shared on its own has a folder whose chain is empty to that viewer. The folder's chain would leave only the file name. How a cut chain leads is the crumb row's own rule ([LAYOUT.md](LAYOUT.md#one-drivecapabilities-value-gates-every-drive-action)).

## Closing a file shared on its own returns to Shared with me

Closing goes to the file's folder, unless the file heads its own chain: then the viewer can't read the folder, and the folder route would only show a request for access. The edit route reads the same breadcrumb query as the toolbar and goes to Shared with me instead.

## One list decides what is editable

A file is editable when the preview has a text mode for its bytes: `isInlineEditable` (`packages/lib/src/constants/preview.ts`) asks `getBytesTextPreviewMode`, so the editor opens exactly what previews as text. That is a Markdown, plain-text or code extension, or any `text/*` mime, so a `.tsv` opens in the editor too. A vCard, a calendar and a saved message (`.vcf`, `.ics`, `.eml`) are refused whatever their mime, because those preview as cards, events and a message in their own viewers. The client asks it to choose the edit route, and the server asks it on read and on save, answering 400 for a file it refuses. The save checks too, because otherwise a write collaborator could overwrite a binary, such as a container's `data.db`, with text.

## A read refuses bytes it can't round-trip

The read decodes with strict UTF-8 (`TextDecoder` with `fatal: true`) and answers 400 on invalid bytes. A lossy decode would replace them silently, and the next save would write the replacements back over the file. Such a file still opens in view mode, without an Edit button, because the preview decodes loosely and saves nothing. Read and save share one 5 MiB cap (`MAX_INLINE_EDIT_SIZE`), so a save never produces a file the next open would refuse.

## A Markdown file edits as text, byte for byte

The read answers the file's whole text, a `---` frontmatter block included, and the save writes the text it gets as it is. So a save changes only what the user typed, down to the line endings and the final newline. CodeMirror keeps no line ending of its own, so the editor reads the file's from the text it opened and writes every line break with it (`lineEnding`). A file with mixed endings settles on the more common of LF and CRLF at its first save. A lone CR counts only in a text without any LF, since a progress bar leaves strays in a log. A UTF-8 byte order mark survives too: the read keeps it (`ignoreBOM`), and the editor holds it outside the text, where a character typed at the start would land before it, and puts it back first on save. Enter indents a new line with a tab when most of the file's indented lines start with one, and with spaces otherwise (`indentation`). CodeMirror highlights Markdown by the file's extension, its frontmatter as YAML (`yamlFrontmatter`) so the block's closing `---` doesn't read as a heading, and view mode shows it rendered. Accepted: no formatting toolbar for a `.md`. A rich editor over a text format turns the file into its own tree and writes the whole tree back on save: on 1,129 real Markdown files, this repo's docs and npm READMEs, one edit and a save through Tiptap and `tiptap-markdown` lost something in 713. Reopen only with an editor that writes back each block the user didn't touch as its own source lines.

## A save is guarded by the file's etag, not a lock

The content GET answers the file's etag beside its text, the same validator a download and WebDAV give (`computeEtag`): the content hash, or an id, `updatedAt` and size triple for a row with no hash. The save sends it back as `expectedEtag`, one etag compared as it is. The route's schema refuses `*` or a list with a 422, so neither can act as force. When the file has changed since, the save writes nothing and answers `{ conflict: true }` with the current etag. `ConflictDialog` then offers Overwrite (the same save with `force`), Reload or Download your version. A save that lands answers the etag its write committed under the file's lock, and the next save sends that one. Read from the row after the lock, it could be the etag of a WebDAV PUT that landed right after, and the next save would overwrite that PUT. The hash changes whenever the bytes do, where `updatedAt` has second precision: compared on `updatedAt`, a save landing in the same second as the write the editor loaded would pass and overwrite it. A row with no hash keeps that weakness until its first overwrite, which stores one. A save with no etag and no `force`, from a tab opened before the editor sent one, is a conflict too, so its Download and Overwrite keep the user's edits. A tab still on 0.5.2 sends a Markdown file's frontmatter in a field of its own, and the schema refuses that field with a 422, as a save that ignored it would drop the block from the file.

`saveEditableContent` answers in the order a user can act on: a reader's save is a 403, a stale save a conflict, and only then does `enforceMountQuota` run with the new size and the old one, so a save can also fail on quota. Checked the other way round, a reader or a stale save on a full mount would be told the drive is full. It ends in `Drive.writeFileContent`, which records the save in the file's history as `edited`, and the route reaches the drive through `getSharedDrive`.

That first etag check only answers early. The one that decides runs again inside the file's path lock and the tree lock, in `Mount.writeFileFromTemp`, which throws a `StaleWriteError` the save turns into the conflict answer and WebDAV into a 412. A WebDAV PUT's `If-Match` goes down the same way ([WEBDAV.md](WEBDAV.md)). Every overwrite, an upload or a WebDAV PUT as well as a save, checks there that the file is not in the trash, and answers 404 before any byte lands. Checked before the path lock, two saves from one etag would both pass and the last would silently win. Checked before the tree lock, a save could wait behind a folder's trash and then write into the trashed file. On `s3` and `local-key` the tree lock is no lock, so a trash can still land during a long upload: the row write then records the new size and hash, so the row matches its object, and answers 404. That 404 skips the thumbnail, so once the file is restored from the trash it shows its new bytes under its old thumbnail until its next write.

## Saving is explicit

There is no auto-save: the file changes on disk only when the user saves. `use-editor-save.ts` owns the whole save story:

- `Mod+S` saves and stays in edit mode. The toolbar's Save runs the same save, then returns to view mode. `Mod+S` is off while a dialog is open ([LAYOUT.md](LAYOUT.md#document-keymaps-stand-down-while-a-dialog-is-open)), and does nothing while a save runs, so it never sends the etag the running save is about to replace.
- A save that lands puts the text it sent and its new etag into the editor's content query (`useFileSave`), so Edit right after Save opens the saved text with no read of the file. It cancels a read under way first, such as a window focus's, whose late answer would put the old text and etag back.
- A `LeaveGuard` asks while the buffer is unsaved or a save runs before any navigation, the **‹ Files** back and a sidebar link alike, and before a reload or a closed tab.
- Cancel leaves edit mode without navigating. While the buffer is unsaved it asks "Discard changes?" first, a `ConfirmDialog` with the shared wording, whose Keep editing puts the caret back in the text; when it is clean it leaves at once. Cancel stays live while a save runs, unlike a dialog's: the save is the toolbar's, not a form's, and a slow one shouldn't hold the user in the editor. It asks then too, since the save may still fail and the text would go with the editor.
- A conflict response opens `ConflictDialog`. Its Overwrite ends where the save that met the conflict would have: after the toolbar's Save it returns to view mode, after `Mod+S` it stays.

## The editor hosts the find bar

The editor implements the `DocSearchController` contract with `use-codemirror-search-controller.ts`, which matches the raw text with the same `buildSearchRegex` as the other editors. Its painting and its change listener are one extension the view is created with. See [IN_DOCUMENT_SEARCH.md](IN_DOCUMENT_SEARCH.md).

## The editor draws in the theme's colors

`CodeEditor` styles CodeMirror with `EditorView.theme` over the theme's CSS variables, such as `--background`, `--foreground`, `--muted-foreground` and `--selected`, and the code font `--font-mono` at the size view mode and the quick preview draw a file's code (`CODE_FONT_SIZE`, 11pt × 0.85, about 12.5px), so light and dark follow the app with no JavaScript. The highlighting is a `HighlightStyle` over `@lezer/highlight`'s tags, colored with tokens, such as `--destructive` for a keyword and `--success` for a string; names, types and properties keep the text color. View mode's code blocks keep the preview's own colors, always dark (`eigen-prose.css`), so in light mode the two modes color code differently.

## See also

- [PREVIEWS.md](PREVIEWS.md): the text preview view mode renders
- [QUOTA.md](QUOTA.md): what `enforceMountQuota` counts
