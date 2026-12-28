# Slides

> **TLDR:** A deck is a set of slides that people edit together and then present. Underneath, it is a canvas document whose pages are frames of one size per deck, any size from a business card to an A0 poster, drawn by the canvas engine ([CANVAS.md](CANVAS.md)). `apps/slides/src/components/slides/` is a thin shell over the engine's `CanvasEditor`: it adds the slide rail and its phone strip, present mode, the slide background panel, the speaker notes and the slide counter.

A deck is a `.eigenslides` file. Each slide is a frame: one page of the canvas, stored in the `frames` map of the deck's Yjs document ([COLLAB.md](COLLAB.md)). Every element on the deck sits on one frame and stores its position relative to it. The shell mounts the canvas in frame mode, which shows only the active slide, fitted to the screen. Everything else (elements, tools, keymap, clipboard, rich text, comments, ⌘F, previews, export) is the engine's.

So the shell adds only what the engine has no word for: a deck as an ordered list of slides on one page, which has a size in print. Six things in it surprise people:

- The first writer to open an empty deck seeds it, under fixed ids ([§ The first writer seeds an empty deck](#the-first-writer-seeds-an-empty-deck)).
- A reorder rewrites one key ([§ A reorder rewrites one key](#a-reorder-rewrites-one-key)).
- A background reaches other slides only through an explicit button ([§ A background reaches other slides only through a button](#a-background-reaches-other-slides-only-through-a-button)).
- The deck writer, which a Convert and an Import… write through, inserts an update under fresh ids and rewrites nothing the deck holds; only an Import… that replaces clears the deck ([§ The deck writer inserts under fresh ids](#the-deck-writer-inserts-under-fresh-ids-and-only-a-replace-clears-the-deck)).
- A new page size moves no element. A flatter page hides what sits below its edge, and a wider one makes the text larger with it ([§ A deck has one page of any size, and a change moves nothing](#a-deck-has-one-page-of-any-size-and-a-change-moves-nothing)).
- A text size is stored in px and shown in pt, at the deck's own width, so a pptx's 44 pt title stays 44 pt ([§ A deck has a physical width, so its text sizes read in pt](#a-deck-has-a-physical-width-so-its-text-sizes-read-in-pt)).

## A slide is a frame, and the shell adds only the deck's words

A slide is a `VectorFrame` (`packages/lib/src/vector/frames.ts`): an id, a fractional `index`, a name, a serialized `BackgroundFill` and its speaker notes. Its size comes from the deck's page, and its elements carry its `frameId` ([CANVAS.md](CANVAS.md#every-stored-field-is-a-scalar)). Every element kind works on a slide. `SLIDES_STYLE_DEFAULTS` (flat, solid, Inter) decides only how a new element looks.

The shell mounts `CanvasEditor` with `viewport="frame"`, so the slide always fits its space, with no zoom and no free pan ([CANVAS.md](CANVAS.md#frame-mode-always-shows-the-whole-page)). It fills the shared `CanvasToolbar`'s three host slots: `fileItems` with Page setup, `insertItems` with New slide and `centerItems` with Present. The engine has no notion of slides, so the slide menu (New slide above or below, Duplicate, Delete) lives in the shell. It opens from a rail thumbnail and from a right-click on empty canvas, where `CanvasEditor`'s `backgroundMenu` puts the slide rows below the canvas' own Paste. The last slide can't be deleted. A phone gets the deck view-only. In place of the rail, `SlideStrip` puts the same thumbnails in one row under the slide, so a tap jumps to any slide of a long deck ([MOBILE.md](MOBILE.md)).

## A deck has one page of any size, and a change moves nothing

A deck's page is two numbers in its `meta` root, `slideWidth` and `slideHeight`, its sides in pt. Every slide has that page, and a frame stores no size of its own. The only rule on a page is PowerPoint's: a side is 1 to 56 in (`MIN_SLIDE_SIDE` and `MAX_SLIDE_SIDE`, `packages/lib/src/vector/frames.ts`). Any shape within that is a page, so a deck can be a poster, a flyer or an A4 handout. `readSlidePage` holds each side to the range, because any peer writes the map.

**The frame is 1920 px wide whatever the page.** `slideExtent` gives it the height the page's shape asks for: 1080 px at 16:9, 1440 at 4:3, about 2715 on A4 portrait. Elements store px on that frame, so a new page rewrites none of them and moves nothing sideways, and the export and preview scales, which divide by `FRAME_WIDTH`, hold for every deck. The page's width in pt only says how large those 1920 px are in print. So a width change scales the page and all on it alike: on a deck made twice as wide, a 44 pt title reads 88 pt. Everything that draws a slide reads `frame.width` and `frame.height`: the editor's fit, snap and off-page guard, the rail, present mode, the export and the preview.

A change is one `updateMeta` write of both sides, sealed, so it is one undo step and nobody sees a page with one new side. `meta` is in the deck's version-restore roots. Elements keep their stored position and size, as in Google Slides, so a page that is taller for its width gets a band at the bottom, and a flatter one clips what sits below its edge, on the canvas, the rail, in present mode and the exports. That is not deleted: ⌘A and a marquee still reach it, and undo or the old page shows it again. Rescaling or re-centering the content would rewrite every element, a bigger write than a page change should be.

File → **Page setup…** (`page-setup-dialog.tsx`) has Docs' orientation and size fields, `PageSizeFields` in `packages/ui`, which take a list of sizes and a range from the app and offer Custom for a typed size. Slides lists Google's screen shapes, 16:9, 4:3 and 16:10, then poster sizes, then Docs' papers. A viewer or a phone sees it read-only. Every row is a fixed size, whatever page the deck has. The screen shapes are 13.33 in (33.9 cm) wide, as a new deck is, so a new deck that switches shape keeps its width, and with it its text sizes. Picking a screen shape gives it landscape, as it is listed, and Portrait then sets it upright; a poster or a paper takes the orientation the dialog shows. A stored page has no name, so the list shows the size it matches within 1 mm, either way round, and Custom when there is none, as for Google's 10 in wide deck.

Until the user changes something, the open dialog shows the deck's page as it is now, a peer's change included. Apply writes only a page that differs from the deck's, so an untouched Apply never overwrites a peer.

The page arrives as a new frame extent with the same frame id, whether this tab or a peer wrote it. `useViewport` re-fits on a change of the extent as it does on a frame switch; without that, the old zoom would stay and cut off the bottom of a slide that grew. Two places have a box of their own that a tall page must fit. A thumbnail in the rail is at most as tall as its column is wide, and in the phone strip at most as tall as a 4:3 slide's, so a tall page gets a narrower tile (`frameTileWidth`) instead of filling the rail or taking the room of the slide above the strip. The drive hero is a fixed 16:9 box, so a taller first slide narrows to the hero's height there (`.drive-preview-hero .page-fit` in `globals.css`).

Accepted: a deck from before `slideHeight` is read through its old `slideSize`, 4:3 or else 16:9 of its width, and never rewritten, because without it today's 4:3 decks would open as 16:9. It is an exception, the owner's, to the rule that old data is converted once ([CODE-STANDARDS.md](CODE-STANDARDS.md)). A conversion would protect nothing, since nothing reads the document's format stamp yet: a server from before the change would open the deck all the same, at 16:9 or its old `slideSize`. It loses nothing, and the page returns after an update, but for two cases. An Import… that replaces on that older server leaves the old `slideHeight` beside a new width, and a size picked there in Page setup is ignored after the update, since it is written as a `slideSize` and the stored `slideHeight` wins. Reopen when the migration machinery reads the stamp ([ROADMAP-POST-1.md](ROADMAP-POST-1.md#format-change-work)).

## A deck has a physical width, so its text sizes read in pt

The canvas stores every size in px of the 1920 px frame, the same engine and the same fields a drawing has ([CANVAS.md](CANVAS.md)). The width of the deck's page is in pt, so a deck has a pt per px of its own. `slidePxToPt` and `slidePtToPx` in `packages/lib/src/vector/frames.ts` are the one conversion, and every place a deck meets pt goes through them: the Size and Letter rows, the pptx reader and writer, and the PDF's sheet. PowerPoint, Google Slides and Keynote all speak pt on a page, and a pptx's sizes only survive the trip when the deck has the file's width: one fixed width would show PowerPoint's 13.33 in widescreen title, 44 pt, as 33 pt.

A new deck is PowerPoint's widescreen, 960 by 540 pt (`DEFAULT_SCENE_META`), so a pt is exactly 2 px; the seeder writes it, and the reader reads a width that is missing or no number as 960 and holds a number to a page's range. Page setup's 4:3 has the same width, 13.33 by 10 in, so it is still 2 px a pt, not PowerPoint's 10 by 7.5 in, which would be 8/3.

The panel's Size row (`FontSizeRow`, `packages/ui/src/components/properties-panel/`) shows a deck's sizes in pt on the half-point grid of `packages/lib/src/constants/fonts.ts`, through the `FontSizeStepper` Docs and Sheets use, with its 1 pt steps and its 1 to 400 pt range. A step moves each selected box from its own size. The Letter row shows a deck's letter spacing in pt to the hundredth, as pptx writes it. A drawing has no page, so the same rows show px. **Every row rounds only what it shows.** The stored px is written only when the user sets a value, so a box pasted from a deck into a drawing, or into a deck of another width, keeps its px to the bit, and selecting a box never rewrites it. Its shown pt changes with the width: a copy keeps the look, not the number. Positions, sizes, padding and the stroke width stay px in both apps. The stroke width is a number field shown to the hundredth, as a pptx line lands between whole px: 1 pt is 2.67 px on a 10 in deck, and the reader and the writer carry it exactly, to the EMU. A panel number field away from the caret shows at least its step's decimals and up to two of the value's own (`PropertyNumberInput`): 16 at a step of 0.01 is 16.00, the 2.67 px stroke at a step of 1 stays 2.67, and 3 stays 3. It rounds the decimal the value prints as: `toFixed` rounds the binary value, and would show 1.15 to one decimal as 1.1.

The reader's px range for a font size is one for decks and drawings, because a paste between them keeps its px: 1 pt on the widest deck to 400 pt on a 10 in one (`MAX_FONT_SIZE_PX`), so every deck from 10 in wide reaches all of fonts.ts' range and a drawing's text stops near 1,067 px.

Accepted: a deck narrower than 10 in stops short of 400 pt text, A4 portrait at about 331 pt, and a border over 100 px or padding over 200 px is held there on import, which is fewer pt the narrower the page: 100 px is 37.5 pt on a 10 in page and 21.9 on A5 portrait. Text over 400 pt, Eigen's largest, comes in as 400 on a big page too. Higher tops would hold for every drawing and deck, since they share one range. Reopen if someone needs larger letters or thicker lines.

## The first writer seeds an empty deck

Creating a deck writes no Yjs content, so the first writer to open an empty deck adds a title slide (`seed-deck.ts`). It writes in one transaction under its own origin, so ⌘Z can't empty the deck. It tests the live Y.Doc, not React state, so a second effect pass adds nothing. The frame and the title box use fixed ids, so two people opening the same empty deck at once converge on one title slide instead of two.

The reader reads only `elements`, `frames` and `meta`. A deck with no frames is empty whatever other roots it holds, so it opens as a new one and gets seeded. It keeps the page its `meta` holds, which a converted file without slides brought in.

Accepted: the welcome box is placed for a 16:9 page, so a converted file without slides on another page shows it off center. Every other empty deck is 16:9, and the box is there to be typed over. Reopen if a new deck can start on another page.

## A reorder rewrites one key

The rail (`slide-panel.tsx`) is a dnd-kit sortable list of `FrameThumbnail`s. A drop calls `moveFrame(id, afterId)`, which rewrites the moved frame's fractional `index` and nothing else, so a peer's concurrent rename of either slide survives. On a tablet a swipe scrolls the rail and a hold lifts a slide, with the sensors of a Stickies board ([STICKIES.md](STICKIES.md#on-touch-a-hold-drags-and-a-swipe-scrolls)), and a slide let go in place opens its menu. The rail reads that from the drag's own `delta`, which counts what the rail scrolled. So a finger that left and came back opens the menu too, unless the rail scrolled under it: the slide is then somewhere else. A drag scrolls the rail only in the outer twentieth at its top and bottom, not in dnd-kit's own fifth, because a finger that holds still drifts a pixel or two, and that scrolled a slide near the edge away instead of opening its menu. Accepted: a hold inside that strip, 35 px of a 700 px rail, can still do so. The rail and the phone strip group the scene's elements by frame once per render and hand each thumbnail its own list, so a long deck doesn't filter the scene once per thumbnail. A change to an element's own fields, such as a typed letter, renders one thumbnail again, and an add, a delete or a reorder renders them all ([CANVAS.md](CANVAS.md#an-edit-reads-only-the-elements-it-touched)). A tile draws each picture from its still thumbnail (`resolveMediaThumbnailUrl`), not its preview, so a deck full of GIFs doesn't play them all at once in the rail, and opening it loads a few hundred KB for the rail instead of every animated preview. The slide itself and present mode draw the previews, which play.

## The active slide survives its own deletion

`useActiveFrame` (`packages/ui/src/components/vector/hooks/`) keeps the current slide while it exists. When it vanishes, through an undo of its add or a peer's delete, the slide now at its position takes over, clamped to the ends. So the user lands on a neighbor, never on nothing. Every move to another slide, a rail click, a swipe, present mode's paging or that handover, trims the selection to the new slide's elements in the same render, so the panel never shows a box from the slide just left. It trims rather than clears, because a reveal goes to a slide and selects there in one step. The hook also gives the counter its index and the phone swipe its step.

## Revealing an element goes to its slide first

The comments column and ⌘F span the whole deck while the canvas shows one slide. So both reveal through one callback: activate the element's slide, then select the element. An element whose slide is gone is selected in place, because switching to a missing frame would empty the canvas. ⌘F labels each match with its slide and rings the thumbnails that hold one, in the rail or the phone strip ([IN_DOCUMENT_SEARCH.md](IN_DOCUMENT_SEARCH.md), [COMMENTS.md](COMMENTS.md)). Presence carries the frame, so a peer's cursor shows only on the slide they are on.

## Present mode replaces the editor

`present-mode.tsx` draws the slide with `FrameView`, the same read-only page the rail draws, so the presenter shows what the editor shows. The doc hook stays mounted above it, so leaving returns to the same slide and the unsynced-edits guard keeps working. Present claims Escape in the capture phase, as the outermost layer ([CANVAS.md](CANVAS.md#escape-is-layered-per-host-on-purpose)).

Present mode asks for fullscreen but works without it, as on iOS Safari, which lacks the fullscreen API, or after a refused request: the overlay is `fixed inset-0` with its own exit X. It leaves present when fullscreen ends outside its control, such as the browser's own Esc or Android's back gesture (`editor.tsx`).

A click moves forward and a right-click back, and a clicker's arrow, Page and space keys do the same. A click past the last slide leaves present mode. A right-click on the first slide stays put, because leaving on a backward mis-click would be a surprise. Links in a text box or a shape work, because present mode is the one place the layers take pointer events. `deckOwnsClick` keeps a press on a link from also moving the deck.

The presenter's mouse goes out as it does in the editor, so whoever is on that slide sees the named arrow, a follower among them ([COLLAB.md](COLLAB.md#a-view-is-shared-as-a-place-in-the-document-never-as-pixels)). It goes away when the presenter's own cursor hides, or a mouse at rest would lie on the slide for as long as they talk. Only a move sends it, so a click that steps on doesn't make it flash.

While a slide shows, the pictures of the next slide, its image elements and its background, load at low priority, so a step forward draws them at once. Only that one slide loads ahead, not the deck, so presenting a large deck on a phone doesn't download all of it. The load asks for the same preview URL the slide draws, so the step finds it in the browser's cache.

## A background reaches other slides only through a button

The background panel (`slide-background-panel.tsx`) mounts in the engine panel's no-selection slot (`emptySection`), because "following slides" is a slides idea the engine doesn't have. A pick paints the current slide at once. Two buttons under it, Apply to following slides and Apply to all slides, copy that paint on (`targetFrameIds` in `apply-to.ts`), each in one `updateFrames` write, so one press is one undo step. So recoloring the deck is an explicit act, never a side effect of a color drag. A stale slide id applies to nothing, never to the deck.

A background is a `BackgroundFill` (`packages/lib/src/types/background.ts`): solid, a two-stop linear gradient, or an image sized `cover` or `contain`. `getBackgroundStyle` renders it on the canvas, the rail and in present mode, and `backgroundCss` renders it on the server, so a gradient prints the way it looks. An image is copied into the container's `media/` folder and stored by name ([MEDIA-REFERENCES.md](MEDIA-REFERENCES.md)).

## Speaker notes are one field of the slide

A slide's notes are one frame key, `notes`: LightEditor HTML, as a text box's `html`, read through the same `htmlField` with its 64 KB cap. A deck from before the key reads as having none. With nothing selected, the panel shows them under the background in a `LightEditor` (`slide-notes-panel.tsx`), which writes every keystroke straight through, and one visit to the field is one undo step. The whole string is one value, so when two people type in one slide's notes at once, the last writer wins, as in a text box.

`LightEditor` reads its content only when it mounts. So stored notes that change while the field has no focus, by a peer, an undo or a version restore, mount a new one, and while it has the focus they wait, so nothing moves the caret. The editor undoes its own typing, and the field keeps ⌘Z from the canvas, which would undo a second thing.

A duplicated slide takes its notes along, and a pptx and an odp carry them in and out ([EXPORT.md](EXPORT.md#a-decks-pptx-is-written-from-the-scene-one-drawingml-shape-per-element)). Present mode, the previews, search and the PDF and web page exports leave them out. They are not private: a deck's document goes whole to everyone who can open it, so a viewer's browser receives the notes, though only an editor sees the field.

## The deck writer inserts under fresh ids, and only a replace clears the deck

The server has a deck writer for the pptx and odp imports, `apps/api/src/lib/document/slides.ts`: Convert to Slides on a `.pptx` or `.odp` in Drive, and File › Import… in an open deck ([EXPORT.md](EXPORT.md#a-pptx-import-adds-slides-and-leaves-a-box-where-it-cant-draw)). The update is untrusted, so `readSlidesUpdate` first reads it back through the reader in a scratch doc: a record the reader would heal or drop for a hostile peer is healed or dropped here, and only the clean scene is written ([CANVAS.md](CANVAS.md#the-reader-is-the-trust-boundary)). The caller bounds the update's size and record count, and hands it media names that are already free in the deck's `media/` folder, since the writer stores them as given.

Every write is one transaction, and every slide and element gets a fresh id. Element frame ids and arrow bindings are remapped to the new ids, and an imported element starts with no comment cards. The work is linear in the update's records.

`insertSlidesIntoYjs` is Import…'s default. It places the file's slides after the slide the user is on, the one the client names, through `frameKeysAfter` (`packages/lib/src/vector/write-vector.ts`), the key arithmetic the editor's New slide uses, and after the last slide when that one is gone. Slides sharing a key, two peers' new slides after one slide, sort by id, and a slide placed after one of them goes after all of them, since no key lies between: `keysAfter` (`fractional-index.ts`), the rule a canvas z-order move places by too. Unlike that move, a slide's placement writes no repair, since it rewrites no other slide. Nothing already in the deck is cleared or rewritten, and its `meta` stays, because an open tab's undo stack and its comments point at those Y.Maps.

`replaceSlidesInYjs` clears the deck's frames and elements and writes the file's with its `meta`, the file's own page included. Convert fills a brand-new deck through it, and Import… replaces an open one through it, after a version is saved, since the cleared records orphan their comment cards ([EXPORT.md](EXPORT.md#a-replace-saves-a-version-first)). A file with no slides leaves a converted deck with none, and the first writer to open it seeds it like a new one, so there is one empty-deck path. An Import… of such a file writes nothing and says so, rather than adding nothing silently or emptying the deck.

## Export and preview render the pages the canvas draws

The server compositor (`apps/api/src/lib/export/canvas/`) turns each frame into one page of positioned layers, the boxes the live canvas gives each element. The HTML and PDF export print those pages at the deck's width ([EXPORT.md](EXPORT.md#a-deck-prints-each-frame-at-its-own-width)), and the drive preview renders the first slides of the same pages ([PREVIEWS.md](PREVIEWS.md#an-eigen-document-previews-a-slice-off-the-event-loop)). The pptx export writes each frame as a slide of DrawingML shapes from the scene itself, because PowerPoint needs shapes it can edit, not positioned HTML ([EXPORT.md](EXPORT.md#a-decks-pptx-is-written-from-the-scene-one-drawingml-shape-per-element)). Search indexes a deck through the canvas collector ([SEARCH.md](SEARCH.md)).

## What we could add next

- A presenter view that shows the speaker notes, and video on a slide ([CANVAS-TODO.md](CANVAS-TODO.md#features)).
- Selecting, copying and pasting whole slides in the rail ([CANVAS-TODO.md](CANVAS-TODO.md#features)).
- Zoom while editing ([CANVAS-TODO.md](CANVAS-TODO.md#features)).

## See also

- [CANVAS.md](CANVAS.md): the engine, frame mode and the element model
- [MOBILE.md](MOBILE.md): the view-only deck on a phone
