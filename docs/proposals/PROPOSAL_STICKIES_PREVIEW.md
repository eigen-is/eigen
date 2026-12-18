# Proposal: Quick preview for a Stickies board

**Status:** approved by the owner on 2026-12-18, being built. What it says about the code was true on 2026-12-18; verify each claim before building on it.

> **TLDR**: Space on a Stickies board shows an icon and "No preview available". This makes the board the fifth document the server renders for a preview, beside a doc, a deck, a sheet and a drawing. The server draws the columns and cards as HTML, the existing text-preview route serves it, and Quick preview and Drive's details both show it. No new route, database change or package. Size: S to M. Chat comes later, because it does not fit this pattern ([§ Chat comes second](#chat-comes-second)).

## What is there today

Quick preview already opens on a board: the menu row, Space and the file search all offer it. It ends at the file card, because `getTextPreviewMode` (`packages/lib/src/constants/preview.ts`) does not know the board's MIME.

The other four documents all take the same path ([PREVIEWS.md](../PREVIEWS.md)):

1. `GET /drive/:ownerId/:mountId/file/:pathId/text-preview` asks `getTextPreview` (`apps/api/src/lib/preview/preview-cache.ts`).
2. It looks the type up in `COLLAB_DOCUMENT_TYPES` and serves the body cached for this file version, or has one made.
3. `generateDocumentPreview` lists the document's media as URLs, and the transform process loads the Yjs state.
4. One renderer per type, such as `eigenslides-render.ts`, caps the content, builds HTML, runs it through `sanitizeExportHtml` with only those media URLs allowed, adds the "Preview truncated" line and applies the byte guard.
5. The client puts the HTML in a plain container: `TextPreviewBody` in the overlay, `HtmlPreview` in Drive's details.

A Markdown file skips steps 3 and 4: it renders on the main thread and goes through the same sanitizer and cache.

## The design

A board gets the mode `eigenstickies` and a renderer, `apps/api/src/lib/preview/eigenstickies-render.ts`, with the same shape as its siblings.

### What it shows

```
┌ To Do ───────┐ ┌ In Progress ─┐ ┌ Done ────────┐
│ ▌Order paper │ │ ▌[cover]     │ │ ▌Book venue  │
│ ▌A4, 80 g    │ │ ▌New poster  │ │ ▌▬▬▬▬▬▬ 3/3  │
│              │ │ ▌▬▬▬──── 1/3 │ │              │
│ ▌Call Sam    │ │ ▌📎 2        │ │              │
└──────────────┘ └──────────────┘ └──────────────┘
```

- The columns in board order, 280 px wide as on the board, each with its title and its cards in order.
- Each card as `CardTile` draws it: color, cover image, title on at most two lines, the start of the description, checklist progress and the number of attachments. A card the board hides, such as one without a thread, stays hidden.
- At most 10 columns and 30 cards per column, then the "Preview truncated" line the other documents use.
- An empty board shows its empty columns. A board without columns gives a blank board, as an empty deck gives a blank slide, instead of "No preview available".

The overlay scrolls sideways on a wide board. Drive's details compose at `CANVAS_PREVIEW_WIDTH` (960 px), so they show the first three columns.

Nothing in it reacts: no link, checkbox or card can be clicked or focused (`inert` on the description), so Space still closes the preview.

**Left out**: replies, the resolved check and the assignee. They live in `comments.db`, not in the board, so a reply does not make a new file version and a cached body would show old ones. A resolved card therefore looks like an open one.

### What changes

| Where | Change |
|---|---|
| `packages/lib/src/constants/preview.ts` | `eigenstickies` in `TextPreviewMode` and `getTextPreviewMode` |
| `apps/api/src/lib/document/collab-types.ts`, `transform/protocol.ts`, `transform/child.ts` | the board in the map, the job type and the `renderPreview` switch |
| `apps/api/src/lib/preview/eigenstickies-render.ts` | new: caps, HTML, sanitizer, marker, byte guard |
| `apps/api/src/lib/document/media.ts`, `preview/preview-document.ts` | a board's media map holds thumbnails, see below |
| `apps/api/src/lib/export/sanitize.ts` | a filter for a card's description: the text box's tags plus the checklist |
| `apps/api/src/lib/search/extract-text.ts` | the board's branch comes first and tests the new type name; search keeps reading a board on the main thread as it does now |
| `packages/lib` | `readBoard`, its types and the card reader move to React-free modules, see below |
| `packages/lib/src/constants/colors.ts` | one small function for a card's fill, text and stripe color, taken out of `colorSurface` in ui, which then calls it |
| `packages/ui/src/styles/globals.css` | `.eigenstickies-preview` rules, beside `.eigensheets-preview` |
| `file-preview.tsx`, `drive-preview.tsx` | one branch, and one row in each of the two mode tables |

### One reader for a board

The server needs the columns in order and the cards on them. `readBoard` has that, inside the Stickies app. It moves beside `boardCardIds` in `packages/lib/src/core/collab/yjs-utils.ts`, and its types `BoardData` and `ColumnItem` move to `packages/lib/src/types/`.

`readCards` (`use-comment-cards.ts`) reads the cards, but it sanitizes with the browser's DOM and always reads the whole map. Its body becomes a reader of one card in a React-free module of `core/comments/`, with its sanitizer as an argument, so neither side can read a description unsanitized. The server calls it only for the cards it shows, so a board of a thousand cards does not sanitize a thousand descriptions.

The stricter `readCards` in `references.ts` stays apart: it decides what may be deleted, so it must throw where a preview skips.

### Covers

A card's cover is its first attachment that is an image with a thumbnail, as `useAttachmentMeta` picks it on the board. The media map the other documents get holds a large preview URL for every file and no file type, so a PDF would end up in an `<img>`. `generateDocumentPreview` still has the file rows, so for a board it maps only images with a thumbnail, to their thumbnail URL. Covers load lazily.

### Untrusted content

Anyone who can edit a board can write any value into it. Each description goes through the card filter first, so it cannot carry a `style`, a `class` or a remote image, and an `<input>` in it is always a checkbox, as `appendTaskListNode` forces it in the browser. Titles are escaped, a color must be a hex color (`readHexColor`), and a cover is only a URL from the prepared media map. The assembled body then goes through `sanitizeExportHtml`, as every preview does.

### What follows for free

The route already takes a public link, so a visitor with a link to the board gets the preview too. They can already open the board, so this shows them nothing new. A board in edit refreshes as a doc does, when the collab session moves the file's Modified time. Nothing lands on Recent, because a preview records no open.

## Approaches

1. **Server-rendered HTML, recommended.** The way above. It costs a second description of the card's look, in HTML and CSS.
2. **The server sends JSON and the client draws `CardTile`**, as for a contact or calendar file. The look is exact, but it needs a new route, a query hook and a separate component for Drive's details.
3. **The client loads the board itself.** No server work, but Drive would load Yjs and the whole board for a glance, and the state route counts as opening it, so every glance would land on Recent.

## Chat comes second

A chat breaks two things this pattern rests on:

- **One body for every reader.** A whisper is visible to some people in the room only, and an emote reads "you" to one person and a name to another. A cached body would leak the whisper or leave it out.
- **A new version when the content changes.** A posted message does not move the chat's own Modified time, so the cache would not see it.

It probably reads the last messages through the messages route that exists, which already filters per reader, and it must neither mark anything read nor count as opening the chat. That gets its own proposal once the board is in.

## Tests and docs

- API: `eigenstickies-render.test.ts` beside the other render tests: order, caps, an empty board, a hostile description, color and input type, malformed cards and columns, and the cover (a PDF before an image, a Drive reference, an image without a thumbnail). The new mode in `text-preview-registry.test.ts`. One route test, for a member and for a link visitor. The existing search tests for boards stay green unchanged.
- UI: the overlay and Drive's details draw the new mode. Then a look in the running app, next to the real board, in light and dark.
- Docs: PREVIEWS.md, STICKIES.md, DOCUMENT-CONTENT-LAYER.md, the "More preview types" row in ROADMAP-POST-1.md, `CHANGELOG.md`, and the help articles "Preview a file" and "File won't open".

## What the owner decides

1. **The approach**: server-rendered HTML, as the other documents. Recommended.
2. **Replies, resolved and assignee**: leave them out, so a resolved card looks like an open one. Recommended, since showing them means a second source with its own freshness.
3. **The limits**: 10 columns and 30 cards per column. A first guess, to be set against real boards.
