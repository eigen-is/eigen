# File Previews and File Actions

> **TLDR:** Two things live together: the previews the API renders of Drive files and mail parts, and the one set of actions every surface offers on a file, the quick-look overlay included. The previews are `apps/api/src/lib/preview/`, and the actions are `packages/lib/src/core/file-actions.ts` and `packages/ui/src/components/file-actions/`.

A preview is what a user sees of a file without opening it in its app: a tile in a Drive grid, the hero at the top of Drive's detail column, and the quick-look overlay that Space or Quick preview opens over a list. The server renders every image, text and document preview and the browser only shows it, so every surface draws the same result. Video, audio and PDF play from the original bytes. A Drive preview is cached in a folder of its mount and is never the truth: it can be thrown away and rendered again from the file.

The same file shows up in many places: a Drive listing, the mail reader, a chat message, a stickies card. Each place offers the same actions on it, such as Quick preview, Download, Save to Drive, the converts and the imports. So a file is passed around as a file subject (`FileSubject`), which holds what identifies it: a Drive path, or a mail message and the index of one of its parts, with that part's name, type and size. The surface that holds the file adds two flags: `attachment` for a file a message or document carries, and `readOnly` where the viewer cannot write beside it. Everything else is derived from that. One registry, `FILE_ACTIONS`, lists the actions, and each one decides from the subject alone whether it applies. The file-action runner performs one, and the host, the surface that draws the menu, mounts the dialogs a row opens.

Two more terms come back. A format tag names the shape of a renderer's output and is part of the cache key. A slice is the part of an Eigen document a preview renders: its first blocks, slides, rows or columns of cards.

The sections run from the server to the screen: what each kind of file previews as, the cache and how a browser revalidates it, text and Eigen-document bodies, the headers a stored file is served with, images, mail parts, the `.vcf`, `.eml` and `.ics` quick looks and how the client draws a body. Then file subjects, the action registry and its runner, Save to Drive, and the overlay, the lightbox it shares with the public site, and its keys. Five things in them surprise people:

- A cached preview is keyed by the file's version and a format tag, and the tag is bumped on every change to the output's shape ([§ The cache key](#the-cache-key-is-the-file-version-and-the-format-tag)).
- An Eigen document serves its old body while a new version renders, and any other file waits for its own version ([§ An Eigen document serves its old body](#an-eigen-document-serves-its-old-body-while-a-new-version-renders)).
- An Eigen document previews only a slice, rendered in a one-shot document-transform process that keeps the render off the API's event loop ([§ An Eigen document previews a slice](#an-eigen-document-previews-a-slice-off-the-event-loop), [DOCUMENT-TRANSFORMS.md](DOCUMENT-TRANSFORMS.md)).
- No preview may fetch a URL the file chose ([§ No preview body may fetch a URL](#no-preview-body-may-fetch-a-url-the-file-chose)).
- The host mounts the action dialogs, because a menu unmounts when it closes ([§ The host mounts the runner's dialogs](#the-host-mounts-the-runners-dialogs)).

## Each kind of file gets one kind of preview

| The file | Its preview | Route |
|---|---|---|
| An image | A WebP of at most 2560 px, or an SVG as it is | `/preview` |
| Video, audio, PDF | A redirect to the original bytes, served inline | `/preview` → `/embed` |
| Text, code, markdown, an Eigen document | JSON `{ body, mode }`, an HTML body the client renders, and a doc's `page` and `style` | `/text-preview` |
| A `.vcf`, `.eml`, `.ics` | JSON of the cards, the message or the events | `/{vcard,eml,ics}-preview` |
| An image or a video, in a list | A 512 px WebP still of its first frame, made on upload | `/thumb/:fileName` |

The server renders every body, so the frontend stays a plain container and every surface draws the same result. The types the routes serve live in `packages/lib/src/types/preview.ts`. The modes and the text gate live in `packages/lib/src/constants/preview.ts`.

## The cache key is the file version and the format tag

Every preview is a file in `mount.previewsDir`, named `{pathId}-{updatedAt}.{format}.json` (images: `.screen.webp`, and `.screen-f2.svg` for an SVG). A new version writes a new file rather than overwriting the old one, which is what lets a versioned URL be cached for long. After each write, `pruneOldVersions` deletes the path's other files of the same kind fire-and-forget. The kind is the extension, and a `.failed` marker counts as the kind of its file. So a path keeps one file per kind, and a format bump still prunes the earlier format of its kind. A sweep at `mount.init()` removes anything older than seven days, for paths written once and never again. A restore that writes a version's bytes over a container's `data.db` (`replaceContainerDataDb`) drops every cached file of the path with `dropPreviews`, markers included: the copy's row ids restart and could name a cached collab state again, and a preview of the old content is stale anyway.

Accepted: `updatedAt` keeps whole seconds, so two writes in the same second share a cache name, and a preview built between them stays until the file's next write. Reopen if someone sees it.

A body that is bytes, an image or a collab state, streams from its cache file, and the file is opened before the route answers from it. A write of another version prunes the other files of its kind without waiting, so a file that is gone by then is built again instead of failing after the route has answered, and an open file reads to its end even if it is pruned after. A screen preview reads the open file whole.

The collab state a reader without a socket loads is cached the same way, through `getOrCacheBytes`: `{pathId}-{version}.yjs`, where the version names the stored state and ends in `COLLAB_STATE_FORMAT` ([COLLAB.md § The state route](COLLAB.md#a-reader-who-is-not-live-loads-the-stored-state-over-http)). Its own extension keeps it beside the path's text preview. It serves no older version while a new one builds. A build that times out or runs out of memory writes the failed marker below, and the state route answers a 413 from it.

The format tag (`TEXT_FORMAT` and its siblings in `preview-cache.ts`) names the shape of the renderer's output. **Bump it whenever the output changes shape.** A bump makes every cached body a miss even though `updatedAt` did not move. A cached typed payload is JSON this process wrote, and reading it back is a typed assignment nothing checks, so a payload type change without a bump makes a restored `previewsDir` serve the old shape. Bump `EML_FORMAT` on every DOMPurify upgrade too: a cached message is HTML the previous sanitizer filtered. Bump `TEXT_FORMAT` on every restyle of a board's card or column too: a cached board holds the class names it was drawn with ([§ The client draws the body as live DOM](#the-client-draws-the-body-as-live-dom)). And bump it when a renderer starts to refuse a stored value, such as a color that added declarations of its own: a cached body still holds the old markup. An SVG's screen preview has a tag of its own, `SVG_SCREEN_FORMAT`, bumped whenever what the inliner takes in changes, because a sibling's edit leaves the SVG's `updatedAt` alone ([§ An SVG builds in only the images beside it in a document's media](#an-svg-builds-in-only-the-images-beside-it-in-a-documents-media)).

Every write goes through a dot-prefixed temp file and a rename (`writeCacheFile`), so a reader sees a whole file or none, and a cache file is never checked when it is read back. A missing one is a miss.

## JSON previews revalidate, images ride a versioned URL

An image preview and a thumbnail carry `?v=<updatedAt>` in their URL, so they are served with a one-day `max-age`. A new version is a new URL.

The JSON routes revalidate instead, through `answerPreview` (`apps/api/src/lib/core/http.ts`). The ETag is the file's own etag plus the format tag, so a format bump reaches a browser that already holds a body. A matching `If-None-Match` gets a 304 before anything generates. **Only a generated body carries the ETag and `private, no-cache`.** A 404 or a renderer error goes out without a validator: a browser would store the error with it, and every later 304 would bring that error back.

The `/text-preview` URL carries `updatedAt` as a query parameter. Both the browser cache and the TanStack query key derive from the URL, so a URL without the stamp would serve stale content after an inline edit.

## An Eigen document serves its old body while a new version renders

When the current version of an Eigen document is a miss but an older one is cached, `getOrCacheText` serves the older body at once, marked `Cache-Control: no-store`, and regenerates the current one in the background: a document's render is slow, and every edit makes a new version. Any other file, such as a text file or a `.vcf`, waits for its own version, as a first miss does. Its old body right after a save or a replacing upload would look like a write that got lost.

A failed regeneration leaves the old file in place, and a later request retries. A job that timed out or ran out of memory would only do it again, holding the transform slot for its deadline, so `getOrCacheText` writes an empty `<cache name>.failed` beside the body it would have been: that version answers the older body, or the 404 a first miss answers, without a rerun for an hour, or until the file or the format changes sooner. An hour, because a loaded host or a native crash that a fix removes fails the same way, and neither is the file. A native crash after the child took the job, a SIGSEGV in the XML parser or sharp, reads as out of memory ([DOCUMENT-TRANSFORMS.md](DOCUMENT-TRANSFORMS.md#out-of-memory-is-the-jobs-not-the-servers)), so it is remembered too. Any other crash is not: a broken install or a failed spawn is not the file. The marker is written by one mechanism (`generateOnce`) for text, bytes and the collab state alike. A plain file, a bytes preview and a collab state have no older body to answer with, so the marker means nothing to show, which the state route answers as a 413. Only an older body in the current format qualifies: a body from another format has another shape, and the client would lay it out wrong.

An empty body, a version with nothing to preview, is cached like any other result. It answers the same 404 as no preview and is not generated again for that version, so repeated requests for an empty document run no job each. It is never served as the older body while a newer version builds.

One generation runs per cache name at a time, image or text, first miss or background regeneration: a folder of twenty tiles for one just-edited document triggers one render, not twenty. The one exception is a foreground build beside a background one, below. A first miss runs at foreground priority in the document-transform runner ([DOCUMENT-TRANSFORMS.md](DOCUMENT-TRANSFORMS.md)) only for someone who reads the file by name: its owner, a member of the owning team, or a person an ACL entry on the file or a folder above it names (`holdsByName` in `packages/lib/src/types/drive-access.ts`). Anyone who reads it only through its visibility, a link or "Anyone signed in", runs a first miss at background priority, signed in or not (the `priority` of `getReaderAccess` in `apps/api/src/lib/drive/get-drive.ts`). The priority is decided only on a miss, since deciding it reads the file's ancestors and the reader's teams, so a cached body reads neither. An export asks the same function, so a link-only reader's export runs at background priority too, and so do a link-only editor's convert and import ([DOCUMENT-TRANSFORMS.md](DOCUMENT-TRANSFORMS.md)). So a burst of link views waits behind the jobs of the people the file is shared with and can't take the one queue from them. A plain file's text preview renders on the main thread and ignores the priority. A background job may be dropped under load, which is safe because the next request enqueues it again, and someone whose background miss is dropped gets the 503. A request that joins a running generation waits at that generation's priority, so a foreground request never joins a background one: it starts its own build at foreground priority and takes over the cache name, so later requests join it. Both builds write the same cache file through a temp file and a rename, so the second to finish replaces a whole file with a whole file. A background request joins any build, and a foreground one joins a foreground build. Accepted: a named reader's first preview, or a document's stored state, can be built twice when someone who reads through a link asked first. Joining that background build made members wait behind strangers. Reopen if duplicate builds show up in load. An image preview is built outside the transform queue, so every request for one joins its one build. A request whose look for the older body outlasted a generation checks the cache again before it starts one, so it reads the file that generation wrote.

`useTextPreview` and the three typed quick-look hooks (`useVCardPreview`, `useEmlPreview`, `useIcsPreview`) have a 30 s `staleTime`. After it, the next window focus or remount fetches again, so a document's old body gives way to the fresh one the server has written by then. All four ask again up to three times after any 503, such as from a busy transform runner, and after no other failure (`retryWhenTransformBusy`).

## Loose bytes preview as what their name says

`getTextPreview` decides on the **container type**, never the mime. A collab container renders from its Yjs document. Everything else is loose bytes, a plain file whatever its mime, and renders from its bytes through `getBytesTextPreviewMode`, because a mime is the uploader's or the sender's word. A plain file wearing an Eigen mime must not be drawn inside an A4 page or a slide frame it does not hold.

Loose bytes render in one of three modes. Markdown goes through markdown-it with raw HTML off. A `---` block at the top whose first line is a `key:` is metadata (`FRONTMATTER` in `text-preview.ts`) and shows as a code block above the text, since markdown-it would draw a rule and a heading. Without that key it is a document that opens with a rule. Accepted: text such as `Note: read this` right under an opening rule passes for a key, so all up to the next `---` shows as code; no text is lost, and none of about 18,900 real files did this. Code goes through lowlight. Plain text becomes `<p>` paragraphs, not `<pre>`, because `eigen-prose` paints every `<pre>` as a dark code block and a `.txt` should read like prose. An empty file previews as an empty page, not as no preview.

One ceiling bounds every loose-bytes preview, Drive and mail alike: `TEXT_PREVIEW_MAX_BYTES` (1 MiB). The decode and the highlighter run on the API event loop, per request. A code file past 64 KB in no language the highlighter knows shows as plain text, as automatic detection tries every grammar. Drive refuses on the row's `size` before it reads a byte. A container is not measured against it, because its size is its databases, not the body the transform renders. `getPreviewMode` on the client applies the same gate, so the overlay shows the file card rather than a panel the route would 404.

## An Eigen document previews a slice, off the event loop

The five collab types render in the one-shot document-transform process. The main thread checks access, captures the compressed Yjs state and builds the media URL map (`generateDocumentPreview`, `preview-document.ts`). The transform renders the body in `preview/eigen{doc,slides,sheets,vector,stickies}-render.ts`. Admission, the 30 s deadline, the 503 on overload and the rule that there is never a main-thread fallback are in [DOCUMENT-TRANSFORMS.md](DOCUMENT-TRANSFORMS.md).

A preview is a glance, so each type stops at its natural unit and leaves the export renderers whole:

| Type | Cap |
|---|---|
| eigendoc | first 20 top-level blocks |
| eigenslides | first 8 slides, 500 elements |
| eigenvector | 500 elements in reading order, one page |
| eigensheets | first sheet, 200 rows × 50 columns, 10,000 cells, 200 images and charts |
| eigenstickies | first 10 columns, 30 cards in each |

A sheets preview renders the values `readBook` computed in its 10 s ([SHEETS.md § A server read computes only what nobody computed](SHEETS.md#a-server-read-computes-only-what-nobody-computed)). The sheet window also bounds declared spans: one merge or conditional-format range can name millions of cells, so both clip to the window, through the export's `windowedSheet` ([EXPORT.md](EXPORT.md#a-sheet-export-recalcs-and-xlsx-carries-cells-charts-and-pictures)). So an aggregate rule (data bars, color scales, top-N, duplicates) takes its extremes over the window, not over the range it declares. The preview also draws a font size held to Excel's 1 to 409 points and a color that is no string as none, as the export does: both are safer in a body embedded in a page.

The caps count units, and one enormous block passes all of them. So `applyPreviewByteGuard` replaces any body over 8 MB with the truncation marker, never with a sliced string. The marker is inline-styled because a preview's wrapper can bring styles of its own, such as a doc's prose.

## A board previews what its own document holds

A board's preview reads the columns and cards with the readers the Stickies app uses, `readBoard` and `readCard` ([STICKIES.md](STICKIES.md#roots-are-read-through-typed-accessors)), so a card the board hides is hidden in the preview too. A card from an old board that has no thread yet is hidden in the preview until someone who may edit opens the board, or gets write while it is open, which gives it one ([STICKIES.md](STICKIES.md#a-writers-tab-gives-a-card-without-a-thread-its-own)). The browser does not load the board and draw it itself: reading its stored state counts as an open, so every glance would land on Recent.

A card's cover is its first attached image that has a thumbnail, as on the board. The other documents get a map of large preview URLs for every media file, with no file type in it, so a PDF could end up in an `<img>`. A board gets a map of its own (`buildCoverUrlMap`, `document/media.ts`), which lists only images with a thumbnail, by the thumbnail's URL, so a cover never costs a full-size preview.

Accepted: a picture whose thumbnail is not made yet when a preview renders leaves that card without a cover until the board next changes. A finished thumbnail makes no new version of the board, so the cached body stays. Reopen if people miss covers in the preview.

Accepted: a board's preview leaves out replies, the resolved check and the assignee, so a resolved card looks like an open one. They live in `comments.db`, not in the board's document, and a reply makes no new version of the board, so a cached body would show old ones. Reopen if people look for a card's status in the preview.

Accepted: a board someone crafted by hand can keep its preview job busy until the 30 s deadline, at most once an hour for each version they save, since the failed marker remembers a version that long. The job holds the one document-transform slot, so everyone's previews, exports and imports wait meanwhile, while the rest of the API keeps working. A crafted Doc can do the same, so drawing a card's description as plain text would close this for boards only, and cost the checklist, the lists and the bold. Reopen if someone does it.

## No preview body may fetch a URL the file chose

A body renders as live DOM in the viewer's browser. A collaborator's `<img src=https://…>` or `url(https://…)` would tell a third party who opened the folder. So every Eigen-document body and every markdown body passes `sanitizeExportHtml`, which keeps only `data:` URIs with no fragment and the media URLs the main thread prepared (`allowedRefs`). A code or plain-text body is HTML-escaped instead (`text-preview.ts`), so it holds no tag of the file's own. A canvas body is filtered twice: the text of each text box and shape through `sanitizeSceneHtml` before the compositor (the server renderer that turns a scene into HTML, [EXPORT.md](EXPORT.md)) runs, then the assembled page, so the compositor's own media hrefs and gradient refs survive.

A board is filtered twice as well. Each card's description goes through `sanitizeCardHtml` first, which keeps the card editor's tags and the checklist, so it carries no `style`, `class` or image of its own. An `<input>` in it always comes out as a checkbox, since a collaborator could write a password field there. A link loses its `href` and a checkbox is `inert`, so nothing in a description can be clicked or take the focus, Space still closes the overlay, and a screen reader still reads the text. Of the data attributes only the checklist's `data-type` and `data-checked` stay. The assembled board then goes through `sanitizeExportHtml` with the cover URLs allowed.

An SVG is served as its own bytes under the sandbox CSP, not rasterised ([§ A stored file goes out inline without a sandbox only when its type is inert](#a-stored-file-goes-out-inline-without-a-sandbox-only-when-its-type-is-inert)). An SVG shown in an `<img>` never fetches a reference, so the preview builds in what it draws ([§ An SVG builds in only the images beside it in a document's media](#an-svg-builds-in-only-the-images-beside-it-in-a-documents-media)). For the same reason it gets the slices its text draws with, in the bundled families it names, as `data:` `@font-face` rules (`injectFontFaces`), picked as an export picks them, except that an export also adds the text fallback families (emoji and CJK) and an SVG gets only the families it names ([EXPORT.md](EXPORT.md#an-export-embeds-only-the-font-slices-its-text-draws)). An SVG that names only Inter gets no emoji or CJK slice, and one that declares its own `@font-face` gets none.

## An SVG builds in only the images beside it in a document's media

An SVG pasted into a document, such as a canvas selection, sits in the document's `media/` folder and names each image by its media file through an `eigen-media:` href ([MEDIA-REFERENCES.md](MEDIA-REFERENCES.md)). Its screen preview turns each name into a `data:` URI of that file's bytes (`inlineSvgMediaRefs`, `svg-media-inline.ts`). Whoever wrote the SVG picks the names, so two rules bound what a name can reach. **Names resolve only for an SVG directly in a collab document's `media/` folder**, and only a sibling whose stored type is an image is built in; any other ref is stripped. A loose SVG anywhere else in Drive resolves no name and previews as stored, with only the font slices added: otherwise a link to the SVG alone would hand out the files beside it. A name never leaves the SVG's own folder, a sibling SVG is inlined at most `MAX_SVG_INLINE_DEPTH` deep, and past `SVG_INLINE_MAX_BYTES` every ref is stripped.

The result is cached as the SVG's screen preview under its `updatedAt` and `SVG_SCREEN_FORMAT`, so an export, whose media prep takes an SVG's screen preview (`collectExportMedia` in `apps/api/src/lib/export/media.ts`), gets the same bytes. A sibling's edit, rename or delete leaves the SVG's `updatedAt` alone, so a cached preview outlives it until the SVG itself changes. A change to what the inliner takes in bumps the tag, or a copy cached under the old rule would go on being served.

## A stored file goes out inline without a sandbox only when its type is inert

A stored file is the uploader's bytes, served from the apps' own origin, so a type that runs script in a browser would run it with the viewer's session. `servedFileHeaders` (`apps/api/src/lib/core/http.ts`) is the one place that decides the headers, and it is a safe list. An image (never SVG or any `+xml` type), PDF, audio, video and `text/plain` go out inline as they are. Every other type shown inline gets the sandbox CSP (`sandbox; default-src 'none'`), and every served file, inline or attachment, gets `X-Content-Type-Options: nosniff`, so the browser keeps to the type the header names. An `+xml` type is a document whose `<?xml-stylesheet?>` runs XSLT, which is why SVG is off the list. A value that is not one media type, such as a comma list (a browser takes the last of several), counts as no inert type.

Drive's download and embed, the screen preview, the thumbnail, mail's part routes and WebDAV GET all call it. A new file is stored under one bare `type/subtype` (`cleanMediaType` in `finalizeNamedUpload`), or `application/octet-stream` when what the client or the sender said is not one media type. The test is `apps/api/src/test/drive/served-types.test.ts`.

## Images convert through sharp first

`generateImagePreview` (`apps/api/src/lib/shared/thumbnails.ts`) runs in a Worker and makes both the 512 px thumbnail and the 2560 px screen preview. The thumbnail is a still (`saveThumbnail` asks for one), so a Drive grid, a card cover or a Slides rail tile never plays a GIF; the screen preview keeps the animation, and the Drive hero shows it for a GIF or a WebP. A thumbnail made before this stays animated until its file changes. An interlaced PNG past 40 Mpx (`INTERLACED_PNG_MAX_PIXELS`) gets none, as sharp can't stream one and holds it whole: 2.5 GB for a 16,000 px square. It tries sharp, then `heic-convert` for HEIC, then the JPEG exiftool finds embedded in a RAW, PSD or AI file. `isExiftoolCandidate` gates it. The main thread terminates the Worker at `THUMBNAIL_TIMEOUT_SECONDS` (30 s), and `terminate()` stops the Worker's timers but not a child process, so the Worker's child processes, exiftool here and ffprobe and ffmpeg for a video, share one deadline 5 s before that (`SUBPROCESS_SPARE_MS`): each call is killed when the time left runs out, and none starts after it. A hostile file therefore leaves no child running past the Worker.

The Worker gets 30 s per image (`THUMBNAIL_TIMEOUT_SECONDS`). `Worker.terminate()` does not stop libvips, so every sharp pipeline in the Worker carries the same value as its own `timeout`, and an SVG librsvg grinds through stops instead of holding a core after its slot is freed.

An uploaded SVG's thumbnail and an SVG avatar are rasterized through sharp. Its bundled librsvg ignores external references, so an SVG can't make the server fetch a URL or read a local file.

A video thumbnail is a frame ffmpeg takes at one second, retried at zero when that fails, resized like an image. ffprobe adds width, height and duration to the file's details. Without ffmpeg the upload still succeeds, just without a thumbnail.

## A mail part previews through the same renderers

The mail preview routes (`routes/mail.ts`) end in the bytes-in entry points beside the cached ones: `getBytesTextPreview` and its three typed siblings. A part has no version stamp to key a cache on, so nothing is cached server-side. `answerMailPart` builds the ETag from the message id, the part index and the format tag, stamped only on a produced body, and a draft's part gets none ([MAIL.md](MAIL.md#a-drafts-message-and-parts-are-never-stored-and-any-other-revalidates-by-its-id)). A part decodes with the charset its sender declared. Only an inline forwarded `message/rfc822` is flattened into its parent; a non-inline one is a part of its own, which the `.eml` route previews. Why the routes sit two segments past the part index is in [MAIL.md](MAIL.md).

## A `.vcf`, an `.eml` and an `.ics` preview as what they hold

A `.vcf` is mostly base64 photo, an `.ics` is folded property lines, and an `.eml` is headers, boundaries and base64. None of them reads well as text. So `getBytesTextPreviewMode` answers `null` for all three, and `getPreviewMode` gives each its own mode before it reaches the text rule. That also keeps each path at one cached `.json`, which matters because `pruneOldVersions` keeps one file per extension, and a text body and a typed payload share `.json`. The builders live in `preview/{vcard,eml,ics}-preview.ts` and run in the transform process.

| Format | Mode and predicate | Ceiling | Payload | Cache tag |
|---|---|---|---|---|
| `.vcf` | `vcard`, `isVCardFile` | `VCARD_MAX_BYTES` | `VCardPreview` | `VCARD_FORMAT` |
| `.eml` | `eml`, `isEmlFile` | `EML_MAX_BYTES` | `EmlPreview` | `EML_FORMAT` |
| `.ics` | `ics`, `isIcsFile` | `ICS_MAX_BYTES` | `IcsPreview` | `ICS_FORMAT` |

Each format has a Drive route (`/drive/…/file/:pathId/<format>-preview`) and a mail-part route (`/mail/…/attachment/:index/preview/<format>`). One guard runs first: a 400 for a file that isn't the format, a 413 past the ceiling. Drive checks the row before it reads the bytes. A file the parser throws on is a 422, "Could not read this file", never a crash or an empty success. The ceiling is the import's, because the preview parses the whole file the way an import does. An `.ics` also meets the import's event ceiling, `ICS_IMPORT_MAX_EVENTS`, counted on the text before the parser runs, and past it answers 413: ical.js caches a TZID it found but never one it missed, so a file of events naming an undefined zone rescans itself once per event. Drive caches the payload through the same `getOrCacheText` the text preview uses.

Search follows the same split. A `.vcf` indexes the names in its cards and an `.ics` its raw body, but an `.eml` is not content-indexed under any mime ([SEARCH.md](SEARCH.md)).

## The typed payloads share one client path

The client reads all six routes through `driveApi` and `mailApi` like any other. A bare `YYYY-MM-DD` birthday and an event's `start` and `end` stay strings, and only the `.eml`'s `date` arrives as a `Date`. `PreviewPane` (`packages/ui/src/components/drive/preview-pane.tsx`) is the box all three draw into, with the too-large, loading and unreadable states they share. A query that is still disabled, because the owner is unknown until auth settles, shows the loader and not an error.

`dropped` means the same in all three payloads: what the parser could not read. What a payload merely does not list is `total - dropped - listed`, which the surface derives. The counted lines under the cards, "and N more" and "N could not be read", come from `remainingLine` and `unreadableLine` in `packages/lib/src/core/transfer.ts`.

## The `.eml` payload is where a message is made safe

The mail parser bounds neither the size of a body nor what it fetches, so the builder does both.

**Size.** `MAIL_HTML_MAX_BYTES` (2 MiB), the mail reader's own limit, is measured on the sanitizer's input, and on its result again, since cleaning can make a body larger. The input comes first: a 12 MiB `text/html` part costs 4.4 GB of RSS inside `DOMPurify.sanitize`, which the transform would pay before an output bound applied. A body over the ceiling is measured again without its inlined `data:` images, since a `cid:` named 200 times can be 200 copies. Only a body still over it, or one whose cleaned form is, becomes `null`, so a heavier message never shows less than a lighter one. `htmlOmitted` is then true, and the quick look says above the text that it is shown without its formatting, with no button, as the overlay has its own Download.

**References.** The preview makes no network request when it renders. The rule is an allowlist inside DOMPurify's own DOM, because a regex over serialized HTML would void the sanitizer's output guarantee. On top of the reader's config it forbids `svg`, `math`, media, `picture` and form controls. It removes every URL attribute that is not an inline raster image, since an SVG or HTML `data:` URI is a document of its own. The per-element rule and the CSS refusal below are the mail reader's (`packages/lib/src/core/mail/remote-content.ts`, [MAIL.md § The reader holds back what a message would fetch until Load images](MAIL.md#the-reader-holds-back-what-a-message-would-fetch-until-load-images)); the preview also removes what only a click or a reader of the source follows (`action`, `ping`, `cite` and their kind). Links keep only `http:`, `https:` and `mailto:`, and open in a new tab.

**CSS** is refused on a token, never on a well-formed `url()` pair. A CSS escape spells `url(` invisibly to a regex (`u\72l(`), and an unterminated `url(` still fetches. A `<style>` sheet loses only its top-level statements that fetch, so the layout beside them stays. The kept text is checked again whole, and a sheet that still fetches is emptied. The hooks are added and removed around one synchronous call, because DOMPurify's hooks are global. `apps/api/src/test/preview/eml-preview.test.ts` is the hostile corpus that pins all of it.

## An `.ics` preview lists masters only

The builder runs the one parser, `parseIcs` ([CALENDAR.md](CALENDAR.md)), on a strict UTF-8 decode. It lists **masters only**: an override and the cancelled row an EXDATE becomes are parts of a series the master's `rrule` already describes. An override whose master the file lacks attaches to nothing a card can show, so it counts as dropped. So does an event dated outside the years 1 to 9999, which `toISOString` would spell as an invalid date.

Nothing in the payload is relative to now, because it is cached per file version. `start` and `end` are strings: an instant, or a bare date with the exclusive end the calendar stores for an all-day event. The quick-look overlay and the drive hero (the preview at the top of Drive's detail column, `drive-preview.tsx`) turn them into `Date`s where they draw them.

The payload copies named event fields (`previewEvent`), so an ATTACH, a URL or a directory reference in the file never reaches a card. An organizer or attendee is listed only as a plain address. A CAL-ADDRESS is a URI, and the card writes a `mailto:` link from it, so `javascript:…` or an address with a `?` is left out. `EventDetailCard` is the same card the calendar's detail dialog renders, so a file's event reads like a stored one.

## A `.vcf` preview never fetches a photo

The build decodes strict UTF-8 and parses no more cards than an import accepts. A card the parser refuses is counted, not fatal. The first 200 cards are listed. An inline `PHOTO` becomes a `data:` URI; a `PHOTO;VALUE=uri` is dropped rather than fetched, so the file can't make a viewer's browser call a URL it chose.

## The client draws the body as live DOM

The overlay and the drive hero render a body with `dangerouslySetInnerHTML`, with no iframe and no shadow root, so it takes the app's styles. Text and documents sit in `.eigen-prose` (`packages/ui/src/styles/eigen-prose.css`), which the docs editor shares.

A doc sits on the page it stores, in quick look and in the drive hero: its preview carries the page beside the body (`TextPreviewResult.page`, stored with the body in the cache), and the box comes from `pageBoxStyle` ([DOCS.md](DOCS.md#a-doc-stores-its-page-in-a-page-map-beside-its-content)). Its text draws in the doc's Normal the same way: `TextPreviewResult.style`, set on the page as `normalStyleProperties` ([DOCS.md](DOCS.md#a-doc-stores-its-normal-text-in-a-style-map-beside-its-page)). The hero puts markdown, plain text and code on the default docs page, so every text thumbnail is a miniature of a printed page, margins included. A mail part's text preview never has a page. A doc's page carries `.eigen-paper` (`packages/ui/src/styles/globals.css`), which pins the light palette as it does on the editor's page, so in dark mode a doc previews on the light paper it is edited on. The dark prose rules in `eigen-prose.css` skip anything inside it. Markdown and plain text are not paper and follow the theme.

The other documents bring their own box. A deck and a drawing are compositor pages composed at `CANVAS_PREVIEW_WIDTH`, so the hero scales them from a known width with no wrapper class. A sheet is a bare grid whose floating images sit at declared pixels, so `.eigensheets-preview` in `globals.css` undoes the two app rules that would move the grid under them.

A board arrives with the Tailwind utilities `CardTile` and the board's `Column` use, so it needs no stylesheet of its own: Tailwind scans `apps/api` too (the `@source` lines in `globals.css`). A restyle of either is made in `eigenstickies-render.ts` as well. A card's colors and the classes that draw them are `colorSurfaceStyle` and `COLOR_SURFACE_CLASS` (`packages/lib/src/constants/colors.ts`), which the app's `colorSurface` uses too. The overlay scrolls sideways over a wide board, with the column headers stuck to the top and the truncation line in view, and the hero, at `CANVAS_PREVIEW_WIDTH`, shows its first columns.

Drive's detail column draws a row as soon as it is selected, and `DriveDetail` asks for everything else, the preview included, only once the item's own answer (`usePathInfo`) is there. So an arrow key held down a list costs one request for a row it passes before that answer. Asking for everything at once would cost four, which uses up in seconds the 1,000 requests a minute that everyone behind one address shares, and each document passed would take a turn of the one transform child. The rest now comes one round trip later, in list view the thumbnail too. The location and what the folders above give are no request of the item's: both come from the parent's breadcrumb ([LAYOUT.md](LAYOUT.md#what-is-above-an-item-is-read-from-its-folders-breadcrumb)), so in an open folder they stand at once and don't move from row to row. In a list such as Recent they join the row's own access once the item has answered. The grid has loaded its thumbnails already, so there the picture shows at once. A key that repeats slower than the round trip still asks for everything, since nothing cancels a build: at the 90 ms a Mac repeats by default, a held key reaches the limit in about 20 seconds.

Drive's inline editor shows the same body read-only and loads CodeMirror only on Edit (`apps/drive/src/components/editor/text-file-page.tsx`), as Email collaborators loads its text editor only when it opens. Accepted: an upgrade of the server removes the old build's files, so a tab opened before it can get the error page there. Nothing is lost, a reload fixes it, and an app's pages load the same way.

## A message body is never rewritten as text

`MessageView` (`packages/ui/src/components/mail/message-view.tsx`) draws the header and body for the mail reader and the `.eml` quick look alike, so a saved message reads as the message it was. Unlike the other bodies, it goes into `ShadowContent`'s closed shadow root. It drops the color-scheme rules that disagree with its canvas through the CSSOM, once the sheet is parsed, and never over the text: a text deletion could splice the halves around it into the `url(` the server refused. Search highlights and the links for bare addresses are wrapped on the parsed tree too, before it goes into the shadow root: Firefox lays an attached mail out again for each node that changes, which hung it on a long one. In an HTML mail only an address that starts with `http://` or `https://` becomes a link. A message of text alone shows its text as sent, blank lines included, and there `www.` hosts, email addresses and Bluesky handles are links too. An email address or a handle is a link only as a whole word, since a part of an address is somebody else's mailbox: a word ends at white space, a bracket and `, ; : | / = ?`, and the quotes, `*`, backticks, `!` and full stops around it stay outside the link. A handle is a whole domain behind an `@`, so `@John` is none. Accepted: an address in `_underscores_`, before `'s` or with a quote inside is no link, and one with a `=` inside, such as `bounce+bob=example.com@example.org`, links from the `=` on, as `to=bob@example.com` is far more common. The browser makes every one of these links, so the server sends a plain text once, as text. Accepted: an address the sender's markup splits is a link only up to the split, and a searched phrase that runs across a link's edge is not marked.

## A file subject stores identity, everything else is derived

Every surface that shows a file (a Drive listing, the mail reader, a chat or card attachment) acts on it through a `FileSubject` (`packages/lib/src/types/file-subject.ts`). It is a `DrivePath` or a mail part reference (`{ ownerId, messageId, index }` plus the part's name, type and size), and holds nothing that follows from that identity. `subjectInfo(subject)` derives the rest in one place: the key siblings are matched on, the name, the mime, the size, and the embed, download and thumbnail URLs. So no surface composes a route by hand, and no fact is stored twice where it could disagree.

`subjectFromPath` and `subjectFromMailAttachment` in `packages/lib/src/core/file-subject.ts` are the only builders. A mail subject carries the **raw** part index the mail routes address, calendar parts included, so a reader that hides those parts still names the right one. `importSourceOf` answers where an import reads the bytes: a Drive file is copied server-side, anything else is fetched from its download URL.

Two flags come from the surface that holds the file:

- `readOnly`: the viewer can't write where the file sits, such as a watched feed. The convert rows write the new document beside the source, so they drop out. The surface sets it from its own `DriveCapabilities.canWrite` ([LAYOUT.md](LAYOUT.md)).
- `attachment`: the file belongs to a message or a container, not to a Drive location. Its siblings are a set, which is what draws the overlay's "Save all (n)". And a chat or card attachment's Drive copy sits in a hidden media folder, so a convert saves to a folder the user picks first.

## A file-action row never asks which surface draws it

`FILE_ACTIONS` (`packages/lib/src/core/file-actions.ts`) lists what can be done with a file: Quick preview, Download, Save to Drive, the two converts and the three imports. Each row's `applies` reads the derived facts, and for a few rows the identity behind them. `fileActionsFor(subject, exclude?)` derives the facts once for the whole list. A new row shows up in every menu and in the overlay footer without editing one. The exception is a chat's list of attachments (`ChatAttachments`), which writes out its few rows, because they act on several files at once and a file action acts on one.

Save to Drive declines a Drive file that isn't an attachment, because Drive's own "Copy to…" does that. An import row declines a file over its import ceiling, because the route would answer 413.

`useFileActions` (`packages/ui/src/components/file-actions/use-file-actions.ts`) is the one place that knows who is asking. An import route refuses a guest while `applies` is handed only the file, so rows flagged `guestDenied` drop out for a guest there. Rows flagged `mailOnly` drop out on a server without hosted mail.

## The host mounts the runner's dialogs

`useFileActionRunner(subject, siblings?, exclude?)`, the file-action runner, performs a row. `FileActionMenuItems` draws the rows as menu items and takes the runner rather than building one. A menu's content unmounts when it closes, so the picker a row opens must live above it: the host renders `runner.dialogs` once. The rows come from `runner.subject`, so a host can't pair one menu with another's subject.

The subject may be `null` for a host whose subject is state, like the right-clicked chip. What a picker acts on is snapshotted when the row runs, because the menu that drew the row is closed by the time the picker is confirmed.

A convert on an attachment opens the Save to Drive picker first, titled with the row's label and confirmed with **Save and convert**. `useConvertDocument` then runs on the file the save created: a convert row acts on one file, so there is one result to open or to tell about. Import to Calendar opens a target picker before it imports ([CALENDAR.md](CALENDAR.md)). The overlay disables its footer while `runner.isPending`, and `run` does nothing then, because the command palette opens over the progress box.

## Save to Drive copies on the server

`SaveToDrivePicker` (`packages/ui/src/components/drive/save-to-drive-picker.tsx`) is the one "where does this go" dialog. A Drive subject is copied server-side, so its bytes never travel through the browser. A mail subject is written from the message the server still holds, in one call for every part. "Download instead" falls back to browser downloads, staggered because a browser drops the later downloads of a burst fired in one tick.

Siblings come from one surface, so a batch is all Drive items or all mail parts, and the first subject picks the branch. The picker is a Radix dialog the overlay opens, so it paints above the overlay and owns its own Escape and outside click ([§ The overlay is a Radix dialog](#the-overlay-is-a-radix-dialog-so-radix-decides-which-layer-a-key-or-a-click-is-for)).

## The overlay picks its mode from the subject

`PreviewProvider` stores the subject and its siblings and renders `FilePreview` (`packages/ui/src/components/drive/file-preview.tsx`), the body for the subject's mode and a footer of Open and the file's actions, inside the quick preview lightbox. `openPreview(subject, siblings?)` takes the siblings the side buttons and the arrow keys page through. A Drive listing passes its folder without the `attachment` flag, so the overlay never offers to copy a folder onto itself.

`getPreviewMode(subject)` runs the text gate of [§ Loose bytes preview as what their name says](#loose-bytes-preview-as-what-their-name-says) on the client. An image needs a mount to be resized, so only a Drive image uses `/preview`. A mail image shows its original bytes, which makes it an image only for a mime in `BROWSER_IMAGE_MIMES`. A HEIC part gets the file card rather than a broken box.

`ProgressiveImage` shows the 512 px thumbnail until the screen preview has loaded, then the preview alone, with no fade: a thumbnail left under it would show its upscaled edges through the transparent parts of an SVG or PNG. The thumbnails an arrow key would show next, of the previous and the next picture, load as the overlay opens: they are small and on local disk, and without them an arrow key in list view would draw the empty box for one round trip. The two pictures themselves load once the one on screen has, so an arrow key needs no request for them; loaded any sooner they would slow it down. A screen preview is not made at upload, and the sweep removes it after 7 days, so on an S3 mount this may make the server fetch up to two extra originals for a photo someone looks at. That cost is accepted: nobody can know which way someone moves through the list. A photo closed before its preview has loaded fetches no neighbor's preview, and an arrow key to a neighbor still being made joins that build (`generateOnce`), so no original is fetched twice. A loaded picture still has to be decoded. The picture and its thumbnail have `decoding="sync"`, so the one before stays until then, where Firefox would otherwise draw the empty box. Only Drive's pictures load ahead, never a document, whose first preview takes the one transform child, nor a mail part, whose picture is its original file, often megabytes. The box takes its ratio from the Drive row. A mail part has no stored size, so the box measures the image once it loads and then hugs it, and a click beside it reaches the backdrop that closes the overlay. The overlay keys the whole body on the file's embed URL, so a file never inherits the previous one's image size or scroll position.

## Quick look and the public site share one lightbox

`PreviewLightbox` (`packages/ui/src/components/preview-lightbox.tsx`) is the overlay itself: the dark backdrop, a title bar with the close button, a round previous and next button at either side, the item in the middle and an optional footer. It knows nothing of files. `FilePreview` fills it with a file and its actions, and the public site's `MediaLightbox` with a picture or film from a page, its caption as the title and no footer ([HELP-CENTER.md](HELP-CENTER.md)). So a fix to the overlay's look, keys or focus lands in every app and on the site at once. The side buttons show only for a group: a lone item has nothing to page to. A picture or film grows to the largest box of its shape that fits 90% of the width and the room between the bars (`previewFitStyle`), so a small screenshot fills the lightbox and every item of a group takes the same space. Where no size is stored, as for a mail part or a picture on the site, the item measures itself once it loads, and the box hugs it, so a click beside it still reaches the backdrop.

## The overlay is a Radix dialog, so Radix decides which layer a key or a click is for

The overlay opens over other modals, such as a Stickies card whose attachment it shows, and other layers open over it, such as Save to Drive, a menu or the `.eml` reader header's details popover. `PreviewLightbox` is a Radix `Dialog` (Root, Portal, Overlay and Content), so it joins Radix's stacks like any dialog. The top layer alone gets Escape and a click outside it, and it holds the focus trap, the scroll lock and the `aria-hidden` on the rest of the page. Every layer portals to `<body>` as it opens, at the same z-50, so a later one paints above with no z-index of its own.

A hand-rolled overlay over a Radix modal breaks all of that. The card under it keeps the focus, so Space presses a hidden button in the card. Its scroll lock cancels the wheel in the overlay, so a long text preview can't scroll. And the card takes a click on the overlay's backdrop for a click outside it, and closes too. `useFocusTrap` is only for an overlay that never opens over a Radix modal.

The content fills the screen, so a click on the dark backdrop lands inside the dialog, and the overlay closes itself on it. On open the focus goes to the content itself rather than to its first button, so Space closes the overlay. The overlay has no Radix trigger, so it gives the focus back on close with `useFocusReturn`, as every dialog does ([LAYOUT.md § A closing dialog gives the focus back](LAYOUT.md#a-closing-dialog-gives-the-focus-back)). Opened from a row's menu or the command palette, it returns the focus to the list they came from, after a Save to Drive opened over it too. Opened from an attachment chip in a Stickies card, it returns the focus to the chip.

## The overlay's own keys act only on a key pressed inside it

Escape is Radix's. All four arrow keys page, and Space closes the way it opened, like Finder's Quick Look. These listen on the document, and they act only when the key's target is inside the overlay. A layer open above the overlay holds the focus, so a key pressed in it is that layer's. A layer dismisses itself on the capture phase of the same keydown the overlay hears on the bubble, so whether a layer is open says nothing about the key in hand: where it was pressed does.

Space on a focused button inside the overlay presses it: the hotkey library leaves a button its own keys. A focused film or sound keeps every key: an arrow seeks it and Space plays it. The overlay therefore registers its keys with `preventDefault: false` and prevents the default itself, because the library would do that before the callback can tell where the key was pressed. A focused Chrome `<audio controls>` swallows every keydown, so while it has focus the X button is the only way out.

## One hook wires every attachment chip to the menu

`useAttachmentChipMenu` (`packages/ui/src/components/attachment/use-attachment-chip-menu.ts`) connects the chips in the mail reader, chat and the card dialog to the singleton context menu. It handles right-click and touch long-press, and reads the chip under the pointer at pointer-down, because a long-press reports only where it started. A right-click on a plain link or a text selection is left to the browser's own menu. The host draws the menu's content: `FileActionMenuItems`, plus its own rows in chat ([CHAT.md](CHAT.md)).

## See also

- [DOCUMENT-TRANSFORMS.md](DOCUMENT-TRANSFORMS.md): the transform process, its admission and its benchmark
- [EXPORT.md](EXPORT.md): the full-document renderers the previews share
- [LAYOUT.md](LAYOUT.md): Drive's item menu, capabilities and the z-index scale the overlay sits on
- [MAIL.md](MAIL.md), [CALENDAR.md](CALENDAR.md), [CONTACTS.md](CONTACTS.md): the parsers and the imports
