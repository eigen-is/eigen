# Sheet Rendering Architecture

> **TLDR:** The sheet grid is one HTML5 canvas under a stack of React DOM overlays. The canvas paints cells, gridlines, borders, the cell glyphs and the header labels, and redraws at most once per animation frame. Everything a user clicks or types into (the headers, the selection, the cell editor, images, cards) is React DOM over the canvas, in pane regions that scroll and clip in step with it. The browser does the scrolling natively, and the workbook surface stays light in dark mode. What the grid's data means, and why its glyphs behave as they do, is in [SHEETS.md](../../docs/SHEETS.md).

These are the rendering notes of `packages/sheet`, Eigen's fork of fortune-sheet. Read them before you change how cells paint, where an overlay lines up with the canvas, or how the grid scrolls. The sections start with the component tree and the technology each layer uses, then walk the layers from the canvas up, and end with scrolling, the z-index stack and the patterns that keep a redraw cheap.

The fork's class and id prefix is `sheet-`. One engine-private class keeps a bare name, `header-arrow` (`ColumnHeader`), and so do the engine's bare ids: `link-type` and `link-sheet` (beside `link-text` and `link-address`, which the shared link fields set), `search-function`, `function-category`, and the screen-reader nodes `sr-selection`, `sr-sheetFocus`, `shortcut-list`, `shortcuts-heading`. So grepping `sheet-` does not list the whole DOM contract. `sheet-copy-action-table` is a different kind of exception: a clipboard wire format rather than a style hook, and it lives in one constant (`COPY_ACTION_TABLE_MARKER`).

## Component Tree

```
<Workbook>                                      Workbook/index.tsx
  <WorkbookContext.Provider>
    <ModalProvider>                              context/modal.tsx
      <WorkbookMenuBar>                         MenuBar/index.tsx          (React + shadcn)
      <FxEditor>                                FxEditor/index.tsx         (React + ContentEditable)
      <Sheet>                                   Sheet/index.tsx
        <canvas>                                                           (HTML5 Canvas: cells, grid, borders)
        <SheetOverlay>                          SheetOverlay/index.tsx     (React DOM overlays: regions, sizes, freeze)
          <ColumnHeader>                        SheetOverlay/ColumnHeader.tsx
          <RowHeader>                           SheetOverlay/RowHeader.tsx
          <CellArea>                            SheetOverlay/cell-area.tsx (the scroll container)
            <FocusRegion>                       SheetOverlay/focus-region.tsx (the focus cell's pane, under the tints)
              <DropdownList>                    DataValidation/DropdownList.tsx
            <OverlayRegion> per pane            SheetOverlay/OverlayRegion.tsx
              <OverlayVisuals>                  SheetOverlay/OverlayVisuals.tsx (selection boxes, handles, range highlights)
              <SearchMatches>                   SheetOverlay/SearchMatches.tsx
              <FloatingObjects>                 FloatingObjects/index.tsx  (main pane only)
            <FocusRegion>                       SheetOverlay/focus-region.tsx
              <InputBox>                        SheetOverlay/InputBox.tsx  (ContentEditable over canvas)
            <FocusRegion popup>                 SheetOverlay/focus-region.tsx (unclipped)
              <ValidationHintCard>              DataValidation/HintCard.tsx
            <LinkCardRegion>                    SheetOverlay/link-card-region.tsx (the link card's pane)
            <DragLines>                         SheetOverlay/drag-lines.tsx (resize and freeze lines)
            cell right-click menu anchor        ContextMenu/useSheetContextMenu.tsx (shared ContextMenuAnchor; column/row anchors live in the headers)
          <SelectionAnnouncer>                  SheetOverlay/selection-announcer.tsx (the screen reader's focus text)
      <SheetTab>                                SheetTab/index.tsx         (React)
        <SheetItem> per sheet                   SheetTab/SheetItem.tsx     (shadcn ContextMenu + DropdownMenu)
        <SelectionStats>                        SheetTab/selection-stats.tsx (the selection's sum and count)
      <ComputingChip>                           Workbook/computing-chip.tsx
      <FilterMenu>                              ContextMenu/FilterMenu.tsx
    <HostReports>                               Workbook/host-reports.tsx  (renders nothing; reports to the host's hooks)
```

## Rendering Technologies

### Canvas (cell content)

**Files**: `Sheet/index.tsx`, `state/canvas.ts`

The grid itself (cells, text, gridlines, borders, fill colors) is drawn on an HTML5 Canvas 2D context, because a scrollbar drag or a jump would replace thousands of DOM cells in one frame, which drops frames and shows blank strips. The DOM would also draw a different sheet: CSS has no dash-dot borders, and the browser would break lines its own way, while row heights come from our own text layout (`getCellTextInfo`). What the DOM would give, such as cells a screen reader can read, is cheaper to add beside the canvas, as a hidden `role="grid"` copy of the visible cells, than by a second renderer.

- `Sheet/index.tsx` creates a `<canvas>` element sized to the container. It subscribes to the Session outside React: a version that changed a cell or a field the whole picture hangs on (`WHOLE_KEYS`), or a scroll, asks for a redraw through `requestAnimationFrame`, so several changes in one frame paint once and a selection paints nothing; a hover paints only over a filter button, whose wash is canvas paint ([SHEETS.md § A part of the grid renders only for the fields it shows](../../docs/SHEETS.md#a-part-of-the-grid-renders-only-for-the-fields-it-shows)).
- `state/canvas.ts` holds the `Canvas` facade class (`drawMain()`, `drawRowHeader()`, `drawColumnHeader()`, `drawFreezeLine()`). Per-cell painting lives in `state/render/`: `fillCells` (`fills.ts`) paints every background first, then `renderCells` (`phases.ts`) draws the text and marks of each cell (`cellRender` in `cells.ts`), row by row, and last each merge whole, its own fill first.
- Gridlines sit on each track's last pixel: a row or column is its stored size, gridline included (`edges` in `state/view.ts`). Each cell adds its lines to one path per pass (`gridLines` on `RenderPass`), which `drawMain` strokes once in the `--sheet-grid-line` color before the borders. One stroke per line made thousands of strokes per draw, and the color is translucent, so a corner stroked twice showed as a darker dot.
- Cell text is `ctx.fillText()` with font metrics from `getMeasureText()`, which keeps every measured text until a font slice loads or it holds 20,000 of them, and leaves the canvas state as it was. `drawCellText` clips a text to its cell only when its ink comes within a pixel of the cell's edge, or when it is wrapped, rich, stacked, turned, underlined or struck through, whose ink the layout doesn't work out: a clip per cell took about 1 ms of a dense sheet's 4 ms draw.
- Text that overflows into empty neighbours paints once, over its whole span, when the span's last visible cell renders (`cellOverflowRender`); `computeCellOverflowMap` finds the spans for the visible rows on every draw ([SHEETS.md § Text spills into empty neighbours](../../docs/SHEETS.md#text-spills-into-empty-neighbours)).
- Cell backgrounds are `ctx.fillRect()` over the pane, which `drawMain` has painted white, so a cell with no fill is not filled again: one rectangle for each span of cells that share a look, then one for each run of cells in a row that a conditional format gives one color. No fill comes after a cell's text or marks but a merge's, so what is painted for a cell must stay inside it: no neighbor's fill cuts it off.
- Borders use `ctx.setLineDash()` over the 13 border styles of `BORDER_STYLES` (`packages/lib/src/sheets/borders.ts`). Each side is a stroke of its own, as sides that share a path would blend differently where they meet; the style and color are set only where they change.
- `state/render/frame.ts` lays a frame out as layers in one paint order: the panes of cells (main, frozen rows, frozen columns, their corner), then the column and row headers, then the freeze lines. Each pane of cells is clipped to its own rect, so a frozen pane's spilled text or merge stops at the freeze line. `drawFrame` paints all of it.
- A frame that shares pixels with the one before goes through `patchFrame`, which keeps those and repaints the rest as boxes (`planPatch`). A scroll and a change of cells that land in one frame are one patch. Boxes that lie side by side are joined, since each costs a paint of its margin and a copy.
- **After a scroll** each pane that follows it copies its own pixels to their new place and repaints only the strip that came into view, plus a 4 px band at its ends across the scroll, where a painter draws its first and last row or column differently. At a fractional pixel ratio two panes share the device pixel where they meet; it is repainted, never copied. Nor are the canvas's own outermost pixels, on both sides along the scroll, moved in, as they lack the faint edge of a letter that lies just past them. A painter that rounds a position rounds it on the sheet, not the canvas, as the column letters and the text decorations do, so a copy and a repaint agree after a half-pixel scroll.
- **After a change of cells** the box is whole rows, across the panes that show them (`state/render/stale-rows.ts`), and 2 px of the rows beside them, which a thick border reaches into. Text spills along a row, so a changed cell means its row. With it come the whole of every merge that row meets, all ranges of a conditional format that counts the cell (a scale with a counted stop, a bar, a ranking, an average, double values) and the cells of a list that offers it.
- **A box is painted on a spare canvas, unclipped, and its pixels are copied over.** Painted in place, a clip changes the picture: Skia shades a letter or a slanted line that the clip cuts in another way, and a border along the clip's edge lands a little outside it, darker with every edit of the row. The painters draw 8 px past the box (32 px for the column headers, whose letters can be wider than a narrow column), so what they draw differently at the ends of a partial paint is not copied. The extra copy costs about 0.4 ms a scroll frame, and the spare canvas is as large as the grid's own: 28 MB in a 1920 × 1080 window at 2x.
- **What draws whole**: a resize, a loaded font, a canvas the browser restored, a changed field of `WHOLE_KEYS` and a change that names `'all'`, as lines, a move or a sheet op does. A frame that could keep pixels is still drawn whole after a scroll by part of a device pixel or by more than half the canvas, changed rows that fill half the canvas, a new freeze, a change while a rule is in a draft, and a change at a fractional pixel ratio, where lines lie between two pixels and Skia shades them up to 20 levels off in a small draw. It does so between two whole draws as well, and at any ratio for the edge of a data bar (9 levels) and a thick diagonal (37), so a pixel gate that meets those is not looking at a stale row.
- Accepted: the repaint of only the changed rows (`changedRows` and `staleRows` in `state/render/stale-rows.ts`, and what `planPatch` in `frame.ts` does with `changed`) hangs on a complete list of what can change a cell's look, and a forgotten entry leaves an old picture on the canvas. It stays because it keeps the draw after an edit short. Reopen at the next stale-pixel bug from an edit: then this repaint goes and an edit draws the whole view, instead of the list getting one more case, while a scroll goes on copying its pixels.
- A font face that finishes loading (its `loaded` promise, then `document.fonts.ready`) clears the measured text and draws the next frame whole: one module-level watcher, `watchFontFaces`, watches the faces, and each grid subscribes a listener while it is mounted.

### React DOM Overlays (interactive elements on top of canvas)

Everything interactive (selection, editing, resize handles, images) is a React DOM element positioned absolutely over the canvas. Each reads only the fields it shows, and a part that follows the focus, a hover or a drag is a leaf of its own, so an arrow key renders those leaves and not `SheetOverlay`, its pane regions or a chart's frame.

### ContentEditable (cell/formula editing)

`InputBox.tsx` and `FxEditor/index.tsx` use the `ContentEditable` component (`SheetOverlay/ContentEditable.tsx`), a native `contentEditable` div for rich-text cell editing.

### Theming: the light-pinned surface

The workbook surface renders the same in light and dark mode. Like the docs page, the paper does not re-theme; only the app chrome around it does (WorkbookMenuBar, SheetTab, portaled popups). The Sheet root (`Sheet/index.tsx`, wrapping canvas, headers and overlays) and the formula bar (`FxEditor`) carry the `.eigen-paper` scope class from `packages/ui/src/styles/globals.css`. It re-pins the theme tokens the surface reads to their light values and re-resolves inherited `color` inside the scope. A conditional format's swatch and the ready looks in the rules panel carry the class too, as they show the look a cell gets. The grid's colors (`--sheet-grid-line`, `--sheet-header-*`, `--sheet-cell-text`) are light-only variables in `globals.css`, shared with the chart Edit data grid, and the canvas reads them off its own element once per draw burst (`state/render/colors.ts`); its other colors, such as cell backgrounds, are hardcoded light. `--sheet-*` and `--app-current-color` do not change with the theme.

Popups, the link and validation cards included, are Radix-portaled, so they leave the scope by themselves. The add-row control stays pinned, because it sits directly on the paper with no card behind it. Its shadcn `dark:` variants still match inside the scope and resolve against the pinned tokens, so it is legible and near-light rather than exactly light, which is acceptable outside the grid.

## Layer-by-Layer Breakdown

### 1. Canvas Layer (bottom)

The cell grid. It paints cell values and formatting (font, color, alignment), gridlines, styled cell borders, background fills, merged cells and the freeze separator lines (`drawFreezeLine()`).

It is not interactive. The overlay handles every mouse event.

### 2. Column & Row Headers (React DOM)

**Files**: `SheetOverlay/ColumnHeader.tsx`, `SheetOverlay/RowHeader.tsx`

The labels (A, B, C… and 1, 2, 3…) are canvas paint (`state/render/headers.ts`). Everything over them is React divs:

- the hover highlight (semi-transparent, `z-index: 11`) and the selected column or row highlight (light blue, `z-index: 10`);
- the resize handle (`.sheet-cols-change-size` / `.sheet-rows-change-size`);
- the freeze drag handle at the freeze boundary;
- in the column header only, the hover dropdown arrow (lucide `ChevronDown` in a `.header-arrow` span), which opens the column context menu. The autofilter buttons are canvas paint instead ([§ 6](#6-filter-buttons-canvas)).

Headers are not scroll containers. They use the body overlays' pane region model ([§ Scrolling](#scrolling)) one axis at a time: each header holds `OverlayRegion` viewports derived by `computeColumnHeaderRegions` / `computeRowHeaderRegions` (`freeze.ts`). With a freeze there is a band pinned at the view's edge and a main band that translates from the scroll bus. The main band's clip cuts the hover and selected highlights, and their bottom or right border, at the freeze boundary, in step with the canvas pane draw. Selected highlights render into every region, clipped per pane. The hover highlight and the resize handle render only into the region that holds the hovered column or row, or the one a resize drags. The freeze drag handle alone lies outside the regions, straight in the header, so no clip cuts it: it sits at the end of the frozen band, which no scroll moves, and a freeze drag moves it imperatively with the pointer. A frozen pane always starts at the first row or column, so a freeze drag scrolls its own axis back there on its first move, as in Google Sheets: what shows above the line is then what the drop freezes. A header's hit test goes through `sheetPoint`, as the cell area's does ([§ Scrolling](#scrolling)).

### 3. Cell Selection: The Blue Rectangle (React DOM)

**File**: `SheetOverlay/index.tsx` (the boxes in `SheetOverlay/OverlayVisuals.tsx`)

The selection box is a React div overlay, not canvas paint.

- **Focus cell**: `.sheet-cell-selected-focus`, `z-index: 14`, light blue background and blue border.
- **Selection range(s)**: `.sheet-cell-selected`, one div per range in `context.selections`, `z-index: 15`.
- **Copy indicator**: dashed blue border, `z-index: 18`.
- **Move indicator**: `.sheet-cell-selected-move`, `z-index: 16`.
- **Extend indicator**: `.sheet-cell-selected-extend`, `z-index: 16`.

While the grid edits, no cell is open and no field picks a range, each selection div carries four invisible move bands on its edges and the fill handle at its bottom-right corner. Their sizes are named once in `SheetOverlay/index.css` (`--sheet-grab-band`, `--sheet-grab-band-out`, `--sheet-fill-grab`) and pinned by `src/test/components/SheetOverlay/selection-hit-targets.test.ts`. Why a painted glyph outranks them is in [SHEETS.md § A glyph outranks the selection handles](../../docs/SHEETS.md#a-glyph-outranks-the-selection-handles).

Positioned with `left_move` / `top_move` / `width_move` / `height_move` from the selection state.

### 4. Cell Editor: InputBox (ContentEditable)

**File**: `SheetOverlay/InputBox.tsx`

A double-click or a typed key on a cell shows InputBox:

- A ContentEditable div positioned at the cell.
- `z-index: 19` while editing. When not editing it is hidden with `opacity: 0` and `pointer-events: none`. It must stay focusable at the cell position, because keyboard input flows through it after every cell click.
- It renders the `FormulaSearch` dropdown (the list of candidates while typing) and the `FormulaHint` card (signature and argument help). Both wrap `SheetOverlay/FormulaPopup`, a Radix `Popover` anchored to a fixed-position copy of the input's rect, so it portals to the body on the popover's `z-50`, outside InputBox's `z-19` stacking context.
- The autocomplete keys and insertion (Enter and Tab commit, ArrowUp and ArrowDown move, Escape dismisses, a click inserts) live in `hooks/useFormulaAutocomplete`, shared with FxEditor. It builds on `@workspace/ui/hooks/use-suggestions`, the generic suggest hook chat uses too.

### 5. Formula Bar: FxEditor (React)

**File**: `FxEditor/index.tsx`

Always visible above the grid. It holds:

- `NameBox`, which shows the current cell address (such as "A1");
- a `ContentEditable` for formula and value editing, with the same `FormulaSearch` dropdown and `FormulaHint` card as InputBox.

It is standard React layout with Tailwind, not an overlay.

### 6. Filter Buttons (Canvas)

**File**: `state/render/filter-ui.ts` (`drawFilterUI`, called from `drawMain` in `state/canvas.ts`)

The autofilter range border and the per-column buttons are painted on the canvas in every `drawMain` pass, so freeze pinning and clipping match the cells underneath.

- The glyphs follow Google's (a lazy `Path2D`): a bare strainer when idle, a filled green funnel when the column has an active filter, and a green wash on hover.
- Each button is painted in its `filterOptions.items` rect (`createFilterOptions` in `state/modules/filter.ts`), the rect the mousedown hit test reads too ([SHEETS.md § Painter and hit test read one rect](../../docs/SHEETS.md#painter-and-hit-test-read-one-rect)).

### 7. Images and charts (React DOM)

**File**: `FloatingObjects/index.tsx`

- One `FloatingObjectFrame` per image or chart, in the one order `floatingOf` gives images and charts together, so DOM order is paint order.
- Every frame is at `z-index: 19`, selected or not, so selecting an object doesn't lift it over the ones above it. The selected one wears the shared `ObjectTransform` ring (`packages/ui/src/components/transform/`) for resize and rotate, both kinds, which renders after every frame at the same z-index.
- The frame is an unrotated positioned box; the content turns inside it, so a hit follows the turned shape. An image is an `<img>` (`ImageContent`), a chart the painter's SVG on the background color (`ChartContent`). Why a chart redraws only when its cells change: [SHEETS.md § A chart on the grid redraws only when a cell it reads changes](../../docs/SHEETS.md#a-chart-on-the-grid-redraws-only-when-a-cell-it-reads-changes).

### 8. Comments

Comments anchor to cells as `comment` records in the book and use the shared Eigen comment cards ([SHEETS.md § Comments are Eigen comment cards](../../docs/SHEETS.md#comments-are-eigen-comment-cards)).

### 9. Hyperlink Editor (React DOM)

**File**: `LinkEditCard/index.tsx`

Three modes:

1. **Read-only toolbar**: link text plus copy, edit and unlink buttons. The only absolutely positioned one, anchored under the cell, a few pixels down so the selection's fill handle stays reachable. It still covers the cells below it. It keeps its own mouse events, which would stop a drag's from reaching the document, so it hides while a drag is on (`ctx.scrolling`), and once its cell has lost the link.
2. **Edit form**: text input, type select and address input, in a centered shared `Dialog` (`@workspace/ui/components/dialog`).
3. **Range picker**: `CellRangeDialog`, opened through `useDialog().showNonModalDialog` so the grid stays clickable while a range is picked.

Modes 2 and 3 are portaled shared dialogs, not positioned cards, so there is no class for the grid to query. The card's state lives in `ctx.linkCard` and is driven from `state/modules/hyperlink.ts`.

### 10. Data Validation Dropdown (Canvas glyph + React DOM menu)

**Files**: `state/render/cells.ts` (`renderDropdownChevron`), `DataValidation/DropdownList.tsx`

The chevron is canvas paint; where it is drawn and why is in [SHEETS.md § A list chevron is painted on every cell its rule covers](../../docs/SHEETS.md#a-list-chevron-is-painted-on-every-cell-its-rule-covers). The menu is a portaled shadcn `DropdownMenu` (checkbox items for a multi-select rule, plain items otherwise) on shadcn's default `z-index: 50`, not a bespoke high z-index. Its trigger div is a pure anchor: invisible, `pointer-events: none`, positioned on the focus cell by `cellFocus`. The canvas hit test in `state/events/mouse-cell.ts` opens the menu.

### 11. Context Menus (React + shadcn)

**Files**: `ContextMenu/useSheetContextMenu.tsx`, `ContextMenu/FilterMenu.tsx`, `SheetTab/SheetItem.tsx`

- Cell, row-header and column-header right-click menus: `useSheetContextMenu(area)` builds each menu from shadcn `DropdownMenu` items on the shared `@workspace/ui` singleton context menu (`useContextMenu` and `ContextMenuAnchor`, anchored at the cursor). The cell anchor renders in `SheetOverlay`, the row and column anchors in their headers.
- The filter menu (`FilterMenu.tsx`) is the one bespoke panel left: select and deselect checkboxes and a color filter submenu, mounted by `Workbook`.
- The sheet tab menu (`SheetItem.tsx`) offers rename, delete, hide, show and color. The same items render through a shadcn `ContextMenu` (tab right-click) and a `DropdownMenu` (the chevron on the active tab).
- The shadcn and Radix portals dismiss on an outside click, so there is no separate backdrop div.

### 12. WorkbookMenuBar (React + shadcn)

**Files**: `MenuBar/index.tsx`, `MenuBar/view-menu.tsx`, `MenuBar/insert-menu.tsx`, `MenuBar/format-menu.tsx`, `MenuBar/format-toolbar.tsx`, `MenuBar/data-menu.tsx`, `MenuBar/CustomBorder.tsx`

Plain React UI with no overlays: the shared `CenteredToolbar` with a menu bar in Google Sheets' style (Edit, View, Insert, Format, Data) on the left, one `AppBarMenu` per menu, and the format icon row in the middle, which folds into the Format menu as the bar narrows. `CustomBorder` is the border style picker. The workbook's keydown handler leaves the bar's keys to the bar, so Enter on a menu button opens the menu and not the cell editor.

Any `DropdownMenuSubContent` rendered inside `cellArea` needs the `sheet-mousedown-cancel` class. Radix portals the submenu out of the DOM, but React's synthetic events still bubble across the portal. Without the class, `cellArea`'s mousedown guard misses the menu items and the selection jumps to the cell under the popup.

### 13. Sheet Tabs (React)

**Files**: `SheetTab/index.tsx`, `SheetTab/SheetItem.tsx`

The bottom bar: sheet tabs with drag-and-drop reordering, scroll buttons (ChevronsLeft and ChevronsRight) when the tabs overflow, the add-sheet button and the all-sheets list button.

## Scrolling

**File**: `SheetOverlay/index.tsx`, the `.sheet-cell-area` element

Scrolling is the browser's own. `cellArea` (`overflow: auto`, holding a full-size `ch_width × rh_height` spacer) is the single scroll surface, so the browser handles the wheel, trackpad momentum, the keyboard (PageUp, PageDown, arrows, Home, End), touch and the scrollbar. There is no custom wheel or touch handler.

- `cellArea`'s `onScroll` writes `globalCache.scrollLeft` / `globalCache.scrollTop` and calls every listener in `globalCache.scrollListeners`, the scroll bus. Scroll state lives in `globalCache`, not in the Context, so a scroll tick renders no part of the grid, except where it reaches the end of the grid and the grid grows.
- What moves with the grid subscribes to the bus: the canvas redraw (`Sheet`, coalesced per animation frame) and one `transform` per pane region (`OverlayRegion`, body and header regions alike).
- A programmatic scroll (back to top, restoring a sheet's position on a switch, following the selection, a freeze reset, a freeze drag) writes `cellArea.scrollLeft/scrollTop`, and the native `scroll` event then syncs the bus.
- `overscroll-behavior: none` turns off the macOS rubber-band bounce, which the canvas, redrawn per animation frame, can't follow. It also stops the scroll from chaining to the page.
- Every mouse hit test goes through `sheetPoint` (`state/modules/location.ts`), which measures the event from the cell area's rect, with its live scroll and the frozen panes, whatever element received it. A recipe that needs the scroll alone reads `ctx.scrollLeft/scrollTop`, which the Session syncs from `globalCache` at the start of every step.

**The body overlay layer.** The body overlays (selection box, cell editor, presence, fill handle, formula range visuals, search highlights, images, link and validation cards) do not scroll natively. They live in a `position: sticky` layer (`.sheet-cell-overlay-layer`), the first child of `cellArea`: a 0×0 anchor pinned to the scrollport origin at compositor speed. It holds up to four pane region viewports (`OverlayRegion`) that mirror how the canvas draws frozen panes: main, frozen-rows band, frozen-columns band and corner. Each region is a `position: absolute` div at a fixed viewport rect with `overflow: hidden`. The rects come from the freeze config (`computeOverlayRegions` in `state/modules/freeze.ts`) and change only when the freeze config or the row and column sizes change. Inside each region a content div restores the content-coordinate origin and translates from the scroll bus on its free axes only: main `(-sx, -sy)`, rows band `(-sx, ·)`, columns band `(·, -sy)`, the corner pinned. It is the header mechanism applied per pane, locked to the canvas redraw, so nothing drifts and a scroll does no React work.

- **Passive rectangles** (selection boxes, the focus box, formula range selections and highlights, search highlights, presence, the copy, move and extend indicators, all in `OverlayVisuals`) render into every region in pure content coordinates. Each region's clip shows exactly its part, so they clip under frozen panes in step with the canvas. The headers apply the same model one axis at a time ([§ 2](#2-column--row-headers-react-dom)). Previews positioned imperatively (move and extend, the formula range selection) are written to every copy through `querySelectorAll`. The header resize handles get the same treatment, region-aware, in `renderColResize` / `renderRowResize`, which use frozen-band coordinates when the resized column or row is frozen.
- **Stateful singletons** are never duplicated. The cell editor (InputBox) and the validation dropdown trigger render only into the region that holds their anchor cell, clipped. So editing a frozen cell keeps the editor pinned under the pane, and an editor whose cell scrolls under a band clips at the boundary, as in Excel. A popup card (the validation hint card, LinkEditCard) has its anchor in a region that pins with the cell's pane but never clips, and the card itself is portaled. The resize and freeze drag lines span panes and live in an unclipped wrapper on the main transform. With no freeze there is exactly one unclipped main region.
- The `sheet-cell-flow` spacer (which sets the scroll range and holds the add-row control at the bottom, pinned via `left: scrollLeft`) and the cell context-menu anchor stay direct children of `cellArea`.

**Hit testing.** The layer carries `z-index: 1`, so its content sits above the full-size cell-flow spacer that follows it. Each region's translated content div is its own stacking context, so the children's z-indexes (8 to 30) order them only among themselves. The region divs are `pointer-events: none`. Interactive overlay elements turn it back on with `pointer-events: auto` (selection handles, images, charts, the open editor, drag lines, the validation trigger and hint, the link card), and everything else falls through to `cellArea`. The InputBox that is not editing sits at `z-index: -1` and is hidden with `opacity: 0` and `pointer-events: none`, so the cell input stays focusable at the cell position without painting over the grid or swallowing clicks on the focus cell.

## Z-Index Stack

| Z-Index | Element | Component |
|---------|---------|-----------|
| (canvas) | Cell grid | Sheet |
| 8 | Copy selection handle border | SheetOverlay |
| 10 | Selected column/row highlight | ColumnHeader / RowHeader |
| 11 | Hover highlight | ColumnHeader / RowHeader |
| 14 | Focus cell (primary selection) | SheetOverlay |
| 15 | Selection range boxes | SheetOverlay |
| 16 | Move / extend indicators | SheetOverlay |
| 18 | Copy selection borders (dashed) | SheetOverlay |
| 19 | Cell editor (InputBox) | SheetOverlay/InputBox |
| 19 | Images and charts, and the selected one's transform ring | FloatingObjects |
| 50 | Data validation dropdown (portaled shadcn) | DataValidation/DropdownList |

The SheetOverlay, InputBox and FloatingObjects values live inside `.sheet-cell-overlay-layer` (`z-index: 1`), in per-pane region viewports whose translated content divs are each a stacking context ([§ Scrolling](#scrolling)). So they order those elements only among themselves within a pane, and across panes the region clip rects do not overlap. The layer as a whole sits above the canvas and the cell-flow spacer. The header values (10 and 11 for the highlights, 12 for the resize handle) are likewise scoped to each header region wrapper. Across wrappers, DOM order decides: the passive regions, then the hover region. The freeze handle (20) lies beside the wrappers, on top.

## Key Performance Patterns

1. **Canvas for cells**: thousands of cells drawn on a canvas, not as DOM nodes.
2. **Frame coalescing**: several state changes in one frame produce one canvas repaint.
3. **A frame keeps what it can**: after a scroll it moves the pixels it has and paints only what came into view, 1 to 2 ms on a dense sheet, and after an edit it paints the rows that changed, under 1 ms, instead of the whole view, 2 to 6 ms of the 8.3 ms a 120 Hz frame has. The worker's answer to an edit of cells repeats it and paints nothing; the one to lines, a move or a sheet op draws whole.
4. **Scroll in globalCache**: the scroll position lives outside React, so a scroll re-renders nothing.
5. **Header transform**: the column and row headers translate from the scroll bus, locked to the canvas redraw, instead of scrolling as containers of their own.
6. **Overlay architecture**: only interactive elements (selection, editing, images) are React DOM.
7. **A version renders what it changed**: each part reads its own fields through `useWorkbook`, and the canvas paints only the cells that changed ([SHEETS.md § A part of the grid renders only for the fields it shows](../../docs/SHEETS.md#a-part-of-the-grid-renders-only-for-the-fields-it-shows)).
