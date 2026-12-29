# Stickies (Kanban Board)

> **TLDR:** A collaborative Kanban board in `apps/stickies/src/components/stickies/`, stored as an `.eigenstickies` Drive folder whose Yjs doc is the source of truth. The board owns only columns and their order: a card is the shared `CommentCard` with its own chat, so most of the board is the comment machinery. Two things are not obvious. A concurrent merge can put a card in two columns or none, so a shared repair ranks columns by `columnOrder`. A drag writes to Yjs once, on drop.

A Stickies board is a file in Drive with columns of cards, which people drag from column to column as work moves along. Everyone the file is shared with can open it at the same time and sees the others' changes live, with an outline on the card someone is editing or dragging.

A board is a collab document, like a doc, a sheet or a slide deck, so it runs on the same Yjs backend ([COLLAB.md](COLLAB.md)). Yjs is a library for shared data that merges concurrent edits. The `.eigenstickies` file is a container, a Drive folder named like a file. Its `data.db` keeps the board's Yjs updates and snapshots, and one WebSocket per open board relays every change to the other peers. Saving, live sync, presence, access checks and version history all come from that shared code through `useCollabDoc`. Stickies only decides what goes into the doc.

A card is a comment, the same record the comments column shows in a doc or a sheet ([COMMENTS.md](COMMENTS.md)). It has the same title, description, color, attachments and creator, and the same hooks and dialogs open, edit, resolve and assign it. Two things differ. The cards live in a Yjs map called `tasks`, where the other apps use `comments`. And a card is anchored by a column that lists its id, where a doc comment hangs on a run of text.

Each comment, and so each card, gets its own chat for its replies. That chat is an `.eigenchat` room in the board's `chat/` folder, with its own database of messages, served by the chat routes like any other room ([CHAT.md](CHAT.md#a-chat-inside-a-document-is-a-comment-thread)). The card holds only the room's name. A card's status and assignee are not in Yjs. The server keeps them in the board's `comments.db`.

## The Yjs doc is the source of truth

Every change goes into the Yjs doc first. Observers then rebuild the React state (`hooks/use-board.ts` for columns, the shared comment hooks for cards), so a local edit and a peer's edit take the same path to the screen. The doc has three roots:

```
Y.Map            "tasks"        cardId → Y.Map { id, title, description, color?, chatName, creator?, createdAt?, attachments? }
Y.Map            "columns"      columnId → Y.Map { id, title, taskIds: Y.Array<string>, creator? }
Y.Array<string>  "columnOrder"  ordered column ids
```

The undo manager tracks all three roots. So a card and its column reference undo as one step, and so does a column and its place in `columnOrder`.

## A reader checks a collaborator's edit, not an older board

Stickies follow the format policy in [ROADMAP.md](ROADMAP.md) like every other document. The `tasks` root holds the cards. Any collaborator can write any value into the Yjs doc, so a reader's checks are the boundary for that edit, and each one stops a crash or an injection:

- A card is read by `readCard` (`packages/lib/src/core/comments/read-card.ts`), in the app and in the board's preview. The description is sanitized, because every viewer renders it as HTML. A field of the wrong type reads as '' or absent, because the renderers call string and date methods on it, and a `color` that is no `#rrggbb` as absent ([COMMENTS.md](COMMENTS.md#the-card-is-sanitized-where-it-is-read)). `creator` and `createdAt` are optional, and a `creator` that is no reference reads as absent. A creator is a reference, a member's id or a guest's address, and a board from before 0.5.0 holds an address, which shows as that plain address ([COMMENTS.md](COMMENTS.md#every-person-a-comment-names-is-a-reference)). A column's `creator` is written the same way and nothing reads it. A card without a string `chatName` is no card (`isCommentCard`), so it shows nowhere until a writer's tab gives it a thread ([§ A writer's tab gives a card without a thread its own](#a-writers-tab-gives-a-card-without-a-thread-its-own)). An `attachments` list keeps only file names and Drive references.
- A column is read by `readBoard` (`packages/lib/src/core/collab/yjs-utils.ts`). A `title` that isn't a string reads as '', and a `taskIds` that isn't a list as an empty one. A new card has no list to land in on such a column, so it stays off the board until the ref repair places it.
- A card's id and a column's id are their keys in `tasks` and `columns`. The stored `id` field is written but never read.
- An entry of `tasks` or `columns` that isn't a map is skipped by every reader and by the ref repair (`normalizeParentChildRefs`).
- `readBoard` drops an id from `columnOrder` or a column's `taskIds` when it names no map, as the server's in-use rule (`boardCardIds`) does. A peer's concurrent delete leaves such an id normally. The board shows a column's ids joined with the cards `useCommentCards` holds, so an id whose card that read skips drops out there, one test of what a card is. So `useBoard` observes the tasks shallowly: a card's own edits, its `chatName` included, change no id it lists.

The server's search reader keeps the map check and takes each field as stored. A wrong type can't crash it: at worst the board's search text stops early.

## A card is a shared CommentCard

The `tasks` entries are not a stickies type. They are written with the shared `writeCardToDoc(doc, 'tasks', card)` and read through `useCommentLifecycle({ mapName: 'tasks' })`, so the board and the comment layer agree on one card shape ([COMMENTS.md](COMMENTS.md)). `packages/lib/src/types/stickies.ts` holds only what the board owns: `ColumnItem` and `BoardData`.

A card is on the board when some column's `taskIds` lists it. That set is also what the lifecycle hook treats as the active cards. `createCard` creates the card's `.eigenchat` room first, stores its name as `chatName`, and writes the card and its column reference in one transaction; clicking the card opens that thread in the shared card dialog. Deleting a card removes it from its column and from `tasks` in one transaction, so there is no orphan reference and ⌘Z restores both. The chat and its `comments.db` row stay, so undo and a version revert bring the thread back with the card.

## A writer's tab gives a card without a thread its own

A board can hold a card stored without a `chatName`, such as one written before every add made a thread. On the first sync with write, which for a reader who gets write comes with the reconnect ([COLLAB.md](COLLAB.md#live-reading-and-the-session-are-checked-at-open-and-every-15-s-write-on-every-edit)), the tab gives each such card a thread, created in the board's `chat/` folder as a new card's is, all in parallel. One transaction then sets each `chatName`, only on a card that still exists and still has none. It writes under its own origin, so it syncs to peers but ⌘Z can't take it back. A failed create leaves its card as it is, and the next open tries again.

The repairs and the seed wait for a sync because only then does the tab know the board: one that was offline would add default columns to a board someone else filled. Accepted: when that sync comes before the tab's info says the person may write, the board waits for the next sync or a reload. Reopen if people see a new board stay empty.

Two writers opening the board at once, or two readers who get write at once, may both create a thread for a card. On an empty board both may add the default columns and a welcome card, so it can show two sets. A card given two threads keeps one `chatName`, and the other thread names no card. It stays in `chat/` until Delete history sweeps it, once nobody wrote in it for 72 hours, or a copy sweeps it on the copy, as any thread no card names ([COMMENTS.md](COMMENTS.md#delete-history-and-a-copy-remove-a-thread-nothing-names)). Its `comments.db` row goes with it.

A reader can't create a thread in the sharer's drive, so for a reader such a card stays hidden until someone who may write has the board open, that reader included once they get write. Until then `documentReferences`, the server's strict reader, throws on the board, so its sweep deletes nothing; after the repair it reads the board again.

## A concurrent merge can leave a card in two columns, or none

Two peers moving the same card at once can leave it in two columns' `taskIds`, or in none. `normalizeBoard` repairs that with the shared `normalizeParentChildRefs` (`packages/lib/src/core/collab/normalize-refs.ts`). It runs on the first sync with write, and inside the transaction of every drop on a target that is not an Alt duplicate, a drop that moves nothing included. A card in several columns keeps the last one. A card in no column joins the first.

**First and last come from `columnOrder`, not from Y.Map key order.** Key order is each peer's local integration order, so peers would disagree and could delete each other's survivor. A column missing from `columnOrder` ranks before every listed one, so it never receives a re-homed card: the board doesn't render it. Only when `columnOrder` lists no existing column does the repair fall back to key order. `packages/lib/src/test/core/collab/normalize-refs.test.ts` pins these cases.

The repair is idempotent. Run on sync it writes under `NORMALIZE_ORIGIN`, which no undo manager tracks, so it syncs to peers but ⌘Z can't restore the corruption. Inside a drag it joins the drag's undo step. Stickies is its only caller. The canvas needs no such repair, because an element names its own `frameId` and a frame holds no id list ([CANVAS.md](CANVAS.md#the-reader-is-the-trust-boundary)).

## Roots are read through typed accessors

The board reads its roots and id lists through `getItemMapRoot`, `getIdArrayRoot` and `getIdArray` (`packages/lib/src/core/collab/yjs-utils.ts`) instead of casting. `getItemMapRoot` types its entries `unknown`, because a peer can write a scalar where a map belongs, so the compiler makes every reader check for a `Y.Map` first. A root needs no runtime check: `doc.get` upgrades the `AbstractType` root that `Y.applyUpdate` leaves on the server, and throws only on a real mismatch. A nested list is checked with `instanceof Y.Array`, which is sound because nested types always decode with their real constructors. `getIdArray` returns undefined for a missing list.

The server reads a board in three places. Search takes its text in `apps/api/src/lib/document/stickies.ts`, the preview draws its columns and cards through `readBoard` and `readCard` ([PREVIEWS.md](PREVIEWS.md#a-board-previews-what-its-own-document-holds)), and the sweep after Delete history or a copy reads which threads and files its cards name ([DOCUMENT-CONTENT-LAYER.md](DOCUMENT-CONTENT-LAYER.md#the-references-reader-names-the-parts-a-state-uses)). The preview uses the app's readers, search takes each field as stored, and the sweep has a stricter card reader of its own. All three import what they share with the app, such as `getItemMapRoot`, through React-free subpaths, such as `@workspace/lib/collab/yjs-utils`, because the backend never imports a `core/` domain barrel.

## A drag writes to Yjs once, on drop

`hooks/use-drag-and-drop.ts` (on @dnd-kit) writes nothing while a card or column is in flight. On drop it commits the move and runs `normalizeBoard` in one transaction, bracketed by `stopCapturing`. So peers see one move, not every hover, and the move is one undo step that can't merge into the previous edit. A card dropped on itself writes nothing, so a lift and release in place adds no undo step.

Holding Alt at the drop duplicates the card instead of moving it. The copy goes through `createCard`, so it gets a fresh `chatName`: a chat room belongs to one card, so a copy never shares the original's thread. dnd-kit reports no modifier keys on drop, so the hook tracks Alt itself and resets it when the window loses focus. Otherwise an Alt+Tab would swallow the keyup and make the next plain drag a duplicate.

## On touch a hold drags and a swipe scrolls

A board on a phone is mostly cards and column headers, so a finger must be able to scroll across them. `board.tsx` gives dnd-kit two sensors: a mouse drags after `DRAG_THRESHOLD_PX`, and a finger after a 250 ms still hold, with the same 5 px tolerance (`TouchSensor`). A finger that moves sooner scrolls the board or the column. Cards and column headers are `touch-action: manipulation`, not `none`, so the browser keeps the swipe.

The hold belongs to the drag, so a card has no long-press of its own: a 500 ms `useLongPress` would never fire under a 250 ms lift. Instead a lifted card let go where it was lifted opens the card menu (`handlePointerUp` in `sortable-card.tsx`), by a finger or a pen, and the drop on itself writes nothing. A finger that left the spot on the way never counts as in place (`handlePointerMove`), since the board pages under a finger held at its edge and the finger can come back to where it started with the card in another column ([§ A drag writes to Yjs once, on drop](#a-drag-writes-to-yjs-once-on-drop)). Chrome on Android sends its own `contextmenu` about 500 ms into a still press, while the card is already lifted, so the card ignores a `contextmenu` during a drag; otherwise the menu would open under the moving card. A drag the browser cancels, such as on a resize when the URL bar slides, clears the drag state (`onDragCancel`), so peers stop seeing the card as worked on.

On a phone a column fills the screen and the board snaps to whole columns, so a drag reaches another column by paging (`useEdgePaging`, `hooks/use-edge-paging.ts`): a finger held at the board's left or right edge for `EDGE_HOLD_MS` slides it one column that way, and one more for each further hold. dnd-kit's edge scroll skips the board there (`canScroll`), since it moves a few pixels at a time and the snap pulls each step back, so the board did not move at all. It still scrolls a column's own list. The hook reads the finger from `pointermove` on the window, which a touch drag keeps firing because dnd-kit stops the browser's panning.

## A follower scrolls every column, and snaps again only from their own scroll

A click on someone's picture follows them ([COLLAB.md § A view is shared as a place](COLLAB.md#a-view-is-shared-as-a-place-in-the-document-never-as-pixels)). On a board what they see is the column in the middle of their screen and, for every column that isn't at its top, the first card in view and how much of it is scrolled away. So everyone has the same card at the top of a column, also of one off their screen and with cards of another height on a phone. `boardView` (`apps/stickies/src/components/stickies/board-view.ts`) reads that off the page and finds it back, and `useBoardFollow` wires it.

- **At the start of a board "the middle" is the column the snap would rest at.** Several columns are as near to the middle as they can get there, and naming the one that happens to lie in the middle would push a follower with the same window a bit off the start.
- **A smaller screen shifts to the thing the person moved last,** their mouse or the card they have open or drag. It shows the whole column with that thing, and a window where the thing shows already never shifts ([COLLAB.md](COLLAB.md#a-view-is-shared-as-a-place-in-the-document-never-as-pixels)).
- **The snap and the smooth scrolling are off while you follow, and come back with your own next sideways scroll.** A shifted board stands between two columns, so a snap at the moment Follow ends would slide it under the click that ended it.
- **A mouse is a spot on a card, or on a column where no card is.** It is the nearest card between, beside and under cards, so the arrow has a place everywhere. It hides when that card is scrolled away or filtered out for the follower.
- **`boardView` counts on the shape of a `Column`:** the header first, the scrolling list last, and in the list's first child one element per card in order. It finds a card by its place in that row, so a frame measures a few cards of a column, not all of them. `board-view.test.tsx` renders the real `Column`, so another shape fails there.
- **The open card is followed as any open comment is** ([COLLAB.md § A view is shared as a place](COLLAB.md#a-view-is-shared-as-a-place-in-the-document-never-as-pixels)), so it is no part of the view. Only the fact that it is open travels, never a draft. A card the filter hides opens too, a deleted one they open from the activity opens as deleted, and a comment this board doesn't know changes nothing. When a card without a comment row is deleted, the board closes its dialog itself, and a second close would go back past the board.
- **A card that Follow opened isn't in your `selection`,** or your name would appear on it on the board of the person you follow. Once Follow ends the card stays open and goes out, as it is yours then. A sheet you were taken to works the same way ([SHEETS.md](SHEETS.md#a-followed-view-is-the-cell-in-the-corner-past-the-frozen-panes)).
- **A card or column that is gone leaves that scroll alone,** and the view leaves out the columns farthest from the middle when it would pass the size the server takes, which stand at their top for a follower ([COLLAB.md](COLLAB.md#awareness-frames-are-validated-before-apply)).

## The board reuses the comment UI

Most of `board.tsx` wires shared comment modules rather than board code:

- `CommentCardDialog` for the open card and its edit form, and `CommentLifecycleDialogs` for a card's right-click menu and the delete question.
- `colorSurface(color)` draws a colored card, as `CardTile` on the board and as `CardBody` when open, in the same soft tone as a calendar event in its family's 500 ([LAYOUT.md](LAYOUT.md#an-item-is-one-square-block-and-an-opened-item-reads-block-meta-sections)). A place that picks or filters by a card's color, such as the card form, the card's menu and the filter row, shows each color's strong dot (`softMark`), as the pale ones look alike in dark mode.
- `.eigen-block` is the square shape of a card on the board, its drag overlay, a comment card and a calendar event, so cards and events look like one app ([LAYOUT.md](LAYOUT.md#an-item-is-one-square-block-and-an-opened-item-reads-block-meta-sections)).
- `useCommentFilter('all')` drives column contents, so resolved cards stay on the board. The toolbar adds a color row and the filter menu, whose trigger counts the cards that pass while a filter is on ([COMMENTS.md](COMMENTS.md#the-filter-lives-on-the-surface-it-filters)).
- The activity is a `panel`-wide `DetailColumn` under the toolbar at `?panel=activity`, which the board draws itself rather than through `CommentsColumn`, because a card opens in the board's dialog, not in a column. `useCommentHost` keeps both in the URL on one history entry: a row opens its card at `?chat=` by replace, closing the card goes back to the activity, and a card link's `?card=` becomes its `?chat=` ([COMMENTS.md](COMMENTS.md#the-open-thread-is-the-urls-chat)). On a phone `PhoneDetail` shows it full screen and hides the board, which stays mounted, and while the focus is in it the board's undo keys stand down (`useFocusInDetail`).
- One `useContextMenu` opens on right-click and, on touch, on a held card let go in place ([§ On touch a hold drags and a swipe scrolls](#on-touch-a-hold-drags-and-a-swipe-scrolls)).
- `DocSearchProvider` with `useStickiesDocSearch` highlights matching cards and columns. The palette's comment search reveals a card by its `chatName`.

## Ticking the last box of a checklist celebrates now and then

A card's description can hold a task list, and the card shows how far it is done. `countTaskItems` (`packages/lib/src/core/html.ts`) is the one count, for the card's progress bar and for the dialog. When a click in `CardBody` ticks the last open box of a list with at least two items, it calls `celebrate` from `useCelebrate` (`packages/ui/src/components/celebrate/`), and confetti sprays from the box. Because `CardDetail`, the content of every card dialog, renders `CardBody`, a comment card in a doc or a sheet gets the same.

The reward should stay a surprise and never turn into a chore, so the rules are strict. Only the user's own click fires it: a peer's edit or a refetch changes the description without a click. The hook rolls a one-in-three chance, and the dialog calls it once per opening, so unticking and re-ticking the last box can't farm it. A list of one item is a toggle, not a list. Under `prefers-reduced-motion` the ticked box glows instead of the burst. The click saves the description, and the parent draws it again a moment later, which replaces every box in the page; a glow on the clicked box would play on a node that is gone. So the dialog keeps the box's place in the list and celebrates from the box at that place once the new description is drawn. The personal setting `UserSettings.celebrations` turns it off, and missing means on, because a delight that's off by default is never found. Ticking a box in the card's edit form doesn't celebrate. Stick figures and more triggers are proposed in [PROPOSAL_CELEBRATIONS.md](proposals/PROPOSAL_CELEBRATIONS.md).

The burst is our own code, one canvas over the page that clicks pass through, rather than a package, since it is small enough to write and a package needs its own approval. Its pieces take the first eight accent colors in the order chart series get them, pink first, and a second burst while one runs is dropped.

## What we could add next

- A celebration could now and then be a cheering stick figure instead of confetti, and more completions could celebrate, such as a resolved last comment or a finished board ([CANVAS-TODO.md](CANVAS-TODO.md#features)).
- An opened sticky could say which column it is in ([ROADMAP.md](ROADMAP.md#comments-and-chat)).
- A board could also show as a list of its cards, an opened card in a detail column as in Mail and Contacts ([LAYOUT.md](LAYOUT.md#a-detail-column-opens-at-the-right-under-the-bar-that-spans-the-screen)), with `CardDetail` in the column's body. The view sits under `Board`, so the Y.Doc provider stays above both views, and the board itself keeps its dialog. Build it when someone asks.
- A board's history ("Anna moved card X", "Bob created column Y") could live inside the document, so it travels with a copy, a download and a version. Today it is the file's activity events (`card-added`, `card-moved`), which stay with the Drive path. The actors would be stored as references, shown by the same name lookup as everywhere ([IDENTITY.md](IDENTITY.md#a-person-is-shown-by-looking-up-their-reference)). A column's `creator` is kept for this. Planned for after 1.0 ([ROADMAP-POST-1.md](ROADMAP-POST-1.md#deferred-large-net-new-builds-or-low-value-per-effort-today)).

## See also

- [COMMENTS.md](COMMENTS.md): the card model, lifecycle hooks and shared components
- [COLLAB.md](COLLAB.md): the Yjs server, `useCollabDoc` and version restore
- [CANVAS.md](CANVAS.md): how the canvas repairs a merge in its reader instead
