# Clipboard

> **TLDR:** Rich copy and paste between Eigen apps: a shape, an image, a chart or styled text copied in one app keeps its size and style when pasted into another. One typed JSON payload (`EigenClipboardData`, `packages/lib/src/types/clipboard.ts`) rides the `application/eigen-clipboard` MIME type and, as a fallback, a marker span: a hidden `<span>` in the copied `text/html` that carries the same JSON; the readers and writers live in `packages/lib/src/core/clipboard/`. Any web page can forge the payload, so the reader validates every item. Width and height are mandatory, because consumers place with no fallback. An image travels as a reference the pasting user must be allowed to read. A canvas cut deletes only what the copy carried.

Three hosts read and write the payload: the docs editor, the sheet (`packages/sheet`) and the canvas engine that draws both drawings and slides ([CANVAS.md](CANVAS.md)). Anything else on the clipboard, from another site or a desktop app, arrives as plain HTML, text or files, and each host has its own order for those ([§ Each app keeps its own paste ladder](#each-app-keeps-its-own-paste-ladder)). An image never travels as bytes. It is the name of a file in its document's `media/` folder, the way every Eigen document refers to its media ([MEDIA-REFERENCES.md](MEDIA-REFERENCES.md)), so a paste into another document downloads that file as the pasting user and uploads it into the target's `media/`.

## One payload rides two channels

`writeEigenClipboard` runs inside a native `copy` event. It sets the JSON on `application/eigen-clipboard`, and writes it again URI-encoded into `<span data-eigen-clipboard="…">` on `text/html`, with the caller's HTML after the span and its plain text on `text/plain`. `readEigenClipboard` reads the custom type first and falls back to the marker, because a custom type does not survive every clipboard and `text/html` does.

A menu row has no `ClipboardEvent`. The canvas' Cut and Copy rows write through `writeEigenClipboardAsync`, with the marker only, because `navigator.clipboard.write` cannot set an arbitrary custom type. Every editor's Paste row goes through `pasteFromClipboard` (`clipboard.ts`): it reads the HTML, text and images of `navigator.clipboard.read` into a `DataTransfer` and hands that to the editor, which reads it as it reads a ⌘V. Sheets' **Paste values only** row takes the same way with `textOnly`, which hands on the plain text alone, as the browser's own plain paste does, and tells the paste so. Where the browser refuses the read it shows one notice, to press the row's key instead, and pastes nothing. Chromium's async clipboard refuses `image/svg+xml` too, which is one reason a canvas copy's SVG rides inside the JSON as `EigenClipboardData.svg`. A menu copy loses nothing against a ⌘C copy. Both build the same `EigenClipboardData`, and the marker carries it back unchanged through a paste event in Chromium, Firefox and WebKit, and through `navigator.clipboard.read` in Chromium. Adding the custom type to the async write would lose everything: Chromium and Firefox reject the whole `write`, marker and plain text included.

The async writer takes its HTML as a promise. The write must start inside the user gesture, or Safari and Firefox reject it once a media fetch outlives the activation window. A rejected HTML promise still writes the marker and the plain text.

## Every field on the wire is typed and has a reader

An item is `text`, `image`, `elements` or `chart`. Geometry (`width`, `height`, `angle`) and text `typography` are typed fields, with no untyped bag beside them. Every field has a producer and a consumer, and anything an app wants to carry earns a typed field with a reader. Producers build items with `buildImageClipboardItem`, `buildTextClipboardItem` and `buildChartClipboardItem`, and consumers read the box with `readClipboardBox`.

Text, image and chart items carry no position: each app pastes at its own caret, cell or viewport center. The `elements` item is the exception, because a canvas paste lands relative to where it was copied from.

`EigenClipboardTypography` is exactly the ten fields a canvas rich-text box stores, the widest set any consumer can place. The canvas writes and applies all ten. Docs maps the six it has nodes and marks for (font family, color, alignment, bold, italic, underline or strike), and sheets reads none. `fontFamily` is the `EIGEN_FONTS` name, not a CSS stack. The `text` is plain, so per-run marks do not survive. No item holds an equation: a docs copy that writes the payload puts one in its text item as its linear form ([DOCS.md](DOCS.md#an-equations-text-is-its-linear-form-and-the-find-bar-skips-it)), so a slide or a cell gets `x/2`, never the equation.

## A font size crosses in pt

Every font size that crosses between apps is in pt: a text item's `typography.fontSize`, and a `font-size` in the HTML beside the payload. One unit, because a canvas px stands for a different pt in a drawing than on a deck, and only the app at each end knows its own scale. Docs and Sheets store pt and write and read it as it is. The canvas stores px and converts through `canvasPxToPt` and `canvasPtToPx` (`packages/lib/src/vector/frames.ts`): a drawing at CSS's 96 dpi, 1 pt to 4/3 px, the scale its PDF and SVG print at, and a deck at its own width, `meta.slideWidth`, through `slidePxToPt` and `slidePtToPx`, so an 88 px title on a 960 pt deck copies as 44 pt. The canvas passes the deck's width when it shows a frame (`viewport === 'frame'`) and none for a drawing. A canvas-to-canvas copy keeps its px to the bit in the `elements` item instead ([§ A canvas selection rides as its stored records](#a-canvas-selection-rides-as-its-stored-records)).

An HTML reader takes a size in pt as pt and in px at 96 dpi, through `readCssFontSize` (`packages/lib/src/constants/fonts.ts`): the docs paste, the sheets table paste, and a docs title's copy, which writes the size the page draws it at in pt.

## Both dimensions are mandatory

Every item carries `width` and `height` in the source app's document units, measured at copy time. A producer that stores one dimension measures the other before it writes: a docs figure stores only its width, so the copy handler measures the rendered `<img>`, or the frame of a cropped one, whose `<img>` is laid out larger than what shows.

An image item's box is what shows, so a canvas stretches a pasted picture to it. `crop` says which part of the picture that is, and `flipH` and `flipV` how it is mirrored, each left out when there is none ([CANVAS.md](CANVAS.md#a-crop-says-which-part-of-a-picture-its-box-shows)). Docs, Sheets and the canvas write and place all three. The one box that isn't what shows is a canvas picture's on Fit or Fill: the item has no field for a fit, so another app draws it stretched. It reads the item only where the copy has no SVG, such as a selection too big for one ([§ The SVG flavor](#the-svg-flavor-is-skipped-for-text-only-chart-only-and-big-selections)).

Images place straight from this box. A consumer that probes the image for its ratio looks it up by name in a media listing taken before the paste's own re-upload. It misses and lands the image at a default 4:3. The general rule: when a copy or upload returns a `DrivePath`, build the URL from that path (`resolveMediaUrlByPath`). By-name resolution is for render, where the listing has caught up.

Text re-measures. Every consumer measures a text item with its own fonts, because a box sized by another app's metrics would clip or leave a gap. On a text item, `height` is fidelity information, not a placement instruction.

## The reader validates every item against its own variant

`readEigenClipboard` checks each item before a consumer sees it: finite geometry, a string `text` on a text item, the five source identifiers on an image item with a crop `parseCrop` takes and boolean flips, where it has them, an array on an elements item, and on a chart item parts within the spec's limits that read with inline data. A chart item's look is read through the chart look validators rather than checked, a missing one reading flat, so a hostile look degrades to what a canvas reader would keep. A bad item is dropped and the good ones survive (`packages/lib/src/test/core/clipboard/clipboard.test.ts`). Consumers read the typed fields with no fallbacks, inside a paste handler that has already called `preventDefault`. An item that passed and then threw would eat the paste, and the user would see nothing.

A text item with no content is valid but useless. The canvas writes one for an empty rich-text box, and a forged payload may too, so every consumer filters with `clipboardTextItemHasContent`.

## A chart travels as its spec with the numbers inline

A chart item is the chart's parts and its box ([CHARTS.md](CHARTS.md)), so it pastes as a live chart, not a picture. `parts` holds the JSON text of the chart's eight parts, `specChart` to `specData`, as the host stores them (`chartSpecTexts`): never re-serialized, so a part that doesn't parse reads the same on the other side. Its data is always inline: only the sheet a chart came from can read a cell range, and a doc or a canvas draws a range chart as its placeholder. So the builder and the reader accept only parts that read with inline data, one check (`isInlineChartParts` in `clipboard.ts`). The same check holds the item to the limits a host's read applies: a text under each key, every key one of the eight parts', the 64 KiB sum counted on the texts, and no text past the depth limit. An item past one, or with any other key, is dropped. A paste stores the texts as they came in every host (`newChartSpecParts`), a part the item lacks as `''`, so what lands is within the limits the item was held to and no consumer ever stores a placeholder. The look rides beside it (`look`, the canvas chart's own field names), so a rough Vector chart lands rough in Docs or Sheets.

A sheet chart reads its ranges into inline data at copy time (`inlineChartSpec`, `packages/sheet/src/engine/chart-data.ts`); a chart that draws `#REF!`, "Too much data for a chart" or whose numbers pass the size limit copies nothing. Docs writes one per chart in a copy, and a canvas one per selected chart beside the `elements` item. A docs chart lands capped at the text column, keeping its shape; a header, footer or footnote places none, as their Insert menus offer none. A docs chart takes the item's look as its attributes. A canvas places one at the viewport center with the look on the element's own fields, and Sheets on the selected cell with the look on the chart record's.

## A copy never writes two flavors one consumer would both accept

Two flavors a single consumer reads would paste twice. So a pure image or chart copy writes the payload and no `text/plain`. The pair at risk is `text/plain` beside `image/png`. No producer writes a PNG. One that does must not write `text/plain` beside it.

## A pasted image re-uploads as the pasting user

An image item carries the media file's name and source identifiers, not its bytes. On paste, `needsReUpload` compares `sourceParentId` with the target's media folder. When they differ, `reUploadImage` downloads the source and uploads it into the target's `media/`, under a name the target makes before the upload ([MEDIA-REFERENCES.md](MEDIA-REFERENCES.md#a-new-picture-has-its-stored-name-before-its-upload)). A pasted SVG's pictures upload under the source's name without its mark, and the SVG names what the upload returned, which has a number when that name was taken.

The download runs as the pasting user, with credentials. A user who cannot read the source gets a "Could not load the pasted image" toast and no image. A reference confers no access, so an image payload does not carry across logins.

## Each app keeps its own paste ladder

`classifyPaste` (`classify.ts`) resolves every flavor of a `DataTransfer` once: the parsed payload, the SVG with the image items behind it, files, HTML and text. It imposes no order. Each app reads the fields in its own order:

| App | Ladder |
|---|---|
| Docs (`apps/docs/src/components/docs/doc-editor.ts`) | SVG as a figure, then image and chart items (a docs copy through its own HTML) and marker-only text, then an image file, then ProseMirror's own paste |
| Sheets (`packages/sheet/src/components/Workbook/index.tsx`) | SVG as a floating image, then image and chart items as floating objects and text items into cells, then the HTML table |
| Canvas (`packages/ui/src/components/vector/hooks/use-canvas-clipboard.ts`) | Native elements, or else the image, chart and text items, then the SVG, then OS files, then plain text as a text box |

Docs claims text items only when `hasRichHtmlBeyondMarker` says the HTML is just the marker. A sheets range rides as marker plus a real `<table>`, which ProseMirror turns into a docs table.

A copied equation rides `text/html` as its `<math>`, with its LaTeX as the annotation, and `text/plain` as its linear form. A paste of a `<math>`, Eigen's, a web page's or Word for the web's, reaches ProseMirror's own paste and parses as an equation ([DOCS.md](DOCS.md#every-reader-of-an-equation-goes-through-readequation)). A light editor (a comment card's description, a mail, a slide's text box) has no equation node, so its paste reads each `<math>` as its linear form (`mathAsText`, `packages/lib/src/docs/eigendoc/nodes/equation-paste.ts`), where ProseMirror would keep the text of every token and of the LaTeX annotation. That module imports neither the equation node nor the LaTeX reader, so a light editor's bundle, such as the mail route's, holds neither. Google Docs' clipboard holds plain text runs and no math, so a Google equation pastes as text. Word desktop's HTML is unread ([DOCS-TODO.md](DOCS-TODO.md)). A light editor, a chat input or a card form takes a paste of files with no text as attachments, and `isFilesOnlyClipboard` (`packages/ui/src/hooks/use-file-paste-target.ts`) is the one place that decides it: tune the rule there only.

## Sheets serves its own copies from memory

A sheets copy writes the payload, but a sheets paste of it skips the payload. The copy tags its HTML with `COPY_ACTION_TABLE_MARKER`, and `classifyPaste`'s `internalMarkerText` drops the payload and the SVG on that tag. A copy also writes a fresh id into its table (`data-copy-id`) and into `ctx.copyState`, beside the coordinates, and a paste with a table is the workbook's own exactly when the two match and the sheet it was copied from is still there (`pasteCells` in `state/writers/paste/paste.ts`). It then re-reads the live cells, so formulas, formats and links survive a same-tab paste though none of them exist on the wire, and an edit of the copied cells since lands too. A landed cut clears `copyState`. Accepted: cells cut in one tab and pasted in another are copied, and the originals stay, because removing them needs a message between tabs and a move done by half could lose data. In another tab, or once something else was copied, the ids don't match, the tag still suppresses the payload, and the paste falls through to the HTML table parser, lossy. The table holds the rows and columns a same-tab paste lands: hidden ones too, except the rows an active filter hides ([SHEETS.md](SHEETS.md#a-copy-carries-hidden-rows-and-columns-but-not-a-filters-rows)). Putting sheets on the wire is scoped in [SHEETS-TODO.md](SHEETS-TODO.md).

A paste asked for as values that brings the copy's own text lands the copy's values. A browser's plain paste (⇧⌘V or Ctrl+Shift+V, ⌥⇧⌘V in Safari) drops `text/html` and every custom type, measured in Chromium and Firefox and taken from Apple's docs for Safari, so no id is left to match. So two things must hold (`pasteCells`): the paste was asked for as values, and its text is the text `copyState` kept. The menu row knows what was asked. A paste event names no key, so the Workbook notes at each keydown whether it was a values key (`isValuesPaste`), and its paste listener reads that. So ⌘V of the same text from a mail types that text. The worker reads the values ([SHEETS.md](SHEETS.md#an-edit-goes-through-one-door)), so the paste lands each cell's exact computed value, not the text it shows, a cell a merge covers in the copy reads as empty, and the target keeps its looks, rules, links and merges. An empty copied cell empties its target. After a cut the values land the same way and the cells stay cut, as in Google Sheets (checked 22 Dec 2026). Any other text pastes as plain text, each cell read as typed. Accepted: a values paste of the same text copied elsewhere since then pastes our live cells, because nothing on the clipboard tells the two apart. Reopen if someone gets values they did not copy.

A copied chart works the same way. The wire carries its inline copy, and the workbook keeps the chart itself beside it (`copiedChart` on its global cache). A paste of parts equal to that copy into the workbook it came from stores the chart's own fields, records of their own, so the duplicate stays linked to its cells, as Google's does; a paste anywhere else stores the inline copy. The note is per mounted workbook, so another tab of the same file pastes the inline copy.

A sheets menu copy has no native event either, and the async writer cannot set the custom type. So `copySelection` keeps what it built as the pending copy and `flushPendingCopy` fires `execCommand('copy')`, and the Workbook's `copy` listener takes it with `consumePendingCopy` and writes every flavor (`packages/sheet/src/state/modules/clipboard.ts`). A docs menu copy fires `execCommand` too, for the editor's own handlers ([DOCS.md](DOCS.md#a-docs-copy-with-an-image-writes-its-items-in-order-and-a-docs-paste-reads-its-html)).

## A canvas selection rides as its stored records

`buildElementsClipboardItem` (`packages/lib/src/vector/clipboard.ts`) copies the whole stored record of every selected element (`storedElementFields`), so a canvas-to-canvas paste restores exactly what was copied, including any field a future kind adds. `readElementsClipboardItem` runs each record back through `readElementFromFields`. A forged record meets the same validator as a hostile peer write, and there is no second field list to drift.

The paste planner (`packages/ui/src/components/vector/tools/paste-elements.ts`) drops each record's id, index and seed, clears `commentCardIds`, and runs rich text's `html` through `sanitizeToLightEditorHtml`. Pasted arrows rebind to the pasted copies of their shapes, and a binding to a shape left behind is cleared. Every add and the arrow remap are one undo step. An image from another `media/` folder goes in at once under the name its copy is stored by ([MEDIA-REFERENCES.md](MEDIA-REFERENCES.md#a-new-picture-has-its-stored-name-before-its-upload)), and is deleted untracked when the copy did not get there.

Beside the `elements` item the copy writes an `image` item per image, which is both what other apps place and the canvas' re-upload manifest, a `text` item per rich-text box and a `chart` item per chart. A canvas paste reads the `elements` item and ignores the rest, so a chart copied between Vector and Slides is the exact record.

## A canvas paste lands relative to where it was copied

The `elements` item keeps stored coordinates: scene coordinates on an infinite canvas, frame-relative inside a frame. `pasteAnchorOffset` moves the whole set by one offset:

| From, to | Where it lands |
|---|---|
| A frame, the same frame, whose page the set touches | One duplicate step down and right, as ⌘D does |
| A frame, a different frame, whose page the set touches | In place, the same spot on the other slide |
| A frame, any frame whose page the set misses, such as from the foot of a tall deck to a flat one | Its bounding box centered on the viewport |
| Anything involving an infinite canvas | Its bounding box centered on the viewport |

The page is tested before the id, because the first slide of every new deck has the same id. A selection already at the viewport center would move by almost nothing and land exactly on the original, and ⌘V would look like a dead key. So a re-anchor under one step in both directions takes the duplicate step instead. The `addElements` wrapper then stamps the active frame, so a paste lands in the frame it is pasted into.

## A canvas cut deletes only what it copied

A copy leaves out any image whose media path does not resolve yet, such as one still uploading, because nobody could fetch its bytes. `buildSelectionData` returns the ids it actually serialized, and both cut paths delete those, not the selection. Cutting an element the copy dropped would leave its only copy on the undo stack. Instead the image stays, and a toast says it is still uploading. The menu cut deletes only after the async write succeeds. Sheets copies one image at a time, so there a copy or a cut of such an image writes nothing and says so.

## A canvas paste that places nothing leaves the event alone

A payload can be valid and place nothing: every item dropped as forged, or only images with no `media/` folder. ⌘V and the menu's Paste share one ladder, `placePaste` (`use-canvas-clipboard.ts`), which says whether a rung placed something. Only ⌘V claims its event, and only then, so the lower rungs still get their turn, and it leaves OS files to the container's paste target. The SVG rung likewise falls through without a `media/` folder. If nothing places and a payload was there, the canvas toasts, because a silent ⌘V looks like a broken key.

## The SVG flavor is skipped for text-only, chart-only and big selections

A canvas copy sets `EigenClipboardData.svg`: a `sceneToSvg` render with the items embedded in a `<metadata>` block. Docs and sheets cannot place elements, so they paste the SVG as one image. `selectionSvg` (`tools/clipboard.ts`) has two gates:

- A text-only or a chart-only selection writes none. Every foreign host tries the SVG before the typed items, so a text box would land as a picture of itself instead of styled, editable text, and a chart as a picture instead of a live chart. A chart beside any other element still writes it, and lands as one picture.
- A big selection writes none. The records are serialized as items, again in the metadata, and the whole SVG is URI-encoded into an attribute. Past `CLIPBOARD_SVG_MAX_ELEMENTS` or `CLIPBOARD_SVG_MAX_BYTES`, a canvas still pastes from the `elements` item, and docs and sheets get only the image and text items.

A canvas given an SVG, pasted or dropped as a file, restores native elements from the metadata and inserts an image otherwise. `readSvgClipboardWithItems` also takes a whole SVG from `text/plain` when its root tag carries the SVG namespace, so an `<svg>` code snippet stays text.

## The SVG names its images, never their bytes

A copy event cannot fetch bytes, and a live URL (an owner-scoped preview, a tab-local `blob:`) renders blank for anyone else. So each `<image>` carries `href="eigen-media:<name>"` (`packages/lib/src/vector/media-refs.ts`). On paste, `materializeClipboardSvg` uses the typed image items as the fetch manifest: a cross-container ref re-uploads, a same-folder ref keeps its name, and a failed one is stripped. The stored SVG only names files in the target's `media/`, and the preview inliner swaps each ref for a `data:` URI when it serves the file. A drawing copied on from a doc or a sheet is that one file, with no items for its images, so `reUploadImage` stores its preview, with the images built in.

Accepted: an SVG file from a stranger can name a picture it guesses is in your doc's `media/`, so copying that drawing on to a doc they can read takes the picture along. It takes an insert and a copy by you, and an HTML export of the doc embeds the same.

The menu Copy and Cut also append `<img src="data:image/svg+xml;base64,…">` with every image inlined (`inlineClipboardSvgMedia`), so a foreign rich editor shows the drawing. Past a soft cap on the inlined bytes the flavor is skipped. The `<img>` carries `EIGEN_CLIPBOARD_RENDER_ATTR`, which `hasRichHtmlBeyondMarker` ignores, or docs would store a shape copy as a base64 figure. ⌘C cannot write it: the sync event cannot fetch, and the async writer cannot set the custom type. Mail compose shows neither, because its editor has no image node. The fix is a Copy as image row that writes a PNG, planned in [ROADMAP.md](ROADMAP.md#documents-and-drive).

## What we could add next

- A block of cells could travel on the wire, formulas and formats included, so a paste in another tab or login loses nothing ([ROADMAP.md](ROADMAP.md#p2-finish-whats-already-started)).
- A chart or a drawing could copy as a picture, for Mail, Slack and other office suites ([ROADMAP.md](ROADMAP.md#p2-finish-whats-already-started)).
- Text pasted into a slide or a drawing could keep its bold words and links, and Stickies, Calendar, Contacts and Drive could copy and paste too ([ROADMAP-POST-1.md](ROADMAP-POST-1.md#deferred-large-net-new-builds-or-low-value-per-effort-today)).

## See also

- [MEDIA-REFERENCES.md](MEDIA-REFERENCES.md): name-based media references
- [CANVAS.md](CANVAS.md), [SHEETS.md](SHEETS.md)
- [PROPOSAL_COPY_PASTE.md](proposals/PROPOSAL_COPY_PASTE.md): what the clipboard still lacks
