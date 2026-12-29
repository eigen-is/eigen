# In-Document Search

> **TLDR:** One `⌘F` find bar serves six surfaces: the five Eigen editors (docs, sheets, slides, stickies, drawings) and Drive's text editor. Each surface implements a `DocSearchController` over its own live state (the contract is `packages/lib/src/types/doc-search.ts`), and `DocSearchProvider` (`packages/ui/src/components/search/`) owns the session, the keys and the floating `FindReplaceBar`. A match is plain data revealed by id, so the same controller also feeds the palette's `doc:` scope and the `?q=` deep link. Docs, sheets and the Drive editor also replace; slides, stickies and drawings only search. Finding which file holds a term is [SEARCH.md](SEARCH.md).

Find runs in the browser, over the content the editor already holds. For the five Eigen editors that is the collab document every collaborator edits live ([COLLAB.md](COLLAB.md)), so a match can appear, move or vanish while the bar is open, and the contract is built for that. Only comment threads are searched on the server, because the client never loads them all ([COMMENTS.md](COMMENTS.md)). The sections cover the controller contract, the provider and its keys, each surface, and the two other ways in: the `?q=` link and the palette.

## A match is plain data, resolvable from its id alone

A `DocSearchMatch` is an `id`, a `label` (the matched text or card title) and an optional `context` ("Sheet1 · B12", "Slide 3"). The text editors, docs and Drive's, give the words around the match in its block or line (`matchContext`). The id describes itself: `from:to` in docs, `sheetId:r:c` in sheets, the card or element id elsewhere. `reveal` resolves it from the string and never from a cached last search, because the palette and an open bar session interleave calls on the same controller. The comments in `doc-search.ts` spell out every rule of the contract.

## search is pure, and painting is a separate call

`search` never touches the document. So the palette can list matches with nothing painted. `highlightAll` paints and `reveal` scrolls, and `DocSearchProvider` always paints before it reveals, so a jump never lands on an unmarked match. `highlightAll` is only a hint: docs paints from its own installed `prosemirror-search` query and ignores the array.

## reveal tolerates stale ids and never moves focus

Under collaboration a match can vanish between search and reveal, so `reveal` validates, clamps or does nothing, and never throws. It must not move focus while the bar is open, or `Enter` and `⌘G` would stop stepping. It centers the match so the bar can't cover it.

## Replace returns the fresh match list

`replace` and `replaceAll` make the edit and return the post-edit matches, which the provider adopts instead of searching again. The query is passed on every call rather than read from a cached term, for the same interleaving reason as the id. `preserveCase` is its own argument, applied by `applyPreserveCase` (`packages/lib/src/doc-search/`). Replacement text is literal everywhere: no `$1` or `$&` expansion.

A surface sets `canReplace` from its write access. A read-only document gets search only, and `⇧⌘H` opens plain search there.

## The provider owns the session and the keys

A surface wraps its editor in `DocSearchProvider` and passes its controller. `⌘F` opens the bar or refocuses it, `⇧⌘H` opens it in replace mode, as in Google Docs, whose `⌥⌘F` inserts a footnote (`Ctrl+H` works too off macOS, where `⌘H` hides the app), `⌘G` and `⇧⌘G` step, and `Esc` closes. `⌘G` with the bar closed and a query kept reopens it without focusing the input. Every key is off while a dialog is open, because the bar would open unseen behind it. The query debounces 150 ms.

`⌘Z` and `⇧⌘Z` inside the bar's inputs go to the surface's own undo (`onUndo`, `onRedo`), so a replace is undoable without leaving the bar. `barClassName` moves the bar clear of a surface's chrome. Docs, Sheets, Stickies and the canvas apps (Slides, Vector) also tell the provider the role of what holds the right slot (`rightSlot`), a properties panel included, and the bar stands clear of that role's width, so on a tablet it moves as a thread grows the column ([LAYOUT.md](LAYOUT.md#a-columns-width-is-its-role-on-the-page)). With nothing in that slot, or on a phone, the bar keeps its own place. `onOpenChange` lets slides fit the bar into its layered `Escape` (present, edit, bar, deselect). Toolbar buttons and Edit-menu items read `useOptionalDocSearchBar()`, so a read-only surface hides "Find and replace".

## The count stays live while collaborators type

A surface republishes its controller when its document changes, and the provider re-runs the open search so *n of m* stays current. The docs and Drive editors republish through `republishThrottle` (`packages/lib/src/doc-search/`), at most every 300 ms while edits stream in, so the editor around the controller doesn't draw again per keystroke. The rerun is throttled, not debounced: slides and stickies republish on every Yjs transaction, and a steady stream of remote edits would reset a debounce forever. The rerun clamps the active index and does not reveal, so a remote edit never yanks the scroll. Because the active match is an index, a remote edit can shift it to another occurrence.

## Every surface paints with the same classes

The highlight classes live in `packages/ui/src/styles/globals.css`, so a match looks the same everywhere. Text runs get `.eigen-search-match`, or `-active` in its place for the current match; objects (stickies cards, canvas elements, slide thumbnails) get `.eigen-search-ring`, which has an `-active` variant too, and `.eigen-search-flash` is the one-shot reveal pulse. A message that Chat jumps to wears `.eigen-search-match` too, as the current match's color is too strong on a surface that large, with `.eigen-search-fade`, which takes the mark away again.

In Docs a match can lie in commented text, and ProseMirror draws the two as one span. So a comment's color is a class too, its card's color in `--comment-fill`, and the order of the rules in `globals.css` decides: a match beats a comment's color, and beats the open comment's mark, which it would vanish in. An inline `background-color` would beat them all.

## Each surface searches its own model

- Docs uses `useProseMirrorSearchController` and its `SearchHighlight` extension (`apps/docs/src/components/docs/prosemirror-search-*.ts`), the only ProseMirror editor with a find bar. It matches text nodes only, so a docs figure's or chart's caption and a chart's titles, series and categories, which the search index finds ([SEARCH.md](SEARCH.md)), find nothing in the bar. A footnote's text sits inside its reference, so docs counts and replaces it as the body's. prosemirror-search pads an inline node with content by a space on each side, so a match never joins a note to the sentence around it. The body draws no note, so its decorations reach the open note's editor through the reference's node view, and a reveal that selects a match inside a note opens that note with the match selected and the focus left in the bar ([DOCS.md](DOCS.md#an-open-story-forwards-its-edits-by-diff-found-by-its-yjs-element-or-its-id)).
- Drive's text editor uses `useCodeMirrorSearchController` (`apps/drive/src/components/editor/`), which matches the raw text with `buildSearchRegex`. It hands the editor an extension that paints the matches and hears each change, and the view is created with it.
- Sheets adapts the engine's `collectMatches` (`packages/sheet`), which scans every visible tab in display order with one match per cell. The adapter is `apps/sheets/src/components/sheets/hooks/use-search-controller.ts`. The grid rings the active match and the other matches in the lines each pane shows, at most 1,000 a pane (`SearchMatches`), because a find can match a million cells and a line can be a pixel tall.
- Stickies scans the column titles and the visible cards only, because a card the board's filter hides has no element for `reveal` to scroll to. `reveal` scrolls to the card and flashes it.
- Slides and drawings share `useCanvasDocSearch` (`packages/ui/src/components/vector/hooks/`). It lives with the canvas engine because any canvas host mounts it.

## A canvas match is an element, and the host reveals it

`searchScene` walks each element kind's `searchText` frame by frame, then in z-order inside a frame. The search index uses the same order, so the two agree on what a canvas says. A match id is the element id, and `reveal` hands the host the element, because what revealing means differs per host. The drawing app selects it and pans it to the center at the current zoom. Slides labels each match with its slide through `contextOf`, activates that slide, and rings the rail thumbnail of every slide that holds a match, because most hits sit on slides the canvas is not showing.

## A ?q= link opens the bar with focus in the document

A `?q=` term on an editor route opens the bar pre-filled, paints all matches and reveals the first, with focus left in the document. `useLatchedDocSearchTerm` (`packages/ui/src/hooks/use-latched-doc-search-term.ts`) latches the term once and strips it from the URL. It latches because the editor mounts the provider only after collab sync, and a strip timed to that mount would race it and wipe the term first. A palette file hit carries its query into an editor this way. A mail hit carries `?q=` too, and the mail app highlights the message body instead.

## The palette reads the same controller

`DocSearchProvider` publishes its controller through `usePaletteDocSearch` as `ctx.docSearch`, present only while an editor is open. The provider in `packages/lib/src/core/command-palette/providers/doc-search.ts` lists up to 6 hits under **In document**. A hit never becomes the Top hit, because its title is the matched text and would take `Enter` from a typed file name. The palette searches with every option off, the bar's defaults, so its count matches the bar's.

Choosing a hit calls `revealFromPalette` on the published `DocSearchSession`. It adopts the palette's query into the bar, paints all matches and reveals the chosen one at its index, with focus left in the document.

## Comment threads are searched on the server

A comment thread is an embedded chat the client never loads in bulk. So docs, sheets, stickies, slides and vector publish a second capability, `DocCommentSearch` (`ctx.docCommentSearch`), backed by `CommentIndex.searchComments` (`apps/api/src/lib/chat/comment-index.ts`) at `GET /collab/:ownerId/:mountId/:pathId/comments/search`. It ranks over `comments_fts`, which holds the newest part of each thread ([COMMENTS.md](COMMENTS.md#search-reads-a-recomputed-tail-of-each-thread)). A match id is the thread's `chatName`. The index holds each person an emote names by the label they show as: a member by name, never by address, and a guest by address. A match's `context` is the reference of the thread's last author, and the palette row shows that person through `usePerson`. That name is resolved on the client and not stored, so a rename shows at once.

The palette caches the call in TanStack Query keyed by `docKey`, the open document's `ownerId:mountId:pathId`, because on a shared document that owner differs from `ctx.ownerId`. Hits show under **In comments** in the `doc:` scope only, never in the unscoped palette. Each app pairs the shared `useDocCommentSearchHalf` with its own `reveal`: stickies opens the card in the board's dialog, and docs, sheets and the canvas comment host, once for slides and vector, open the thread in the comments column the way a list row does, so the anchor's reveal runs ([COMMENTS.md](COMMENTS.md#in-docs-sheets-slides-and-vector-comments-open-in-a-column-the-url-names)).

## See also

- [SEARCH.md](SEARCH.md): which file contains a term, across mail and Drive
- [COMMENTS.md](COMMENTS.md): the cards and threads behind `DocCommentSearch`
- [INLINE-EDITING.md](INLINE-EDITING.md): the Drive text editor that hosts the bar
- [CANVAS.md](CANVAS.md): the element kinds and their `searchText`
