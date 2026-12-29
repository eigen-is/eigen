# Document Content Layer

> **TLDR:** The server reads Eigen documents to export them, preview them and index them for search, and writes docs, sheets and decks to import a file into them. `apps/api/src/lib/document/` holds a reader for every Eigen document type and a writer for docs, sheets and decks. The heavy readers run in a child process, off the API's event loop, and import parses its file there too. **A replacing writer doesn't merge**: an import that replaces a document someone is editing discards their pending work, so it saves a version first. An inserting writer, a deck's new slides or a workbook's new tabs, arrives like a peer's edit.

Most of the time the server does not look inside a document. A collab document is Yjs data that the browsers edit, and the server only relays and stores it ([COLLAB.md](COLLAB.md)). Four features need the content as content. Export turns a document into a file such as DOCX, ODT, PDF or SVG ([EXPORT.md](EXPORT.md)). Preview renders what Drive shows of a file before it is opened ([PREVIEWS.md](PREVIEWS.md)). Search pulls the text out for its content index ([SEARCH.md](SEARCH.md)). Import turns an Office file (`.docx`, `.xlsx`, `.pptx`) or an OpenDocument one (`.odt`, `.ods`, `.odp`) into a doc, sheet or deck: a new one, or into an open one, beside its content or in place of it.

A reader turns a stored document into plain data: a doc into ProseMirror JSON (the editor's document tree), a sheet into its cells, a slide deck or drawing into a scene of elements. A writer goes the other way, for docs, sheets and slide decks.

A collab document is stored as compressed Yjs blobs in the `data.db` of its container, the Drive folder that holds the document. Materializing it means applying those blobs to a fresh `Y.Doc` in memory, and that costs CPU in proportion to the document's size. So the heavy work runs in a transform process, a separate Bun process that keeps it off the event loop every other request shares ([DOCUMENT-TRANSFORMS.md](DOCUMENT-TRANSFORMS.md)). The main thread copies the blobs out, and the transform builds the `Y.Doc` and runs the reader. A transform has no Mount, the object through which Drive reaches a mount's files and databases ([STORAGE.md](STORAGE.md#a-mount-is-a-paths-table-over-one-of-three-backends)). That is why a reader takes a `Y.Doc` and never a Mount. Search is the exception for two types: a stickies board is small and a chat is not Yjs at all, so it reads both on the main thread. A board's preview renders in the transform process, as every document's does.

Two details surprise people: every sheets read computes what nobody computed, for at most 10 s ([§ The sheets reader](#the-sheets-reader-lands-the-log-and-computes-what-nobody-computed)), and a replace into an open document drops what its editors had pending ([§ A replace doesn't merge](#a-replace-doesnt-merge-an-insert-arrives-as-a-peers-edit)).

## A reader takes a Y.Doc, never a Mount

| Type | Reader | Returns | Writer |
|---|---|---|---|
| `.eigendoc` | `readEigendocFromDoc`, `readEigendocPage`, `readEigendocStyle` (`doc.ts`) | ProseMirror `JSONContent`, the `PageSetup`, the `NormalStyle` | `commitEigendocImport` |
| `.eigensheets` | `readBook` (`sheets.ts`) | the `Workbook`, or the `RefusalKey` of why none loads | `writeBookSnapshot`, an insert's `insertSheetsBatch` |
| `.eigenslides` | `readVectorFromDoc` (`packages/lib/src/vector/read-vector.ts`) | `VectorScene` | `replaceSlidesInYjs`, `insertSlidesIntoYjs` (`slides.ts`), for the pptx and odp imports |
| `.eigenvector` | `readVectorFromDoc` | `VectorScene` | none |
| `.eigenstickies` | `readBoard` (`packages/lib/src/core/collab/yjs-utils.ts`) and `readCard` (`packages/lib/src/core/comments/read-card.ts`), for the preview | the columns in order with their card ids, and one `CommentCard` | none |
| | `readStickiesContent` (`stickies.ts`, main thread), for search | card and column text | none |
| `.eigenchat` | `readChatContent` (`chat.ts`, main thread) | the newest messages as text | none |

The caller captures the blobs with `captureCollabSource`, and the transform hands the `*FromDoc` reader the `Y.Doc` it built ([DOCUMENT-TRANSFORMS.md](DOCUMENT-TRANSFORMS.md)). No transform reads a persisted collab document on the main thread. Tests read through the same pipeline with the `readPersistedDoc` fixture. `COLLAB_DOCUMENT_TYPES` (`collab-types.ts`) maps a drive mime to the transform's document type, and preview and search both dispatch off it. A board is in the map for its preview, so `extractText` picks out a board before it sends a document to the transform.

## The canvas reader lives in packages/lib

`readVectorFromDoc` serves both canvas types and reaches the API over the React-free `./vector` subpath. The editor and the server share it because it is the scene's trust boundary ([CANVAS.md](CANVAS.md#the-reader-is-the-trust-boundary)). The deck writer reads its update back through it before writing, and writes through the same package's `write-vector.ts` ([SLIDES.md](SLIDES.md#the-deck-writer-inserts-under-fresh-ids-and-only-a-replace-clears-the-deck)). A drawing has no writer.

## Capture holds the database only while it reads

Capture reads the container's `data.db` inside `mount.withDatabase`, and so do the stickies and chat readers. A live collab session may share that instance, so a reader never closes it itself: it lets go, and the database closes after its idle time once no holder is left ([DATABASE.md](DATABASE.md#a-reader-holds-a-container-database-only-while-it-runs)).

## The caller checks access

The layer takes a resolved Mount and `DrivePath` and assumes the caller already checked access. Routes do that through `getSharedDrive(ownerId, user)`.

## Search reads a board and a chat on the main thread

`readStickiesContent` and `readChatContent` serve only the search extract, and both are cheap. `readStickiesContent` materializes the board's small Y.Doc directly. Chat's `data.db` is relational, not a Yjs log, so `readChatContent` walks the newest messages a page at a time on the same `createdAt` index `getMessages` uses, and stops when the text reaches `capBytes`. Each line starts with its author's name and email, so a Drive search finds a chat by either. The cap is a parameter because the extract indexes about 100 KB per file ([SEARCH.md](SEARCH.md#documents-are-extracted-by-the-readers-export-and-preview-use)).

## The sheets reader lands the log and computes what nobody computed

`readBook` loads the snapshot's book through the engine's `loadBook` and lands the log's batches on it, as the editor does ([SHEETS.md](SHEETS.md#the-log-holds-batches-as-text-and-an-entry-that-is-no-batch-reads-as-none)). A document with no snapshot starts from the blank book, the base the editor recorded its first edits against, so a workbook nobody edited exports as one blank sheet. A snapshot no book loads from has no book: `readBook` answers its `RefusalKey`, the export answers 409 and the preview and the search extract give nothing.

The read then computes what nobody computed for at most 10 s ([SHEETS.md § A server read computes only what nobody computed](SHEETS.md#a-server-read-computes-only-what-nobody-computed)). Past that the formulas keep the values they last held and the reader adds the `recalc-failed` warning `UNSETTLED_BOOK`, so a read never fails on it.

## The references reader names the parts a state uses

`documentReferences` (`references.ts`) returns what a document's current state names among its own parts: the files in its `media/` folder and the comment threads in its `chat/` folder. The sweep after Delete history and after a copy keeps only those ([MEDIA-REFERENCES.md](MEDIA-REFERENCES.md#a-file-stays-until-delete-history-or-a-copy-and-then-only-while-the-state-names-it)). A name it misses would delete a part in use, so it errs toward more names. A throw means "delete nothing".

Media come from `mediaNamesIn` over every content root: a doc's body and every band, a canvas's elements and its frame pictures (`sceneMediaNames`), a workbook's floating images. A card's attachment that is a name is a file in `media/` too. Only a card in use counts, by its host's rule: a doc's `comment` mark or a node's `commentCardId` in any fragment (`commentCardIdsIn`), a canvas card that an element anchors or that is not marked deleted (`activeCommentCardIds`), a sheet's `comment` record, and a stickies card some column lists (`boardCardIds`).

Each type reads its content as its editor does, so a shape the editor never shows names nothing:

- A doc and a workbook are walked whole for any `mediaName` and any anchor field, whatever node or cell holds it, so a node type the reader does not know still names its parts.
- A workbook is read as stored, its snapshot plus every pending op and no replay, so an image or a comment an op removed stays named until the next compaction. A snapshot it can't decode, such as broken JSON or another format, throws, and so does an op it can't read.
- The canvas reads its scene through `readVectorFromDoc`, which drops an element its editor can't read, so that element names nothing and draws nothing either.
- A board's cards are the ones `boardCardIds` lists, the same the open board shows: an id that no column lists, or that the `tasks` map holds as no card, is not in use.

The cards are read strictly in every type. A card that is no map, or whose thread name or attachment list has a shape the editor never writes, throws, because dropping it could drop a part it names.

## A replace doesn't merge; an insert arrives as a peer's edit

Each type has a replacing writer. `writeBookSnapshot` (`packages/lib/src/sheets/yjs-state.ts`) sets the workbook's snapshot and empties its batch log in one transaction, and only while the snapshot is still the one the new book was built on. `commitEigendocImport` clears the `default` fragment and the header and footer fragments, applies a prepared Yjs update and sets the page and Normal keys, in one transaction; clearing first is what makes an import a replacement ([EXPORT.md](EXPORT.md#a-docx-import-replaces-the-document)). The import's transform builds that update itself (`apps/api/src/lib/import/doc/transform.ts`). `replaceSlidesInYjs` clears the deck's frames and elements and writes the file's, with its `meta`. A replace hands its writer what the transform produced, so the main thread never parses the file ([EXPORT.md](EXPORT.md#an-import-writes-nothing-until-the-transform-succeeds)).

They write into the live `CollabDocument`, so the change persists and reaches connected editors like any edit, and a sheet editor loads the new snapshot into its grid. But nothing merges. The sheet ops a peer made since the last compaction are cleared with the rest, and a peer's unsynced typing inside a deleted paragraph has nowhere to land. So an Import… that replaces saves a version first ([EXPORT.md](EXPORT.md#a-replace-saves-a-version-first)), and `Drive` still has no check for an open session ([ROADMAP.md](ROADMAP.md)). `convertToDocument` writes into a document it has just created, so no one can be editing it.

The inserting writers add records and rewrite none, so a live editor keeps what it holds, its undo stack and its comments. `insertSlidesIntoYjs` writes every slide and element under a fresh id after the current slide ([SLIDES.md](SLIDES.md#the-deck-writer-inserts-under-fresh-ids-and-only-a-replace-clears-the-deck)). An xlsx or ods insert pushes one batch onto the workbook's batch log, a `sheet` op that adds the file's sheets, which an open tab applies like a peer's new tab ([SHEETS.md](SHEETS.md#an-imported-tab-arrives-as-one-batch-that-adds-sheets)). `insertSheetsBatch` builds it in the transform process: it loads the workbook, gives the file's sheets fresh ids, names no tab has and places after the last tab, and lands the batch on that load, so a batch the book refuses is refused before it is pushed. The batch holds the sheets whole until the next fold writes them into the snapshot.

## See also

- [DOCUMENT-TRANSFORMS.md](DOCUMENT-TRANSFORMS.md): capture, the transform process and every caller of the readers
- [SHEETS.md](SHEETS.md): the snapshot codec, op replay and recalc
- [EXPORT.md](EXPORT.md): export and the import that calls the writers
- [SEARCH.md](SEARCH.md): the content index built from the readers
- [COLLAB.md](COLLAB.md): the live `CollabDocument` the writers mutate
- `apps/api/src/test/document/`: round-trip tests for the readers and writers
