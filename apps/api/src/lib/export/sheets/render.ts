// A workbook's book as HTML: the export's one document, which the HTML download serves and WeasyPrint prints, and the
// preview's body of the first sheet. Each sheet renders through windowedSheet, so it walks only the window, under flat
// caps on cells and on images and charts. It runs in the transform process and reaches no Mount, so images arrive as
// URLs by media name.

import { escapeHtml } from '@workspace/lib/html';
import type { CellBorderSides, FloatingRecordItem, SheetChart } from '@workspace/lib/sheets';
import { mergeEdgeSides, SHEET_DEFAULT_COL_WIDTH, SHEET_DEFAULT_FONT_SIZE } from '@workspace/lib/sheets';
import type { CellAttrs, Rect } from '@workspace/lib/sheets/ops';
import { intersect } from '@workspace/lib/sheets/rect';
import { resolveWebLink } from '@workspace/lib/validation';
import type { Book, ComputeMap, Sheet } from '@workspace/sheet/engine';
import { evaluateConditionalFormat, readSheetChart, renderSheetChartSvg } from '@workspace/sheet/engine';
import { FONT_STACK_SANS, SANS_FONT_NAME } from '../../document/font-stacks';
import type { SheetsBook } from '../../document/sheets';
import type { HtmlExportMode, LossCounter } from '../../document/transform/protocol';
import { MAX_DECOMPRESSED_BYTES } from '../../ooxml/zip';
import { exportHtmlDocument } from '../html-document';
import { MAX_PDF_PAGE_PX } from '../weasyprint';
import type { StyleRegistry } from './cell-html';
import {
    BASE_TD_STYLE,
    buildCellStyle,
    canPassRows,
    cellVerticalAlign,
    clipToRows,
    internStyle,
    renderDataBar,
    serializeStyleRules,
    styleAttr,
    wrapForRotation,
} from './cell-html';
import type { FloatingObject, SheetBudget, WindowedSheet } from './window';
import { windowedSheet } from './window';

// Image sources by media name: data: URIs for an export, the prepared preview URLs for a preview.
type MediaUrls = Map<string, string>;

type ContentSize = { width: number; height: number };

export const PREVIEW_SHEET_BUDGET: SheetBudget = { maxRows: 200, maxCols: 50, maxCells: 10_000 };

// One a row of its window. The byte guard behind it catches a preview of that many full charts, with the truncated
// notice in its place.
export const MAX_PREVIEW_FLOATING = 200;

// The most cells, rows times columns, an export walks of all its sheets together, since a peer can write a merge or a
// border key at XFD1048576 and the sanitizer and WeasyPrint pay for every cell the walk writes.
export const MAX_EXPORT_CELLS = 250_000;

// The most images and charts an export draws of all its sheets together: as many pictures as an import keeps.
export const MAX_EXPORT_FLOATING = 1_000;

// What a sheet that draws costs a PDF at least, as it prints a page of its own: the cap holds 2,000 such sheets.
const PDF_PAGE_CELLS = 125;

// The default columns one PDF page holds. A cut sheet keeps at least that many, so its first page is never narrow.
const PAGE_COLUMNS = Math.floor(MAX_PDF_PAGE_PX / SHEET_DEFAULT_COL_WIDTH);

const PAGE_MARGIN = 40;
const PAGE_SLACK = 20;

// The workbook as one document, whose PDF page fits its widest and tallest sheet as rendered. What the caps cut or left
// out is counted through `lost`.
export function sheetsHtmlDocument({
    title,
    read,
    mediaUrls,
    mode,
    lost,
}: {
    title: string;
    read: SheetsBook;
    mediaUrls: MediaUrls;
    mode: HtmlExportMode;
    lost: LossCounter['lost'];
}): string {
    const { html, css, cut, leftOut, floatingLeftOut, size } = renderSheetsHtml(read, mediaUrls, mode);
    for (const sheet of cut) lost('sheets-cut', sheet);
    for (const sheet of leftOut) lost('sheets-left-out', sheet);
    for (const { kind, object } of floatingLeftOut)
        lost(kind === 'chart' ? 'charts-dropped' : 'images-dropped', object);
    const page = mode === 'pdf' ? pdfPageCss(size) : '@page { size: landscape; margin: 1.5cm; }';
    return exportHtmlDocument({
        title,
        cssFamilies: [SANS_FONT_NAME],
        css: `${SHEET_CSS_BASE}${page}${SHEET_CSS_PRINT}`,
        body: `<style>${css}</style>\n${html}`,
    });
}

// The first shown sheet, its overlay clipped to the budget's box, since an image parked outside would stretch the body
// and shrink the thumbnail scaled from it. On `truncated` the caller adds the shared marker.
export function renderSheetsPreviewHtml(read: SheetsBook, mediaUrls: MediaUrls): { html: string; truncated: boolean } {
    const shown = shownSheets(read.book);
    if (shown.length === 0) return { html: '', truncated: false };
    const windowed = windowedSheet(shown[0], () => PREVIEW_SHEET_BUDGET);
    if (!windowed) return { html: '', truncated: true };
    const { range, offset, budgetEnd } = windowed;
    const [firstRow, , firstCol] = range ?? [0, 0, 0, 0];
    const clip = {
        width: windowed.width(firstCol, budgetEnd.col),
        height: windowed.height(firstRow, budgetEnd.row),
    };
    const inClip = windowed.floating.filter(
        ({ bounds }) =>
            bounds.minX - offset.left < clip.width &&
            bounds.minY - offset.top < clip.height &&
            bounds.maxX > offset.left &&
            bounds.maxY > offset.top,
    );
    const floating = inClip.slice(0, MAX_PREVIEW_FLOATING);
    const first = renderSheet({ ...windowed, floating }, read, { clip, mediaUrls });
    const leftOut = floating.length < windowed.floating.length;
    const truncated = windowed.truncated || leftOut || shown.length > 1;
    return { html: `<div class="sheet">\n${first.html}\n</div>`, truncated };
}

// The sheets spend the caps in tab order, so each gets what the ones before it left.
export function renderSheetsHtml(
    read: SheetsBook,
    mediaUrls: MediaUrls,
    mode: HtmlExportMode,
): {
    html: string;
    css: string;
    cut: Sheet[];
    leftOut: Sheet[];
    floatingLeftOut: FloatingRecordItem[];
    size: ContentSize;
} {
    const styles: StyleRegistry = new Map();
    const cut: Sheet[] = [];
    const leftOut: Sheet[] = [];
    const floatingLeftOut: FloatingRecordItem[] = [];
    const size = { width: 0, height: 0 };
    const bodies: string[] = [];
    const floatingLeft = { objects: MAX_EXPORT_FLOATING, imageBytes: MAX_DECOMPRESSED_BYTES };
    let cellsLeft = MAX_EXPORT_CELLS;
    for (const sheet of shownSheets(read.book)) {
        const windowed = windowedSheet(sheet, (rows, cols) => exportWindow(mode, cellsLeft, rows, cols));
        if (!windowed) {
            leftOut.push(sheet);
            continue;
        }
        // A sheet with shown cells, images or charts prints a page of its own. A blank one takes no page, and nor does
        // one whose every row or every column is hidden.
        const draws = (windowed.rows.length > 0 && windowed.cols.length > 0) || windowed.floating.length > 0;
        const cells = Math.max(windowed.cells, draws && mode === 'pdf' ? PDF_PAGE_CELLS : 0);
        if (cells > cellsLeft) {
            leftOut.push(sheet);
            continue;
        }
        cellsLeft -= cells;
        if (windowed.truncated) cut.push(sheet);
        if (!draws) continue;
        const floating = capFloating(windowed.floating, mediaUrls, floatingLeft);
        floatingLeftOut.push(...floating.leftOut);
        const rendered = renderSheet({ ...windowed, floating: floating.kept }, read, { styles, mediaUrls });
        size.width = Math.max(size.width, rendered.size.width);
        size.height = Math.max(size.height, rendered.size.height);
        // Images whose media resolves to nothing draw nothing.
        if (rendered.html) bodies.push(rendered.html);
    }
    // Each sheet but the last ends its page. The .sheet div already has a class, so its page break is a second class.
    const html = bodies
        .map((body, i) => {
            const divClass =
                i === bodies.length - 1 ? 'sheet' : `sheet ${internStyle(styles, 'page-break-after:always')}`;
            return `<div class="${divClass}">\n${body}\n</div>`;
        })
        .join('\n');
    return { html, css: serializeStyleRules(styles), cut, leftOut, floatingLeftOut, size };
}

// The sheets the tabs show, as Excel prints them. A formula still reads the hidden ones.
function shownSheets(book: Book): Sheet[] {
    return book.sheets().filter((sheet) => sheet.fields.hide !== 1);
}

function pdfPageCss({ width, height }: ContentSize): string {
    const side = (content: number) => Math.min(content + 2 * PAGE_MARGIN + PAGE_SLACK, MAX_PDF_PAGE_PX);
    return `@page { size: ${side(width)}px ${side(height)}px; margin: ${PAGE_MARGIN}px; }`;
}

// Every <img> repeats its whole source and the finished document crosses the API's heap, so the bytes the tags write
// are held to the cap the media prep holds each file to. One whose media resolves to nothing is free.
function capFloating(
    floating: FloatingObject[],
    mediaUrls: MediaUrls,
    left: { objects: number; imageBytes: number },
): { kept: FloatingObject[]; leftOut: FloatingRecordItem[] } {
    const kept: FloatingObject[] = [];
    const leftOut: FloatingRecordItem[] = [];
    for (const object of floating) {
        const { item } = object;
        const src = item.kind === 'image' ? mediaUrls.get(item.object.mediaName) : undefined;
        if (item.kind === 'image' && src === undefined) {
            kept.push(object);
            continue;
        }
        const bytes = src?.length ?? 0;
        if (left.objects === 0 || bytes > left.imageBytes) {
            leftOut.push(item);
            continue;
        }
        left.objects -= 1;
        left.imageBytes -= bytes;
        kept.push(object);
    }
    return { kept, leftOut };
}

// The far corner of a sheet's images and charts as they turn, in the table's space, as the overlay places them.
function floatingExtent(floating: FloatingObject[], offset: { left: number; top: number }): ContentSize {
    let width = 0;
    let height = 0;
    for (const { bounds } of floating) {
        width = Math.max(width, bounds.maxX - offset.left);
        height = Math.max(height, bounds.maxY - offset.top);
    }
    return { width, height };
}

// The sheet's table and overlay, for the caller to wrap in its .sheet div. With `styles` it is the export, with
// interned classes, and without it the preview, inline-styled, whose `clip` box also clips the overlay.
function renderSheet(
    { sheet, rows, cols, range, merges, offset, floating, height, width: widthOf }: WindowedSheet,
    { book, formulaRule }: SheetsBook,
    { clip, styles, mediaUrls }: { clip?: ContentSize; styles?: StyleRegistry; mediaUrls: MediaUrls },
): { html: string; size: ContentSize } {
    const forStylesheet = styles !== undefined;
    const showGrid = sheet.fields.grid !== 0;
    const extent = floatingExtent(floating, offset);
    const overlay = { floating, extent, styles, mediaUrls, book };
    if (!range) {
        // An image or chart on an otherwise blank sheet is all there is to render.
        return { html: withFloatingOverlay('', 0, offset, clip, overlay), size: extent };
    }
    const window: Rect = [range[0], range[2], range[1], range[3]];

    // Each merge is one td on its first rendered cell, spanning the rendered tracks it covers, so a hidden track inside
    // it adds no span and the table matches its colgroup.
    const width = cols.length;
    const spans: { r: number; c: number; rs: number; cs: number }[] = [];
    // The merge each rendered cell lies in, by its index in `merges`, else -1.
    const mergeAt = new Int32Array(rows.length * width).fill(-1);
    // A merge's outer borders fold from its cells' sides in the window, the later cell in reading order winning, onto
    // its first rendered cell, so a side on a hidden edge track still draws. A span's corners hold every edge it meets.
    const mergeSides: (CellBorderSides | undefined)[] = [];
    for (const [k, [top, left, bottom, right]] of merges.entries()) {
        const r0 = firstAtOrAfter(rows, top);
        const r1 = firstAtOrAfter(rows, bottom + 1) - 1;
        const c0 = firstAtOrAfter(cols, left);
        const c1 = firstAtOrAfter(cols, right + 1) - 1;
        spans.push({ r: r0, c: c0, rs: r1 - r0 + 1, cs: c1 - c0 + 1 });
        for (let i = r0; i <= r1; i++) mergeAt.fill(k, i * width + c0, i * width + c1 + 1);
        const merge = { r: top, c: left, rs: bottom - top + 1, cs: right - left + 1 };
        let folded: CellBorderSides | undefined;
        for (const span of sheet.lookSpans(intersect(merges[k], window) ?? window)) {
            const sides = sidesOf(span.look);
            if (!sides) continue;
            for (const [r, c] of [
                [span.r0, span.c0],
                [span.r0, span.c1],
                [span.r1, span.c0],
                [span.r1, span.c1],
            ]) {
                const edge = mergeEdgeSides(sides, merge, r, c);
                if (edge) folded = { ...folded, ...edge };
            }
        }
        mergeSides.push(folded);
    }

    // A rule may name the whole grid, so a formula rule runs only in the window, the one part drawn.
    const cfMap: ComputeMap | null =
        sheet.records('conditionalFormat').size > 0
            ? evaluateConditionalFormat(sheet, {
                  evaluate: formulaRule(sheet.id),
                  start: { row: range[0], column: range[2] },
                  end: { lastRow: range[1], lastColumn: range[3] },
              })
            : null;

    const colTags: string[] = [];
    let tableWidth = 0;
    for (const c of cols) {
        const w = widthOf(c, c);
        tableWidth += w;
        colTags.push(`<col ${styleAttr(styles, `width:${w}px`)}>`);
    }
    const colgroup = `<colgroup>${colTags.join('')}</colgroup>`;

    const heights = rows.map((r) => height(r, r));
    const rowTags: string[] = [];
    let tableHeight = 0;
    for (let i = 0; i < rows.length; i++) {
        const h = heights[i];
        tableHeight += h;
        const cells: string[] = [];
        for (let j = 0; j < width; j++) {
            const k = mergeAt[i * width + j];
            const span = k >= 0 ? spans[k] : undefined;
            if (span && (span.r !== i || span.c !== j)) continue;
            // A merge draws its first cell, even when that cell's row or column is hidden.
            const [r, c] = k >= 0 ? [merges[k][0], merges[k][1]] : [rows[i], cols[j]];
            const cell = { look: sheet.look(r, c), value: sheet.value(r, c) };
            const content = cell.value === null ? null : sheet.content(r, c);
            const cfStyle = cfMap ? cfMap[`${r}_${c}`] : undefined;

            const attrs: string[] = [];
            if (span && span.cs > 1) attrs.push(`colspan="${span.cs}"`);
            if (span && span.rs > 1) attrs.push(`rowspan="${span.rs}"`);

            const cellHeight = span ? heights.slice(i, i + span.rs).reduce((sum, rowHeight) => sum + rowHeight) : h;
            const clipped = canPassRows(cell, cellHeight);
            const borders = k >= 0 ? mergeSides[k] : sidesOf(cell.look);
            const cellStyle = buildCellStyle(cell, borders, showGrid, cfStyle, forStylesheet, clipped);
            if (forStylesheet) {
                // The shared td{} rule holds the base declarations, so an unstyled cell needs no class.
                if (cellStyle) attrs.push(styleAttr(styles, cellStyle));
            } else {
                attrs.push(`style="${cellStyle ? `${BASE_TD_STYLE};${cellStyle}` : BASE_TD_STYLE}"`);
            }

            // A web link passes the editor's scheme gate. A link into the workbook means nothing in a standalone
            // document, so it stays plain text.
            const link = content?.link;
            const href = link?.type === 'webpage' ? resolveWebLink(link.address) : null;
            let display = escapeHtml(content?.s ? content.s.map((run) => run.v).join('') : sheet.display(r, c));
            if (href != null) {
                display = `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${display}</a>`;
            }
            // Content that can pass the cell's rows is clipped to them, under the data bar's layer, which spans the
            // whole cell.
            const dataBar = cfStyle?.dataBar;
            let inner: string;
            if (clipped) {
                const clippedContent = clipToRows(
                    wrapForRotation(cell.look, display, styles),
                    cellHeight,
                    cellVerticalAlign(cell.look),
                    styles,
                );
                inner = dataBar ? renderDataBar(dataBar, clippedContent, styles) : clippedContent;
            } else {
                inner = wrapForRotation(cell.look, dataBar ? renderDataBar(dataBar, display, styles) : display, styles);
            }
            const attrStr = attrs.length > 0 ? ` ${attrs.join(' ')}` : '';
            cells.push(`<td${attrStr}>${inner}</td>`);
        }

        rowTags.push(`<tr ${styleAttr(styles, `height:${h}px`)}>${cells.join('')}</tr>`);
    }

    const tableStyle = `border-collapse:collapse;table-layout:fixed;font-family:${FONT_STACK_SANS};font-size:${SHEET_DEFAULT_FONT_SIZE}pt;color:#1a1a2e;background:#fff;width:${tableWidth}px`;
    const table = `<table ${styleAttr(styles, tableStyle)}>${colgroup}<tbody>${rowTags.join('')}</tbody></table>`;
    const html = withFloatingOverlay(table, tableWidth, offset, clip, overlay);
    return { html, size: { width: Math.max(tableWidth, extent.width), height: Math.max(tableHeight, extent.height) } };
}

// A look's border sides, or undefined for none.
function sidesOf({ bdt, bdb, bdl, bdr, bdd }: Readonly<CellAttrs>): CellBorderSides | undefined {
    if (!bdt && !bdb && !bdl && !bdr && !bdd) return undefined;
    return { t: bdt, b: bdb, l: bdl, r: bdr, s: bdd };
}

// The position of the first track in `tracks`, ascending, at or after `track`: tracks.length when there is none.
function firstAtOrAfter(tracks: number[], track: number): number {
    let low = 0;
    let high = tracks.length;
    while (low < high) {
        const mid = (low + high) >> 1;
        if (tracks[mid] < track) low = mid + 1;
        else high = mid;
    }
    return low;
}

// The columns from the left up to one PDF page wide, the HTML download keeping more while every row still fits, then
// the rows that fit the cells left.
function exportWindow(mode: HtmlExportMode, cellsLeft: number, rows: number, cols: number): SheetBudget {
    const pageCols = Math.min(cols, PAGE_COLUMNS);
    const maxCols =
        mode === 'pdf' ? pageCols : Math.min(cols, Math.max(pageCols, Math.floor(cellsLeft / Math.max(1, rows))));
    return { maxRows: Math.min(rows, Math.floor(cellsLeft / Math.max(1, maxCols))), maxCols, maxCells: cellsLeft };
}

// The table inside a box that reaches the farthest image or chart, so what follows in the flow starts below them.
function withFloatingOverlay(
    table: string,
    tableWidth: number,
    offset: { left: number; top: number },
    clip: ContentSize | undefined,
    {
        floating,
        extent,
        styles,
        mediaUrls,
        book,
    }: {
        floating: FloatingObject[];
        extent: ContentSize;
        styles?: StyleRegistry;
        mediaUrls: MediaUrls;
        book: Book;
    },
): string {
    const overlay = renderFloatingObjects(floating, mediaUrls, book, offset, styles);
    if (!overlay) return table;
    const width = Math.max(tableWidth, clip ? Math.min(extent.width, clip.width) : extent.width);
    const height = clip ? Math.min(extent.height, clip.height) : extent.height;
    const box = `position:relative;width:${width}px;min-height:${height}px${clip ? ';overflow:hidden' : ''}`;
    return `<div ${styleAttr(styles, box)}>${table}${overlay}</div>`;
}

// Images and charts at their stored boxes, rotated about their centers, in the editor's stacking order. An image whose
// name resolves to nothing, such as a deleted file, renders nothing.
function renderFloatingObjects(
    floating: FloatingObject[],
    mediaUrls: MediaUrls,
    book: Book,
    offset: { left: number; top: number },
    styles?: StyleRegistry,
): string {
    const parts: string[] = [];
    for (const { item, box } of floating) {
        const rotate = box.angle ? `;transform:rotate(${box.angle}deg);transform-origin:center center` : '';
        const place = (extra = '') =>
            styleAttr(
                styles,
                `position:absolute;left:${box.x - offset.left}px;top:${box.y - offset.top}px;width:${box.width}px;height:${box.height}px${extra}${rotate}`,
            );
        if (item.kind === 'image') {
            const src = mediaUrls.get(item.object.mediaName);
            if (src !== undefined) parts.push(`<img ${place()} src="${escapeHtml(src)}" alt="">`);
        } else {
            const chart: SheetChart = { ...item.object, id: item.id, width: box.width, height: box.height };
            const svg = renderSheetChartSvg(chart, readSheetChart(chart, book));
            parts.push(`<div ${place(';background:#fff')}>${svg}</div>`);
        }
    }
    return parts.join('');
}

const SHEET_CSS_BASE = `
*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

body {
    font-family: ${FONT_STACK_SANS};
    font-size: 11px;
    color: #1a1a2e;
    background: #fff;
    margin: 0;
    padding: 2rem;
}

.sheet {
    margin-bottom: 2rem;
}
`;

const SHEET_CSS_PRINT = `
@media print {
    body { padding: 0; background: #fff; }
    .sheet { margin-bottom: 0; }
}
`;
