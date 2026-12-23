# Canvas Engine

> **TLDR:** A drawing and a slide deck are the same thing underneath: a page of elements (shapes, lines, arrows, text boxes, images, freehand strokes) that people place freely and edit together. One engine stores, draws and edits both. `packages/lib/src/vector/` is the half without React, which the server runs too. `packages/ui/src/components/vector/` is the editor, `CanvasEditor`. The Vector app mounts it as an infinite canvas, and the Slides app shows one slide-sized page at a time ([SLIDES.md](SLIDES.md)).

A drawing is a `.eigenvector` file and a deck is a `.eigenslides` file. Both are collab documents ([COLLAB.md](COLLAB.md)): the content is a Yjs document that every open editor holds a copy of, and the server relays and stores the changes. Both use the same three roots in it. `elements` holds one small map per element: its type, position, size, rotation, colors, and whatever that type needs, such as the points of a line or the HTML of a text box. A shape holds text the same way a text box does. `frames` holds the slides of a deck. A frame is one page of fixed size, and an element on a slide names its frame. Only a deck writes frames, so a drawing has none. `meta` holds the background, and in a deck also the slide size and physical width.

An element's type is called its kind. Each kind is one `defineKind` module that answers every question the engine has about it: its defaults, how to read and validate it, its bounds, whether a click hits it, and how to draw it. Rendering, bounds, hit testing and the panel never ask "is this a rectangle". They ask the kind. Adding a shape is adding that module, plus its name in `VectorElementType` and its entries in `ELEMENT_KINDS` and `ELEMENT_KIND_UI`.

Nothing in a stored document is trusted. Any collaborator, or a forged paste, can write any value. So one function, the reader, turns the Yjs document into a clean scene and repairs what it finds, and everything else works from that scene. The server runs the same reader for previews, export and search.

Drawing is the same on screen and on the server. Each element becomes one layer: a positioned box with the kind's SVG or HTML inside. The live canvas and the server's PDF and preview build that layer with the same code, so an export looks like the screen.

Two more terms come back often. A host is the app that mounts `CanvasEditor` and decides how new elements look: the Vector app or the Slides app. Frame mode is how Slides mounts the canvas: it shows the active frame only, fitted to the screen.

The sections cover the stored fields, the reader, the writer, kinds, what the generic style fields mean on a composite element, layers, arrows that stay attached to shapes (bindings), elbow arrows, the viewport, frame mode, undo, text editing, Escape and touch. Three things in them surprise people:

- The reader's repairs live only in the scene it returns. A repaired field is stored only when a later write sets that same field ([§ The reader is the trust boundary](#the-reader-is-the-trust-boundary)).
- One discrete op, such as a delete or a panel change, is one undo step ([§ One discrete op is one undo step](#one-discrete-op-is-one-undo-step)).
- An arrow's binding lives on the arrow alone and re-glues in the shape's own transaction ([§ A binding is stored on the arrow only](#a-binding-is-stored-on-the-arrow-only)).

## Every stored field is a scalar

An element is a flat Yjs map of scalars and strings (`packages/lib/src/vector/types.ts`). Lists and objects ride JSON strings: `points`, `pressures`, `commentCardIds`, `fill`, the bindings, and a chart's spec as one string per part, `specChart` to `specData`, so two peers who edit two parts of a chart both keep their edit. So reading an element is a set of primitive reads, and the write whitelist `ELEMENT_FIELDS` is a list of key names. A kind's fields are the keys of its defaults, and the chart kind's defaults write every part (`newChartSpecParts`), so the whitelist holds them all.

`fill` is paint and hatch style in one scalar (`fill.ts`). Colors are hex or the `transparent` token only, so no `url(...)` paint server reaches an export. Anything malformed reads as `TRANSPARENT_FILL`, so a corrupt peer write never throws on a render path.

A picture's `crop` is one string too, the share of the source cut off its left, top, right and bottom, such as `0.1 0 0.25 0` (`image-crop.ts`), so two people who crop at once never mix halves of two crops ([§ A crop says which part of a picture its box shows](#a-crop-says-which-part-of-a-picture-its-box-shows)).

A missing `roughness` reads as 0, so an old element stays crisp. A missing `seed` reads as 1, because roughjs picks a random seed for 0 and would redraw the jitter on every render.

A frame's size is the deck's slide size, `meta.slideSize` read through `SLIDE_SIZES` (1920×1080 or 1920×1440), and is never stored on the frame ([SLIDES.md](SLIDES.md#a-deck-has-one-slide-size-and-a-change-moves-nothing)). An element with a `frameId` stores `x`/`y` relative to the frame origin, so frame mode needs no coordinate translation. Elements may overhang; the frame clips them. A deck also has a physical width, `meta.slideWidth`, which only converts its px to pt ([SLIDES.md](SLIDES.md#a-deck-has-a-physical-width-so-its-text-sizes-read-in-pt)); a drawing has none, and both store the same px.

The `html` of a text box or a shape is one scalar, so two people typing in one element resolve last-writer-wins for all of its text ([ROADMAP-POST-1.md](ROADMAP-POST-1.md)).

## The reader is the trust boundary

`readVectorFromDoc` (`read-vector.ts`) turns a Y.Doc into a `VectorScene`. It is React-free, so the API's transform process runs it too. Each kind's `read` validates its own fields: enums, clamps, string caps, color tokens. Then it repairs what a concurrent merge can leave: colliding fractional indices get fresh ones, an element whose `frameId` names no frame moves to the first frame, and a binding to a missing shape is dropped. The repair lives only in the returned scene. Nothing writes it back: `updateElements` writes only the fields it is given, so a repaired field is stored only when a later write sets that same field, and a key it isn't given, such as a newer build's chart part, stays as stored. It can't sanitize rich-text `html`, which needs a DOM, so the layers that render it do ([§ One layer per element](#one-layer-per-element-on-the-canvas-and-on-the-server)). It does keep `html` as stored only when one linear tag scan finds it editor-shaped: LightEditor tags in plain syntax with at most 8 attributes each, every end tag closing the innermost open element, no block or `<li>` inside an open `<p>`, `<li>` only directly in a list, no `<a>` in an `<a>`, and at most `MAX_HTML_DEPTH` elements deep. Anything else, a comment, another tag or a single stray close, flattens the whole box to one paragraph per line of its text, still inside the byte cap. That text is `stripTagsServer`'s, which drops a `<script>`, `<style>`, `<title>`, `<noscript>` or `<iframe>` with its content (`RAW_TEXT_DROP_TAGS`), so their code never shows as a line. That includes a box the LightEditor itself nested past the cap, say a fully marked list about 30 levels deep: it keeps its text and loses all its formatting. jsdom pays per ancestor for every node it inserts, so 3,000 nested list levels held the export sanitizer for 30 s; and where the parser closes what a body left open, the formatting elements it popped stay on its active list and are rebuilt for every later paragraph, so 64 KiB of those held it for 17 s under the depth cap.

A pasted clipboard record goes through the same `readElementFromFields`, so a forged clipboard is exactly as safe as a hostile peer write.

## An edit reads only the elements it touched

The canvas keeps its scene in React state, and `readVectorChange` (`read-vector.ts`) brings it up to date after each change to the elements. A change to an element's own fields, such as a move or a typed letter, reads that element alone, and every other element keeps its object. The thumbnails and layers that compare objects then skip what the edit didn't touch, so typing on one slide of a long deck draws one tile of the rail again, not all of them.

The whole scene is read again when a change can alter how another element reads: an add or a delete, a new order key, frame, type or binding, and an element that starts or stops being bindable or readable, such as a path that opens. Those are the fields that the reader's repairs look at across the scene, so a new repair that reads another field adds it to `SCENE_FIELDS`. An element read alone keeps the order key, the frame and the bindings the last whole read repaired. A change to a frame or to the deck's settings always reads the whole scene. `read-vector-change.test.ts` holds the two reads equal for a change to every stored field of every kind, and for the changes that reach another element. Accepted: with two elements stored under one id, which no Eigen writer makes, an edit can show in the wrong one's place until the next whole read.

## One writer stores what the reader reads

`write-vector.ts` is the one writer of the stored shape. `writeElementInDoc` lays the kind's defaults under the host's style table, then the caller's fields, and stores them through the `ELEMENT_FIELDS` allow-list (`storedElementFields`). Duplicate and the `elements` clipboard item copy through the same function. `writeFrameInDoc` does the same through `FRAME_FIELDS`. The editor, the deck seeder, the demo seeder and the server's deck writer all write through it, so a page they write cannot drift from one a user drew. `writeElementInDoc` takes an optional id and keeps a seed the caller gives, and a frame carries its own id: the seeders pass fixed ones so two peers converge on one record and a reseed writes the same bytes. Both join a caller's live transaction, so the caller's origin and its one-update guarantee hold. Like the reader it is React-free, so the API runs it.

## A kind is one registry entry

Each kind is one `defineKind` file in `packages/lib/src/vector/kinds/`. Besides defaults, `read`, bounds, hit test and `render`, it gives the outline and the `searchText` that feeds both ⌘F and the server search index. A bindable kind may give its own `anchorPoints`, the points a bound arrow snaps to; without them they are the box's four edge midpoints. `defineKind` derives the kind's stored `fields` from its `defaults`, so a kind names its keys once. It also re-narrows through the kind's own guard in every method, so no caller casts and a mis-dispatch degrades quietly instead of throwing mid-render. Presentation (icon, label, shortcut, edit dialog, panel section) is the matching `ELEMENT_KIND_UI` entry in `packages/ui/src/components/vector/kinds/`. A kind with controls of its own in the properties panel, such as the arrow, the chart or the image, declares a `PanelSection`. A kind edited in a dialog rather than in place, the chart, declares an `EditDialog`, which a double-click opens. The canvas mounts it inside a wrapper that stops pointer, double-click, paste and drag-start events, because React bubbles a portaled dialog's events up the component tree, and the canvas' own handlers would select, marquee, paste or cancel a drag under it.

`kinds/index.ts` derives the rest: `ELEMENT_FIELDS`, the type validator, the toolbar tools, `baseDefaultsFor` (the base paint a new element and its drag preview start from). A host's style table (`VECTOR_STYLE_DEFAULTS`, `SLIDES_STYLE_DEFAULTS`) decides how a new element looks, never which kinds exist. The kinds build on `geometry.ts`, which reads no kind. The code that dispatches through the registry, such as `elementBounds`, `hitTestElement` and the arrow bindings, lives in `binding.ts`. So no kind module reaches the registry, and any vector module can be the first one a process loads. Were a kind to reach the registry, loading that kind first would evaluate the registry while the kind is still in its TDZ and throw a `ReferenceError`. `test/vector/kinds/cycle.test.ts` loads each module first in a process of its own.

**A `case 'rectangle'` in rendering, bounds, hit testing or the panel is a review finding.** `.type` is still read where behavior is truly per kind: the arrow and line family (`isLinearElement`), the rich-text sanitizer, the image's media name.

Adding a kind: add it to `VectorElementType`, write its file, add one line to `ELEMENT_KINDS` and one `ELEMENT_KIND_UI` entry. Both registries are a `Record` over every type, so TypeScript rejects a half-added kind. `ELEMENT_FIELDS` walks `ELEMENT_KINDS`, so the new kind's fields are stored the day it joins. A kind a tool draws also joins `CREATION_ORDER`, the toolbar's order, which the registry test pins against the `creation` capability. The box shapes share one capability table, `BOX_CAPABILITIES`, and one read of their fill and text, `readBoxShape` (`kinds/kind.ts`), so each states only where it differs, such as the ellipse, which has no corners.

The `pie` kind is a sector of the ellipse its box inscribes, like OOXML's `pie`. It stores `startAngle` and `sweepAngle` in degrees, clockwise from 3 o'clock, measured in the box-normalized circle, so a resize scales a slice like any other shape. It stores a sweep, not an end angle, because a 360° slice has no distinct end. Its outline is a polygon and its anchors sit on the slice, so an arrow docks on the slice rather than on its box. No tool draws one: slices arrive from charts and Convert to shapes.

The `chart` kind holds one chart's stored spec, a string per part, each kept as stored, and draws it as the canvas's own shapes plus SVG text, each shape through its own kind ([CHARTS.md](CHARTS.md)). Its fill, stroke and corners paint its chart area as they paint a rectangle, and fields of its own paint its axes, series and labels ([§ A composite element styles its body](#a-composite-element-styles-its-body-with-the-generic-fields)). These fields are the chart's look, which a doc's chart stores under the same names ([CHARTS.md](CHARTS.md#one-look-a-canvas-charts-own-fields-paints-a-chart-in-every-app)). No tool draws one either: Insert → Chart places the sample chart at the viewport center (`CanvasHandle.insertChart`), 640 × 400 on a drawing and 1200 × 675 on a slide.

## Text is one block that the closed shapes share

The `Textual` block (`kinds/textual.ts`) is the twelve stored text fields: `html`, the font family, size, weight, style and decoration, the color, the horizontal and vertical alignment, the letter spacing, the line height and the `padding`. The rectangle, the ellipse, the diamond, the pie and a closed path compose it, so the editor, the renderer, search and the panel work on any of them with one implementation. A text box is a rectangle too ([§ A text box is a rectangle that fits its text](#a-text-box-is-a-rectangle-that-fits-its-text)). A shape's text starts in its middle, 10 px in from its edge (`DEFAULT_SHAPE_TEXT_PROPS`), and a text box's at the top left with no inset (`DEFAULT_TEXT_BOX_PROPS`).

The reader fills every missing or corrupt text field from the kind's defaults, so a shape stored before shapes held text reads with empty `html` and draws the bytes it drew before. Its font is the reader's default too, Excalifont at 20 px, not the deck's. In Slides, typing into such a shape starts in that font, and the user changes it in the panel. A drawing's defaults are the same, so Vector shows no difference. `textRender` returns the shape's svg alone while its html holds no text (`hasText`), such as an emptied list, and the text over it once it does.

`textual.ts` must not reach the kind registry. The chart's shape builders call `textualDefaults`, so a registry import in it would close the cycle charts → `textual.ts` → registry → chart kind → charts.

## A text box is a rectangle that fits its text

A text box is a rectangle with `autoFit` set, as in PowerPoint, where a text box is a rect whose body grows the shape (`a:spAutoFit`). The flag is the one difference, and every place that treats a text box apart asks `isTextBox`. A text box grows to fit its text: `useTextBoxAutoFit` (`packages/ui/src/components/vector/text-fit.ts`) writes the measured height. A plain rectangle, like every other shape, keeps its size and lets text that does not fit spill out of it, as PowerPoint does, so a shape never changes under the user's hand. The text area is the box minus `padding` and minus the border, for both.

The flag also decides the rest. A text box's `render` always emits its HTML body, even empty, because the fit measures it, and no backdrop while it has neither fill nor border. An arrow aims at a text box along its center lines, and at a plain rectangle along its corner diagonals, as in Excalidraw. A new text box paints no border and starts its text at the top left, flush with its edge (`textBoxOverrides`, which `textBoxDefaults` spreads over a new rectangle's defaults). A new image paints no border either, through its kind's `baseDefaults`; a text box is no kind of its own, so it overrides the rectangle's defaults instead. An empty one is deleted when its editor closes ([§ Rich text is edited inside its own layer](#rich-text-is-edited-inside-its-own-layer)). The panel, a comment and the Text tool call it Text (`TEXT_BOX_LABEL`). A copied text box writes a text item and `text/plain`, and a copy of text boxes alone writes no SVG, so it pastes as styled text in another app. Text pasted from elsewhere becomes a text box as wide as its text, measured in the weight and letter spacing the item carries, and measured again once the slices of its text load ([§ The label cuts a hole in the shaft](#the-label-cuts-a-hole-in-the-shaft)). The width rounds up to whole px, because the browser rounds the text's width up and the box's down, and a box a hair narrower than its text wraps the last word. A typography field the item doesn't name, such as its color, is left to the host's table.

The Text tool is a tool like Select and Eraser, not a kind: its entry sits in `VECTOR_TOOLS`. A click places a `NEW_TEXT_BOX_SIZE` box and opens its editor, and a drag previews a dashed outline, since an empty text box paints nothing. A double-click on empty canvas places one too (`openTextAtClient`).

The reader drops an element whose type no kind has.

A drawing's PDF, preview and SVG download are sized from the element boxes (`sceneBounds`), so text that spills past the outermost element of the drawing is cut off there. Accepted: it is rare, and making the shape bigger fixes it. Reopen if users report cut text.

## An open path keeps its text but reads as empty

`capabilitiesOf` gives an open path no `text`, so it has no panel rows and no editor. Its stored text fields stay in the map, but the path kind's `read` returns `html` as `''` while `closed` is false. Render, search, export and measuring then need no open-path check, and closing the path shows the text again.

## A path is stored in its unit box

The `path` kind is a free contour of lines and Bézier curves, what a pptx `custGeom` draws. `path` holds absolute `M`, `L`, `C`, `Q` and `Z` commands in the unit box, numbers from 0 to 1 across the element's width and height. A resize writes only `width` and `height`: a line or a freehand stroke stores scene units and rewrites every point on every resize, which drifts and can't stretch one axis cleanly. `scaledPathCommands` (`outline.ts`) is the one mapping to the local frame at the box size, rounded as it is drawn: render writes it out as the SVG `d` (`scaleNormalizedPath`), and the hit test, the outline, the bounds and the anchors read the same list, so none of them can disagree with what is drawn. `closed` says whether it fills. An open path only strokes, so it offers no fill, no None stroke and no binding (`capabilitiesOf`).

The reader's `parseNormalizedPath` (`kinds/read-fields.ts`) accepts absolute `M`, `L`, `C`, `Q` and `Z` in SVG number syntax, separated by ASCII space, tab, CR, LF or comma, or by nothing where SVG allows it (`M0,0L1 0C.5.5 1 1 1 1`). It stores one canonical string: numbers rounded to 4 decimals and clamped to [-2, 3], so control points may overshoot the box but a 1e15 never reaches roughjs or a viewBox. Anything else drops the element: another command (`H`, `V`, `S`, `T`, `A`), a relative one, a wrong count of numbers, a number that is not finite, a subpath that doesn't start with `M`, any other character (an NBSP or U+2028 among them, so a valid path is ASCII and its length is its bytes), more than `MAX_PATH_COMMANDS` commands, or more than `MAX_PATH_BYTES` before or after canonicalizing. The cap holds after canonicalizing too, because a stored path must read back. `closed` reads false for a path without a `Z`.

The canvas fills a path nonzero, the SVG default that browsers and WeasyPrint draw, and roughjs hatches it even-odd. The two rules agree on a hole only when the hole is wound opposite to the ring around it, so a hole is drawn oppositely wound, and an importer must orient its subpaths that way: two rings wound the same way fill solid but hatch with a hole. The pptx importer winds each subpath by how deep it nests among the others ([EXPORT.md](EXPORT.md#a-shape-no-kind-draws-is-a-path-from-its-drawingml-geometry)). The hit test uses nonzero, as the fill does.

A closed path is hit inside whatever its fill, as a rectangle, ellipse or pie is; an open path is hit on its stroke only. Hit test, outline, bounds and anchors sample each curve into chords within a fixed tolerance, with a cap on chords per curve so a path stretched to the coordinate cap stays cheap. The samples are cached per element object, because hover hit-tests every element and docking outlines every candidate on each pointer move; an edit makes a new object, so the cache never goes stale. The bounds are the samples rotated as drawn plus half the stroke, because a control point may pull a curve past the box: the export viewBox, the marquee and the selection ring read them, and the hit test rejects a probe outside them first. The snap and dock anchors are the points of the outer contour nearest the box's side midpoints, so the dots sit on the drawn edge.

The outline is the outer contour, the subpath with the largest area, with every edge moved out by the binding gap and an arc round each corner, so an arrow docks the gap off the drawn edge, never in a hole and never far out past a sharp tip, where a miter would put it. In a slot or notch narrower than twice the gap the two moved walls cross, so the grown outline self-intersects and parts of the slot and its mouth fall outside it: an arrow aimed into the slot can dock in it, nearer the walls than the gap. There is no cheap exact fix, since a true offset needs a polygon union of the moved edges. No tool draws a path.

## A crop says which part of a picture its box shows

A picture's box is its frame: position, size, border, corners, snapping and arrows follow it, cropped or not. `crop` says which part of the source fills that box, in the picture's own unflipped space, and a negative side is empty space past that edge. It is Office's own form, so a PowerPoint crop comes in and goes out unchanged, and drawing it needs no source size: `cropPlacement` gives the whole picture's box as shares of the frame. Every surface keeps one order: place the whole picture, clip it to the frame, mirror it about the frame's middle for `flipH` and `flipV`, then turn. The border is drawn after the mirror, so a sketched border keeps its strokes.

A crop already says what fills the box, so while there is one `objectFit` is not read. The two never both apply: whatever writes a crop writes `objectFit: 'fill'` with it, and picking a fit in the panel writes an empty `crop` with it. The Fit row shows Cropped meanwhile, which is a state and no fit a user can pick.

A flip mirrors what the user sees, and the turn is drawn after the mirror, so `flipImage` (`image-flip.ts`) toggles the flag and also negates the angle: a picture turned 30° flips to 330°. The flag alone would mirror along the picture's own tilted axis. After a turn the flags say little about what is on screen, so Flip is two plain buttons, never a pressed state, and several pictures flip each in its own box.

Reset image takes the crop off and keeps the width, the middle, the flips and the turn. The height then has to come from the source's own ratio, which no document stores, so the browser reads it from the picture (`useImageSizes`). Reset is disabled until every cropped picture in the selection has a size, so it never resets half of them, and stays so for a file that is gone. The menu and the panel share one set of actions, `useImageActions`, and show them only when the whole selection is pictures.

`parseCrop` takes only the text `serializeCrop` writes, so any other spelling, a crop that leaves nothing and one past the bounds read as no crop. A crop hides and never deletes: the source file stays whole, and anyone who can open the document, a visitor on a public link too, can fetch it.

## Capabilities are asked of the element

`capabilitiesOf(el)` answers what an element supports: fill, hatch, dash, corners, bindable, text, how it is created. The panel, the tools and the binding code gate on it, never on a type list. It takes the element, not the kind, because some answers depend on geometry: an open line or freehand stroke has nothing to fill until its path closes.

`isTextual(el)` is the `text` capability as a type guard, for the element kinds that hold a `Textual` block. An open path is not one.

`paintsNothing(el)` is the kind's answer to "is this invisible": an empty text box or shape with no fill and no border, an image with no picture. The editor rings those with a dashed outline in its chrome layer while editing, so they stay findable. Thumbnails, present mode and exports show the page as it is.

## A composite element styles its body with the generic fields

A composite element is one element drawn as many colored parts, such as a chart, and a clip-art as [PROPOSAL_CLIPART.md](proposals/PROPOSAL_CLIPART.md) plans it. Its generic fields style its own body and mean what they mean on a rectangle: `fill` with its hatch, the stroke fields, `corners`. A chart's body is its chart area, so Fill is its background and Stroke its border. A part that is not the body gets a field with its own name, such as a chart's `axisColor` or `seriesFillStyle`, and rows of its own in the kind's panel section. The sketch (`roughness`, `seed`) is the one generic setting that reaches every part. So a row means one thing on every element, and a mixed selection of shapes and charts styles each body alike. An element with no body, such as a clip-art, which has no frame, takes its parts as its body: Fill style, Stroke and Sketch reach every part, and each part keeps its own color. The chart's fields: [CHARTS.md](CHARTS.md#one-look-a-canvas-charts-own-fields-paints-a-chart-in-every-app).

## One layer per element, on the canvas and on the server

`layerContent` and `placeLayer` (`scene-layers.ts`) are the one answer to what an element draws and where it goes: the kind's `render` output, a box and an opacity. `layerInnerHtml` turns that into the markup that both the live canvas and the server compositor mount ([EXPORT.md](EXPORT.md#canvas-pages-are-the-boxes-the-live-canvas-draws)), so the two cannot drift. `sceneToSvg` is the standalone SVG for the clipboard and a downloaded image, and is DOM-free. The clipboard keeps an element's rich text in a `<foreignObject>`, which a browser draws; a download hands it each box as SVG text the browser measured, which any SVG reader draws ([EXPORT.md](EXPORT.md#a-drawing-downloads-its-own-svg-and-prints-as-layers)).

The live layer is positioned with `transform: translate() rotate()`, never `left`/`top`, because the browser snaps a box origin to whole pixels but not a transform. `ElementLayer`'s memo compares the scalar fields, so a pan reruns nothing. A kind draws in its local frame, so its body (`layerContent`) never reads `x`, `y`, `angle` or `opacity`: the layer keeps the body across a change to those alone and moves only the box (`placeLayer`), so a drag never reruns rough path generation or a chart's layout. An elbow arrow also depends on its two bound shapes, so the memo compares those two rather than routing, which costs 50x more. A derived elbow route is local to the arrow's origin, so that body redraws when the arrow itself moves.

Rich text carries the class `eigen-canvas-text` everywhere, backed by `packages/ui/src/styles/canvas-text.css`, because list markers and link underlines are out of reach of an inline style. The app imports it and the export document embeds it. It also gives an empty `<p></p>` one line (`min-height: 1lh`, which WeasyPrint reads too): the stored html of a blank line carries no `<br>`, so outside the editor, whose `<p>` ProseMirror fills with a trailing `<br>`, the line would collapse. `html` arrives verbatim from any peer or a forged paste, so `ElementLayer` and the paste path both run `sanitizeToLightEditorHtml`.

Gradients carry nine stops sampled in OKLab (`packages/lib/src/background/gradient.ts`), because browsers and WeasyPrint blend two stops in sRGB, through a muddy gray.

A kind names its own defs (a gradient, a hatch's or a rounded image's clip, an arrow label's mask) after its element's id, and a `url(#…)` lands on the page's first def of that id. The Slides rail and present mode draw the canvas's elements again on the same page, from the stored fields, while the canvas draws a drag's preview, so `FrameView` passes `ElementLayer` an `idScope` from `useId` that `layerContent` prefixes those ids with. Without it a shape resized on the canvas would clip its hatch to the rail's old outline.

## A binding is stored on the arrow only

An arrow is the one kind that depends on other elements. Its math lives in `packages/lib/src/vector/` (`binding.ts`, `outline.ts`, `elbow-route.ts`, `elbow-pins.ts`), its handles in `packages/ui/src/components/vector/tools/`.

An arrow end binds by storing the target's id and a `fixedPoint`, the anchor as a proportion of the target's width and height. The end follows a move, resize or rotate of the target by construction. Which kinds an arrow may bind to is the `bindable` capability: the three closed shapes (a text box among them), the pie, a closed path, the chart and images.

There is no stored reverse index. `arrowsBoundTo` derives "which arrows dock on this shape" in memory, so there is no second write to keep consistent. A binding to a missing or unbindable shape is dropped on read and never written ([§ The reader is the trust boundary](#the-reader-is-the-trust-boundary)).

After any element patch, `useCanvasDoc` runs `followBindings` for the affected arrows and writes the new geometry inside the same transaction. So a nudge, an align or a paste-move re-glues for free, in one undo step and one broadcast. A shape and its arrow moved together return null and write nothing. This runs on every gesture, so it materializes only the arrows and the shapes they dock on, never the whole scene.

An arrow dragged alone detaches once it moves 10 screen px (`ARROW_UNBIND_SCREEN`). Dragged with its shape, it stays bound.

## An arrow docks on the outline the user sees

`outline.ts` is the one definition of a shape's edge. The renderer draws it and the docking math intersects it, so a bound arrow meets a rounded rectangle exactly on the drawn curve. A rounded shape is a core polygon grown by a disc of the corner radius; docking grows the disc by the binding gap. Rectangles and diamonds share the routine and differ only in the core.

`corners` sets the radius. `round` is the largest radius that keeps the silhouette: a pill for a rectangle, the inscribed circle for a diamond. `straight` is radius 0 and takes the sharp offset path instead of the round model, which would round its corners slightly. That jump between the two is deliberate.

## Both ends aim through each other's anchor

A bound end docks along the segment from its adjacent vertex, as in Excalidraw. On a two-point arrow that vertex is the other end, which may be moving in the same pass. So when both ends are bound, each aims through the other's anchor, the one point of it that holds still. Moving one shape re-docks both ends onto the line between the anchors in one pass.

When the two docks come within 10 units, both ends sit on their anchors instead of drawing a backwards arrow. The guard measures to the other end's dock, not its anchor, because the anchors stay far apart while the docks cross when shapes touch.

A docked end is rounded to stored precision before the box is derived, so a settled arrow re-solves to itself bit for bit and `followBindings` writes nothing. A curved arrow docks where its drawn curve crosses the outline, not its chord. `geometry.test.ts` pins that curve to roughjs's control points. An elbow end resolves from its `fixedPoint` alone, so it never switches sides when the other end moves.

## An elbow route is derived until a segment is pinned

The panel's arrow type (sharp, curved, elbow) is derived from two stored fields, `roundness` and `elbow`, by `arrowShapeOf`, so the two cannot drift.

An unpinned elbow arrow stores the flag, its two endpoints and the bindings. The router derives the orthogonal route on every read, with A* around the bound shapes, as a port of Excalidraw. It avoids only the arrow's own two bound shapes, never another shape in its way. It falls back to a plain L and never throws, so an arrow always draws. `arrowRoute` is the one gate every path reads (canvas, hit test, bounds, label, export), so none can quietly draw an elbow arrow straight. The route lives in the unrotated frame, so an elbow arrow's angle is always 0.

Dragging a segment pins it (`fixedSegments`, `elbow-pins.ts`). From then on the stored `points` are the route and the router never runs on that arrow again. Dragging an end segment inserts an L-jog so the pinned segment turns interior while the endpoint stays put. `startIsSpecial`/`endIsSpecial` mark such jogs so the next move removes them and corners never pile up.

## Lines trade the transform box for point handles

A selected line or arrow shows a dot per vertex and a translucent dot between each pair (`tools/point-handles.tsx`). Dragging a middle dot inserts a vertex, and the insert and the drag are one sealed write. A two-point line shows only these dots, no transform box. An elbow arrow keeps only its two endpoint dots, with no middle dots, and adds segment-pin dots (`tools/elbow-pin-handles.tsx`), because its bends are not the user's vertices until pinned.

## The label cuts a hole in the shaft

An arrow label is plain text whose `labelWidth` is stored, because the server's PDF and pptx can't measure text. Its height follows from the line count. The drawing client keeps the width true, as the text fit keeps a text box's height true. `useArrowLabelFit` (`text-fit.ts`) measures a label whenever its text or font changes, whoever changed it: the label editor's commit, the panel's Font and Size rows, ⌘Z and ⌘⇧Z, a peer, a paste or the drawing opening, which measures them all. It keeps each label as it last measured it, so a change measures only the labels it changed, and it writes the widths of one run in one transaction, because each write is a broadcast of its own. The commit and the rows write the text or the font alone, as the user's undo step, and the width follows untracked. It has to: Yjs's UndoManager does not bring back a key that a later untracked write overwrote, so a width that was part of the step and was then measured again would stay at the new text's width when ⌘Z took the text back. The fit writes only on a canvas that may edit, and only a width half a px or more off the stored one. A change to the width alone measures nothing, so two clients that measure a hair apart never answer each other's writes. It reads the stored scene, all of it in frame mode too, so a label on another slide stays true, and an open label editor, whose layer draws the arrow without its label, is never measured as empty.

A canvas measures a character in the fallback until the `unicode-range` slice that draws it has loaded, and `document.fonts.load` and `check` called with the font alone test a space. So `loadVectorFont` and `isVectorFontLoaded` (`text-measure.ts`) take the text they will measure. The label fit waits for those slices before it measures. A slice that fails to load, on a client that is offline or blocks the font, leaves the text in the fallback, and the fit then writes nothing: that width would be wrong for every other client, and they measure nothing on a change to the width alone, so they would never set it right. Only a new label, whose stored width is 0, takes the fallback's width, which beats none. The label editor loads the slices of its text as the user types, so the wait is rare. The labels of one run that wait write together once their loads settle. Between a change and its measure the label keeps its old width, and a new label has none, so until it is measured it has no mask and no hit area of its own. That is acceptable: the measure follows at once, or once the font loads, a width that stays off, such as after a failed load, is measured again the next time a client that may edit opens the drawing, and ⌘Z still restores the right text, since the width was never part of the step. A text box that ⌘V pastes stores the fallback's measure, because a paste must be taken or passed on at once, and `commitPaste` measures it again once its slices load. That write is untracked too, and here undo needs nothing more: ⌘Z removes the whole box. It also sets the height the text needs, with its inset and border, because the fit only grows, and a fallback face that wrapped the text grew the box. It writes nothing when the new size equals the stored one. It also writes nothing when the box's html, its font fields or its width changed since the paste, because that newer edit or resize owns the size. A change of the height alone, such as the fit's, does not stop it. The label sits at the polyline's middle, and the shaft is masked under it so nothing shows through the text. It is a `<mask>`, not an even-odd clip, because WeasyPrint ignores `clip-rule` ([EXPORT.md](EXPORT.md#weasyprint-dictates-how-a-layer-references-its-paint)).

## The live viewport is a ref

A pan or zoom writes `viewportRef` and one animation frame sets the transform of three nodes: the scene layer, the overlay group and the screen-space chrome. A gesture costs no React render, where a render per pointer event costs about 150 ms of JS. React state holds the last committed viewport, published once input stops, and layout reads that. The chrome is laid out at that viewport, and mid-gesture `chromeTransform` moves and scales the whole chrome layer to the live one.

The scene layer gets no `will-change: transform`, not even while a pan runs. It promises to move one cached bitmap instead of painting the scene again, but with it Chrome sorts every element into layers again on each frame. Measured on a pan with the hint and without: 2,000 elements took 121 ms a frame and 17 ms, and 500 elements on a machine four times slower 49 ms and 17 ms. Firefox drew both sizes as fast either way.

Anything that must be exact mid-gesture reads the ref: scene conversion, hit-test thresholds, the drawing tools' screen-px radii. React's `zoom` lags behind a gesture, so only chrome layout may use it.

The scroll is stored in scene units, Excalidraw's convention: a scene point sits at `(scene + scroll) × zoom` px in the container, and the scene layer, the overlay group and the chrome share that origin. While a drag runs (`frozenRef`) the wheel and a pan start wait, because the drag captured its scene scale and its rotate pivot at pointerdown and a pan or zoom under it would make both wrong; a pinch is the gesture itself, so it still zooms.

## Frame mode always shows the whole page

Frame mode fits the page on open, on every resize, on every frame switch and on every change of the page's size (`fitFrameViewport` in `packages/lib/src/vector/viewport.ts`). The zoom is the fit's, never the user's: `settle` (`packages/ui/src/components/vector/hooks/use-viewport.ts`), which every gesture write passes through, restores it, so wheel zoom and pinch do nothing and a pan settles back.

The page card's border is drawn in the screen-space chrome at 1 px. A border inside the scaled scene layer fails, because the browser floors `border-width` to whole px: at a 0.57 fit it becomes a blurry, drifting hairline.

`.eigen-paper` (`packages/ui/src/styles/globals.css`) pins the light palette on a surface that shows user content, and `paper.tsx` decides which surface gets it. The infinite canvas is all paper; in frame mode only the card is, and the surround follows the theme. Both chrome layers carry the pin too, so a resize grip is not dark gray on a white slide.

The canvas and the page use `overflow-clip`, not `overflow-hidden`. A hidden box scrolls to reveal a focused caret, which would slide the page away from its chrome during text editing.

## Frame mode scopes the canvas, except comments and search

In frame mode, rendering, hit testing, marquee, snap, select-all and the keyboard read only the active frame's elements. Comments and ⌘F read the whole scene, because both must reach an element on another slide. Every insert goes through the canvas' `addElement` wrappers, which stamp the active `frameId` last, so a paste lands in the frame it is pasted into. Frame ops (`hooks/frame-writes.ts`) share the undo scope with elements, so undoing a frame delete restores its elements in the same step. `nearestFrameId` lands a host on a neighbor when its frame vanishes under an undo or a peer's delete.

## One discrete op is one undo step

`Y.UndoManager` merges everything within 500 ms. So every discrete op (delete, duplicate, z-order, a panel row, a frame op) runs through `sealed()` (`packages/ui/src/components/properties-panel/property-gesture.ts`), which stops capturing on both sides. A gesture that writes as it goes (the opacity slider, a typed number, a run of arrow-key nudges) takes `holdCapture()` instead. It holds the window open until the gesture ends, and `sealed` stands down inside it. The panel publishes the hold on `PropertyGestureContext`, so every number input is one step without threading it.

Fixups that must never be undone write under a non-null origin, which the UndoManager does not track: the image's pending-to-real media name swap, the sweep of abandoned upload placeholders, a text box re-fit caused by someone else, an arrow label's measured width, the second measure of a pasted text box, the deck's seed. They still sync to peers. The comments map is outside the undo scope, so ⌘Z never undoes a card's delete. It is not one of the declared `yjsRoots` either, so a version restore from before a card's delete brings back the element's `commentCardIds`, and the card, which the delete marked but kept, shows again ([COMMENTS.md](COMMENTS.md#a-delete-strips-the-anchor-and-keeps-the-card)). The canvas draws no mark for an id whose card is gone.

## Rich text is edited inside its own layer

Double-click, or Enter on the one selected element, opens the text of any element with the `text` capability in the editor, inside the element's own layer, over its painted fill and border (`RichTextInPlaceEditor`, `kinds/rich-text.tsx`, mounted by `canvas-editor.tsx`). The editor is not a per-kind field of `ELEMENT_KIND_UI`: a shape and a text box share it. Each change writes `html` straight through, unsealed, so the session is one undo step and peers see it live. On exit an empty text box that paints nothing is deleted, sealed first. An empty shape stays, painted or not. `closeRichText` asks `isTextBox` for that, or a shape drawn and left empty would vanish. Otherwise the delete would merge into the last keystroke, and whether it is its own step would depend on how fast the user clicked away.

Enter does what a double-click on the element does, so it also opens an arrow's label and a chart's data dialog. `useCanvasKeyboard` acts, and takes the key, only for a sole selection and only when focus is on the canvas or the page, so a focused button or rail thumbnail keeps its own Enter.

During a text session the canvas keymap is disabled, because `ignoreInputs` does not cover ProseMirror. It is off while the focus sits in the comments column too, which has no focus trap, so Delete there or ⌘Z in a reply box leaves the canvas alone. The viewport freezes so the editor stays on its element.

Outside a text editor the canvas cancels every `dragstart`. With text selected over the scene, Safari drags that selection from a press anywhere on the canvas, and Chrome from selectable text; the page then gets no pointerup, so the shape never moves and the text shows as a ghost image.

A text box's height only grows (`textBoxFitHeight`): the stored height is the user's minimum, and the room below the text is what vertical alignment uses. The layer measures its own text, so every change re-fits in one place. A font slice that loads late re-wraps the text without a change to the element, so the fit also watches the text's blocks: the body itself is pinned to the box, and its size never changes on a reflow. Every client measures the same box and only a shortfall of 1 px or more is written, so concurrent writers converge instead of echoing. The typing user's fit is tracked, so ⌘Z takes back the text and the growth together.

## Escape is layered per host, on purpose

On the canvas Escape goes to the innermost active mode: rich-text editing, then a mid-gesture cancel, then deselect, then the select tool. The text editor stops propagation. `ObjectTransform` claims a resize in the capture phase. The canvas' bubble-phase listener handles the rest, and calls `preventDefault` on an Escape it used, so the comments column beside it, which hears Escape last, closes only on one with nothing left to cancel. Slides adds present mode as the outer layer. Don't extract a shared Escape router: the per-host phase ordering is what makes the innermost mode win.

## Touch policy lives beside the canvas

`tools/touch-gestures.ts` holds the policy, ported from Excalidraw.

- The first pen contact latches pen mode, after which a finger can only select or edit text, so a resting palm can't draw.
- A second finger aborts the first one's gesture, then pans and pinches. A stroke under 10 points is a palm spike and is discarded.
- Phones get a view-only canvas (`canEdit = canWrite && !isMobile`), where one finger pans. Comments and the file menu keep the real `canWrite`.

## Objects share one transform and snap

`ObjectTransform` (`packages/ui/src/components/transform/`) is the resize and rotate chrome for the canvas, docs figures and sheets images. Its `snapBox` applies on resize only. `snap.ts` takes its threshold in the box's units, so a zoomable host passes `SNAP_SCREEN_THRESHOLD / zoom` to keep the radius constant on screen. A rotated box's axis-aligned edges don't match what the user sees, so it snaps by center only. The aspect lock (`useAspectLock`) starts on for images and remembers a toggle per element while the editor is mounted. A host that keeps its preview in state clears it in `onGestureEnd`, which fires once per gesture however it ends. `onCommit` alone misses an Escape, a press that never moved and an unmount mid-drag, and the preview would stick.

The z-order writes come from `zOrderKeys` (`packages/lib/src/vector/fractional-index.ts`), which Sheets shares. It orders by index, then id, and repairs tied or malformed keys before it moves anything, writing the repairs too: concurrent inserts can tie, and no key exists between two equal bounds. A key longer than 128 characters counts as malformed (`isValidFractionalIndex`): making the next key walks the last one character by character, so a peer's key of 40,000 would overflow the stack of every later insert, and no writer comes near the bound, which leaves room for some 500 inserts into one gap. It then places the block after its anchor through `keysAfter`, the rule a slide's placement shares: keys after an anchor go below the next greater key, so after a tie they go above all of it and never ask for a key between equal bounds. Vector's move, `reorderElementsInDoc` (`element-writes.ts`), hands it the stored keys, not the scene's: the read heals a tie in memory only, so a move computed from the healed keys would leave the tie stored, and the next read would heal it around the moved element and undo the move. The right-click menu is `ObjectContextMenu` (`packages/ui/src/components/context-menu/`), so every host's rows read alike. It draws its rows through `MenuSections` ([LAYOUT.md § Menus draw their rows in one order](LAYOUT.md#menus-draw-their-rows-in-one-order)) and its clipboard and duplicate rows are optional. A right-click on empty canvas opens the canvas' own menu with Paste, and a deck adds its slide rows below it. The menu acts on the selection, and a viewer's, who selects nothing, on the element right-clicked. Its output group offers Download original image for the image right-clicked and Download image for the rest, except a single image, which has only its original ([EXPORT.md](EXPORT.md#a-drawing-downloads-its-own-svg-and-prints-as-layers)).

Every panel row is a `PropertyRow` over the shared controls in `packages/ui/src/components/properties-panel/`, never a bespoke control. Its label is also the name a screen reader hears for the field in it, which the field reads with `usePropertyRowName`; pass the full name as `aria-label` where the label is short (W) or another row repeats it. A checkbox is a `PropertyCheckbox` instead, its label beside the box across the row, because a box's label says what it turns on and outruns the label column. With nothing selected a host may add its own rows (`emptySection`), because only it knows those words.

## What we could add next

- A bundled clipart library as a `clipart` kind that unpacks into shapes, with a gallery of single-outline shapes placed as paths ([CANVAS-TODO.md § Features](CANVAS-TODO.md#features)).
- Text with its own size, color and font per run and per paragraph, as PowerPoint has ([CANVAS-TODO.md](CANVAS-TODO.md#features)).
- Frames on Vector's infinite canvas, so a drawing can lay out boards and be presented ([CANVAS-TODO.md](CANVAS-TODO.md#features)).
- Resizing a selection of several elements at once ([CANVAS-TODO.md](CANVAS-TODO.md#features)).

## See also

- [SLIDES.md](SLIDES.md): the deck shell
- [CLIPBOARD.md](CLIPBOARD.md): the elements item, paste placement, the SVG flavor
- [COMMENTS.md](COMMENTS.md) and [IN_DOCUMENT_SEARCH.md](IN_DOCUMENT_SEARCH.md): comments and ⌘F on a canvas
- [EXPORT.md](EXPORT.md) and [PREVIEWS.md](PREVIEWS.md): the server compositor, and how it draws the same arrow
- [COLLAB.md](COLLAB.md): `useCollabDoc` and the loading gate
- [MOBILE.md](MOBILE.md#a-phone-views-canvas-documents-never-edits-them): the view-only canvas on phones
