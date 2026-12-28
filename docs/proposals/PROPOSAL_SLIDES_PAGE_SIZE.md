# Proposal: any page size in Slides, with a page setup shared with Docs

**Status:** draft, 2026-12-03, not approved and not built. It changes the deck's stored format, so it needs the owner's yes ([§ Open questions](#open-questions)). What it says about the code was true on 2026-12-03; verify each claim before building on it.

> **TLDR**: A deck is 16:9 or 4:3 today. This lets it be any size from 1 to 56 in on each side, portrait included, so Slides can make a poster, a flyer, an A4 handout or a social post. The engine already supports it: every surface reads `frame.width` and `frame.height`, and the deck already stores its physical width apart from its 1920 px frame. Only the height is limited to two values. The work is one stored key, a handful of readers, and a paper-size block taken out of Docs' Page setup into `packages/ui` that both dialogs use. About 1.5 to 2 days.

## Why Slides, not Vector

A poster is one fixed page, printed. Slides has fixed pages, a physical width, present mode, a rail of pages, and PDF and PPTX export. A two-sided flyer is a deck of two.

Vector would need artboards: frames placed on the infinite canvas, each with its own size. A `VectorFrame` has no position. Its elements store `x`/`y` relative to the frame, which works only because frame mode shows one frame at a time. Artboards need a stored position and size per frame, coordinate translation in every hit test, snap, marquee and drag across a frame edge, re-parenting an element dragged between frames, a page per frame in the export, and a physical unit for a drawing, which has none. That is an L-sized format change for the same poster. Frames in Vector stay a separate idea for boards and storyboards ([CANVAS-TODO.md](../CANVAS-TODO.md)).

## What is there today

- `SLIDE_SIZES` (`packages/lib/src/vector/frames.ts`) holds 16:9 (1920×1080) and 4:3 (1920×1440). `meta.slideSize` names one. The reader stamps it on every frame ([SLIDES.md § A deck has one slide size](../SLIDES.md#a-deck-has-one-slide-size-and-a-change-moves-nothing)).
- `meta.slideWidth` is the deck's physical width in pt, held to 128 to 4032 pt. It sets the pt per px, so font sizes read in pt.
- Every frame is 1920 px wide whatever its size. The export and preview scales divide by `FRAME_WIDTH`.
- The editor's fit, the rail, present mode, `FrameView`, and the PDF and HTML export read the frame's own size. A new deck's welcome box is the one piece placed for 16:9.
- Slides' Page setup (`apps/slides/src/components/slides/page-setup-dialog.tsx`) is two radio buttons. Docs' (`apps/docs/src/components/docs/page-setup-dialog.tsx`) has orientation, a paper size select over `PAPER_SIZES`, margins in cm, and the Pages/Page-less tabs. Its Custom entry is a disabled row that only an imported size shows.

## The design

### The stored page

`meta.slideSize` gives way to `meta.slideHeight`, the physical height in pt beside `slideWidth`. The frame stays 1920 px wide and its height is `1920 × slideHeight / slideWidth`. The reader holds both sides to PowerPoint's 1 to 56 in and the shape to at most 1:8 either way, so a fitted page never turns into a sliver. A deck with no `slideHeight` reads its height from its `slideSize` (16:9 or 4:3 of its width), so every existing deck reads as it does now without being rewritten. `readSlidePage` returns `{ slideWidth, slideHeight }` and a helper gives the frame's extent, so `SLIDE_SIZES`, `SLIDE_SIZE_KEYS` and `nearestSlideSize` go.

A change stays one sealed `updateMeta` write, one undo step, and still moves no element ([SLIDES.md](../SLIDES.md#a-deck-has-one-slide-size-and-a-change-moves-nothing)). A change of width scales the page and everything on it alike, since the px stay and the pt per px changes, so a 44 pt title on a deck made four times as wide reads 176 pt. A change of height adds or clips a band at the bottom, as now.

### Page setup

The orientation radio, the size select and `CmInput` move out of Docs' dialog into `packages/ui` as one block. It takes a list of presets and min/max sizes in mm, and adds width and height fields for Custom. Docs keeps its margins, its tabs and its Headers and footers dialog, and gains a real Custom size held to its own `MAX_PAPER_MM`.

Slides' dialog becomes the block with Slides' presets, in two groups:

- **Screen**: Widescreen 16:9, Standard 4:3, Widescreen 16:10. These keep the deck's width and set only the shape, as 4:3 does today, so switching between them never rescales the content.
- **Paper**: A4, A3, A2, A1, A0, Letter, Tabloid, 18×24 in, 24×36 in. These set both sides.

Custom sets both sides too. A new deck stays 16:9 at 960 pt.

### What reads the page

- `eigenslides-render.ts`: the blank page of an empty deck's preview.
- `to-pptx.ts`: `cx`/`cy` from the two pt values; the `screen16x9`/`screen4x3` type only when the page is exactly one of those. The odp's `mastersXml` writes any width and height already, portrait included.
- `fitSlide` (`import/slides/deck.ts`), which the pptx and the odp reader share: a Convert keeps the file's own page instead of the nearer of two shapes, so a 16:10 or A4 deck stops being letterboxed. An Import into an open deck still fits each slide to that deck's page.
- `drive-preview.tsx`: the card is `aspect-[16/9]`, so a portrait poster shows letterboxed. Acceptable at first.
- `seed-deck.ts`: unchanged, since a new deck is 16:9.

### Limits

- The font size range stays 1 to 400 pt. On an A0 poster 400 pt is about 14 cm, enough for a headline.
- 56 in caps a page at about 142 cm, so A0 fits and a banner does not.
- The canvas draws a tall frame like any other. A 1:8 page at fit is narrow on screen but still editable.

## Effort

About 1.5 to 2 days: half a day for the model and its readers, half to one day for the shared block and both dialogs, half a day for tests, SLIDES.md, the Slides help articles and a check in the browser.

## Open questions

1. **The format change.** Since 0.5.0 a change to a stored format comes with a migration. The fallback above keeps every existing deck readable without one, but a server from before this change opens a custom-size deck at its old `slideSize`, or 16:9. Owner: is the fallback enough, or does this bump the document format stamp so an older server refuses the deck?
2. **Screen presets keep the width.** This proposal says yes, so 16:9 ↔ 4:3 behaves as today. The other choice gives 4:3 PowerPoint's 10 × 7.5 in and rescales the content on every switch.
3. **The 1:8 cap.** Any shape PowerPoint allows, or a cap? This proposal picks 1:8.
