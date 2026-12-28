// The docx reader's tables: readTable turns a w:tbl into the editor's table, its grid as Word lays it out from the
// grid and the cells' widths, scaled into the room the editor gives it, with merged cells, header rows, fills and
// borders. A table nested in a cell fits inside the cell's padding, and a page-less doc's table in the body keeps its
// widths. The paragraph reader calls it for each table it meets.

import type { JSONContent } from '@tiptap/core';
import { readHexColor } from '@workspace/lib/constants/colors';
import type { CellBorderAttribute, CellSide } from '@workspace/lib/docs/eigendoc';
import {
    borderValue,
    CELL_BORDER_SIDES,
    isFigureFrameNode,
    MIN_TABLE_COLUMN_PX,
    mmToPx,
    PROSE_TEXTBLOCKS,
} from '@workspace/lib/docs/eigendoc';
import type { XmlElement } from '../../../core/xml';
import { hasXmlName, xmlElements } from '../../../core/xml';
import { CELL_BORDER, HEADER_CELL_LOOK, TABLE_CELL_PADDING } from '../../../document/looks';
import { isOn, W_NS } from '../../../ooxml/ooxml';
import {
    BORDER_EIGHTHS_PER_PX,
    MAX_TABLE_COLUMNS,
    NO_STORED_WIDTH,
    STYLE_NAMES,
    TWIPS_PER_PX,
} from '../../../ooxml/wordml';
import { isFill, markColor } from '../colors';
import type { Item, ParagraphItem } from './assemble';
import { buildBlocks, inlineText, isWhitespace } from './assemble';
import { floatSide, onOff, roundedInt, twipsOf, w, wChild } from './package';
import type { Reader, Scope } from './paragraphs';
import { countTrackedChange, readBlocks, WRAPPERS } from './paragraphs';
import { mergeRun, shadingOf, tableBordersOf } from './styles';

type Row = { trPr?: XmlElement; cells: XmlElement[] };

// findWidth rescans the rows above each row after a rowspan, so a table that merges splits here.
export const MAX_MERGED_ROWS = 2000;

// Each table nests three nodes deep, and deep nesting overflows the transform process's stack.
export const MAX_TABLE_DEPTH = 8;

// A side in Eigen's own look is the side a cell draws without one, so the writer's tables read back with none stored.
const EIGEN_SIDE = borderValue({
    width: CELL_BORDER.sz / BORDER_EIGHTHS_PER_PX,
    style: 'solid',
    color: markColor(CELL_BORDER.color),
});

const INSIDE = { top: 'insideH', bottom: 'insideH', left: 'insideV', right: 'insideV' } as const;

// Word draws no cell over the columns a row skips.
const NO_SIDES = Object.fromEntries(CELL_BORDER_SIDES.map(([name]) => [name, 'none']));

export function readTable(reader: Reader, table: XmlElement, scope: Scope): Item[] {
    const rows = tableRows(reader, table);
    if (scope.tables >= MAX_TABLE_DEPTH)
        return rows.flatMap((row) => row.cells.flatMap((cell) => readBlocks(reader, cellContent(cell), scope)));
    const tblPr = wChild(table, 'tblPr');
    const declared = xmlElements(wChild(table, 'tblGrid') ?? table)
        .filter((col) => hasXmlName(col, W_NS, 'gridCol'))
        .map((col) => twipsOf(w(col, 'w')) ?? 0)
        .slice(0, MAX_TABLE_COLUMNS);
    const columns = declared.length || MAX_TABLE_COLUMNS;
    const unsized = unsizedColumns(rows);
    const grid = withCellWidths(declared, rows).map((width, column) => (unsized.has(column) ? 0 : width));
    // A page-less doc's table in the body keeps its widths past the text column, as the editor draws it, each column
    // within the paper; any other fits the room it has.
    const columnPx =
        reader.page.pageless && scope.story === 'body' && scope.tables === 0
            ? scaled(grid, Number.POSITIVE_INFINITY).map((width) =>
                  Math.min(width, Math.floor(mmToPx(reader.page.width))),
              )
            : scaled(grid, scope.room ?? reader.columnPx);
    const tableStyle = reader.styles.get(w(wChild(tblPr, 'tblStyle'), 'val'));
    const look = wChild(tblPr, 'tblLook');
    const firstRowOn = look
        ? (isOn(w(look, 'firstRow')) ?? (Number.parseInt(w(look, 'val') ?? '0', 16) & 0x20) !== 0)
        : false;
    const tableRun = tableStyle ? reader.styles.run(tableStyle.id) : undefined;
    const tableLook = tableStyle ? reader.styles.table(tableStyle.id) : undefined;
    const tableFill = shadingOf(wChild(tblPr, 'shd')) ?? tableLook?.fill;
    const tableBorders = tableBordersOf(wChild(tblPr, 'tblBorders'));
    // A side a cell draws: its own, else its table style's first row's, else the table's, else its style's, else none.
    // An outer side takes the table's side there, an inner one insideH or insideV.
    const sideOf = (cell: XmlElement, rowIndex: number, side: CellSide, outer: boolean): string | undefined => {
        const at = outer ? side : INSIDE[side];
        const firstRow = rowIndex === 0 && firstRowOn ? tableLook?.firstRowBorders : undefined;
        const border =
            tableBordersOf(wChild(wChild(cell, 'tcPr'), 'tcBorders'))[side] ??
            firstRow?.[side === 'top' || side === 'bottom' ? side : at] ??
            tableBorders[at] ??
            tableLook?.borders[at] ??
            'none';
        const value = borderValue(border);
        return value === EIGEN_SIDE ? undefined : value;
    };
    // The fill a cell draws: its own, else its table style's first row's, else the table's.
    const fillOf = (cell: XmlElement, rowIndex: number) =>
        shadingOf(wChild(wChild(cell, 'tcPr'), 'shd')) ??
        (rowIndex === 0 && firstRowOn ? tableLook?.firstRowFill : undefined) ??
        tableFill;
    const cellItems = (
        cell: XmlElement,
        rowIndex: number,
        colwidth: number[] | null,
        content = cellContent(cell),
    ): Item[] => {
        const first = rowIndex === 0 && firstRowOn && tableLook?.firstRowRun;
        const fill = fillOf(cell, rowIndex);
        const cellScope: Scope = {
            ...scope,
            tables: scope.tables + 1,
            tableRun: first ? mergeRun(tableRun ?? {}, first) : tableRun,
            room: colwidth
                ? colwidth.reduce((sum, width) => sum + width, 0) - (2 * TABLE_CELL_PADDING.horizontal) / TWIPS_PER_PX
                : scope.room,
            // A plain cell lets the fill around it show.
            fill: isFill(fill) ? fill : scope.fill,
        };
        return readBlocks(reader, content, cellScope);
    };

    // Read once: the walk counts list numbers and notes as it goes.
    const float = wChild(tblPr, 'tblpPr');
    const [onlyRow] = rows;
    const onlyCell = rows.length === 1 && onlyRow?.cells.length === 1 ? onlyRow.cells[0] : undefined;
    const onlyItems = float && onlyCell ? cellItems(onlyCell, 0, widths(columnPx, 0, columnPx.length)) : undefined;
    if (float && onlyItems) {
        const figure = floatingFigure(reader, onlyItems, float, grid);
        if (figure) return [{ kind: 'float', figure }];
    }

    // A first row the table style fills is a header row, as Word marks one with w:tblHeader.
    const styledHeader = firstRowOn && isFill(tableLook?.firstRowFill);
    const rowNodes: { cells: JSONContent[]; end: number }[] = [];
    // The merged cells a continuation in the next row extends, by the column each starts at.
    let open = new Map<number, CellAttrs>();
    const split =
        rows.length > MAX_MERGED_ROWS &&
        rows.some((row) => row.cells.some((cell) => wChild(wChild(cell, 'tcPr'), 'vMerge')));
    for (const [rowIndex, row] of rows.entries()) {
        // A merge stops at the end of its part; a continuation past it starts a cell of its own.
        if (split && rowNodes.length > 0 && rowNodes.length % MAX_MERGED_ROWS === 0) open = new Map();
        const header = (onOff(wChild(row.trPr, 'tblHeader')) ?? false) || (rowIndex === 0 && styledHeader);
        const cells: JSONContent[] = [];
        const next = new Map<number, CellAttrs>();
        const extended: CellAttrs[] = [];
        // Short of Word's last column, which holds the row's cells.
        let column = Math.min(
            Math.max(0, roundedInt(w(wChild(row.trPr, 'gridBefore'), 'val')) ?? 0),
            columns,
            MAX_TABLE_COLUMNS - 1,
        );
        // Word draws no cell over the columns a row skips: the cell beside them spans them, unless it merges down.
        const unmerged = (cell: XmlElement | undefined) => !!cell && !wChild(wChild(cell, 'tcPr'), 'vMerge');
        const lead = unmerged(row.cells[0]) ? column : 0;
        if (column > lead) cells.push(gridFiller(columnPx, 0, column));
        let last: { attrs: CellAttrs; start: number } | undefined;
        for (const [index, cell] of row.cells.entries()) {
            if (column >= MAX_TABLE_COLUMNS) break;
            const tcPr = wChild(cell, 'tcPr');
            const vMerge = wChild(tcPr, 'vMerge');
            // Only where the cell above starts, and over its columns: anywhere else the two would overlap.
            const above = vMerge && w(vMerge, 'val') !== 'restart' ? open.get(column) : undefined;
            // Into the last column with cells after it, a cell of its own: it holds their text.
            if (above && (column + above.colspan < MAX_TABLE_COLUMNS || index === row.cells.length - 1)) {
                // A merge draws the bottom of its last row.
                const bottom = sideOf(cell, rowIndex, 'bottom', rowIndex === rows.length - 1);
                if (bottom) above.borderBottom = bottom;
                else delete above.borderBottom;
                extended.push(above);
                next.set(column, above);
                column += above.colspan;
                last = undefined;
                continue;
            }
            // Within the grid's columns left, or Word's limit where the grid names none.
            const colspan = Math.min(
                Math.max(1, roundedInt(w(wChild(tcPr, 'gridSpan'), 'val')) ?? 1),
                Math.max(1, columns - column),
            );
            const start = index === 0 ? column - lead : column;
            const colwidth = widths(columnPx, start, column + colspan - start);
            const own = cell === onlyCell && onlyItems ? onlyItems : cellItems(cell, rowIndex, colwidth);
            // Word's last column holds the text of the cells a row runs on past it, not their empty lines.
            const past =
                column + colspan < MAX_TABLE_COLUMNS
                    ? []
                    : cellItems(cell, rowIndex, colwidth, row.cells.slice(index + 1).flatMap(cellContent)).filter(
                          (item) => item.kind !== 'para' || !item.empty,
                      );
            const content = buildBlocks([...own, ...past]);
            const type = header || isMarkedHeader(reader, cell) ? 'tableHeader' : 'tableCell';
            const fill = fillOf(cell, rowIndex);
            // A header's gray is the header's own look.
            const backgroundColor =
                isFill(fill) && !(type === 'tableHeader' && fill === HEADER_CELL_LOOK.fill)
                    ? readHexColor(`#${fill}`)
                    : null;
            const outer = {
                top: rowIndex === 0,
                right: index === row.cells.length - 1 || column + colspan >= columns,
                bottom: rowIndex === rows.length - 1,
                left: index === 0,
            };
            const attrs: CellAttrs = {
                colspan: column + colspan - start,
                rowspan: 1,
                colwidth,
                ...hoistAlignment(content),
                ...(backgroundColor && { backgroundColor }),
            };
            for (const [name, side] of CELL_BORDER_SIDES) {
                const border = sideOf(cell, rowIndex, side, outer[side]);
                if (border) attrs[name] = border;
            }
            cells.push({
                type,
                attrs,
                content: content.length > 0 ? content : [{ type: 'paragraph' }],
            });
            if (vMerge) next.set(column, attrs);
            last = unmerged(cell) ? { attrs, start } : undefined;
            column += colspan;
        }
        const after = Math.min(Math.max(0, roundedInt(w(wChild(row.trPr, 'gridAfter'), 'val')) ?? 0), columns - column);
        if (after > 0) {
            if (last) {
                last.attrs.colspan += after;
                last.attrs.colwidth = widths(columnPx, last.start, last.attrs.colspan);
            } else cells.push(gridFiller(columnPx, column, after));
            column += after;
        }
        // A row of continuations only has no cell to hold: dropped, the cells above don't reach into it.
        if (cells.length === 0) continue;
        for (const attrs of extended) attrs.rowspan++;
        open = next;
        rowNodes.push({ cells, end: column });
    }
    if (rowNodes.length === 0) return [];
    // A row short of the widest ends in a cell of its first cell's type, as the editor pads it on open, but one over
    // the columns missing, so padding costs a cell per row; past the grid's widths a second, or its widths would run on.
    const width = rowNodes.reduce((widest, { end }) => Math.max(widest, end), 0);
    const content = rowNodes.map(({ cells, end }) => {
        const type = cells[0]?.type ?? 'tableCell';
        const gridEnd = Math.min(width, Math.max(end, columnPx.length));
        if (end < gridEnd) cells.push(gridFiller(columnPx, end, gridEnd - end, type));
        if (gridEnd < width) cells.push(gridFiller(columnPx, gridEnd, width - gridEnd, type));
        return { type: 'tableRow', content: cells };
    });
    const indent = twipsOf(w(wChild(tblPr, 'tblInd'), 'w')) ?? 0;
    const part = split ? MAX_MERGED_ROWS : content.length;
    const tables: Item[] = [];
    for (let start = 0; start < content.length; start += part)
        tables.push({ kind: 'table', node: { type: 'table', content: content.slice(start, start + part) }, indent });
    return tables;
}

type CellAttrs = {
    colspan: number;
    rowspan: number;
    colwidth: number[] | null;
    align?: string;
    backgroundColor?: string;
} & Partial<Record<CellBorderAttribute, string>>;

// The columns a row skips before or after its cells: one empty cell, as the editor would pad them on open.
function gridFiller(columnPx: number[], column: number, colspan: number, type = 'tableCell'): JSONContent {
    return {
        type,
        attrs: { colspan, colwidth: widths(columnPx, column, colspan), ...NO_SIDES },
        content: [{ type: 'paragraph' }],
    };
}

function cellContent(cell: XmlElement): XmlElement[] {
    return xmlElements(cell).filter((child) => !hasXmlName(child, W_NS, 'tcPr'));
}

// The writer marks a header cell in a row with a body cell by its paragraphs' style.
function isMarkedHeader(reader: Reader, cell: XmlElement): boolean {
    return cellContent(cell).some(
        (child) =>
            hasXmlName(child, W_NS, 'p') &&
            reader.styles.get(w(wChild(wChild(child, 'pPr'), 'pStyle'), 'val'))?.name ===
                STYLE_NAMES.TableHeader.toLowerCase(),
    );
}

// The writer's wrapped figure: a floating one-cell table holding the image and its caption.
function floatingFigure(reader: Reader, items: Item[], float: XmlElement, grid: number[]): JSONContent | undefined {
    const paras = items.filter((item): item is ParagraphItem => item.kind === 'para' && !item.empty);
    if (paras.length !== items.filter((item) => item.kind !== 'para' || !item.empty).length) return undefined;
    const [image, caption, ...rest] = paras;
    const figures = image?.inlines.filter((node) => isFigureFrameNode(node.type)) ?? [];
    const [figure] = figures;
    if (!figure || figures.length !== 1 || rest.length > 0) return undefined;
    if (image?.inlines.some((node) => !isFigureFrameNode(node.type) && !isWhitespace(node))) return undefined;
    const x = twipsOf(w(float, 'tblpX')) ?? 0;
    const width = grid.reduce((sum, col) => sum + col, 0);
    const side = floatSide(w(float, 'tblpXSpec'), x + width / 2, reader.columnTwips);
    return {
        ...figure,
        attrs: {
            ...figure.attrs,
            layout: `wrap-${side}`,
            caption: caption ? inlineText(caption.inlines) || null : null,
        },
    };
}

// Rows and cells as Word lays them out: content controls, custom XML and insertions unwrapped, deleted rows gone.
function tableRows(reader: Reader, table: XmlElement): Row[] {
    const rows: Row[] = [];
    const visitCells = (children: XmlElement[], cells: XmlElement[]) => {
        for (const child of children) {
            if (child.ns !== W_NS) continue;
            countTrackedChange(reader, child);
            if (child.local === 'tc') cells.push(child);
            else if (child.local === 'sdt') visitCells(xmlElements(wChild(child, 'sdtContent') ?? child), cells);
            else if (WRAPPERS.has(child.local)) visitCells(xmlElements(child), cells);
        }
    };
    const visitRows = (elements: XmlElement[]) => {
        for (const element of elements) {
            if (element.ns !== W_NS) continue;
            countTrackedChange(reader, element);
            if (element.local === 'tr') {
                const trPr = wChild(element, 'trPr');
                // A row's own insertion or deletion is a mark in its properties.
                for (const mark of trPr ? xmlElements(trPr) : []) countTrackedChange(reader, mark);
                if (wChild(trPr, 'del')) continue;
                const cells: XmlElement[] = [];
                visitCells(xmlElements(element), cells);
                rows.push({ trPr, cells });
            } else if (element.local === 'sdt') visitRows(xmlElements(wChild(element, 'sdtContent') ?? element));
            else if (WRAPPERS.has(element.local)) visitRows(xmlElements(element));
        }
    };
    visitRows(xmlElements(table));
    return rows;
}

// Each cell over one grid column alone, with that column, past the row's gridBefore.
function* cellsAlone(rows: Row[]): Generator<{ column: number; tcW: XmlElement | undefined }> {
    for (const row of rows) {
        let column = Math.max(0, roundedInt(w(wChild(row.trPr, 'gridBefore'), 'val')) ?? 0);
        for (const cell of row.cells) {
            if (column >= MAX_TABLE_COLUMNS) break;
            const tcPr = wChild(cell, 'tcPr');
            const span = Math.max(1, roundedInt(w(wChild(tcPr, 'gridSpan'), 'val')) ?? 1);
            if (span === 1) yield { column, tcW: wChild(tcPr, 'tcW') };
            column += span;
        }
    }
}

// Word builds a grid the file leaves out from its cells' widths: a column the grid gives none takes the width of a cell
// over it alone, past the grid's columns only where it declares none.
function withCellWidths(declared: number[], rows: Row[]): number[] {
    if (declared.length > 0 && declared.every((width) => width > 0)) return declared;
    const grid = [...declared];
    const end = declared.length || MAX_TABLE_COLUMNS;
    for (const { column, tcW } of cellsAlone(rows))
        if (column < end && !((grid[column] ?? 0) > 0) && w(tcW, 'type') === 'dxa')
            grid[column] = twipsOf(w(tcW, 'w')) ?? 0;
    return Array.from(grid, (width) => width ?? 0);
}

// The columns whose cells over them alone all have no stored width, as the writer writes a column the editor gives none.
function unsizedColumns(rows: Row[]): Set<number> {
    const sized = new Set<number>();
    const unsized = new Set<number>();
    for (const { column, tcW } of cellsAlone(rows)) (w(tcW, 'type') === NO_STORED_WIDTH ? unsized : sized).add(column);
    for (const column of sized) unsized.delete(column);
    return unsized;
}

// Twips to px, within the room's whole px, which the writer's column holds: a column too thin to draw takes the floor
// and the others scale into what is left, rounded at the running sum so they fill it exactly. At most one pass per
// column, of at most 63.
function scaled(grid: number[], room: number): number[] {
    const px = grid.map((width) => (width > 0 ? width / TWIPS_PER_PX : 0));
    const total = px.reduce((sum, width) => sum + width, 0);
    const target = Math.min(Math.floor(room), total);
    const thin = new Set<number>();
    let scale = 1;
    for (let grew = true; grew; ) {
        const free = px.reduce((sum, width, index) => (thin.has(index) ? sum : sum + width), 0);
        scale = free > 0 ? Math.max(0, target - thin.size * MIN_TABLE_COLUMN_PX) / free : 0;
        grew = false;
        for (const [index, width] of px.entries()) {
            if (width > 0 && !thin.has(index) && width * scale < MIN_TABLE_COLUMN_PX) {
                thin.add(index);
                grew = true;
            }
        }
    }
    let before = 0;
    return px.map((width, index) => {
        if (!(width > 0)) return 0;
        if (thin.has(index)) return MIN_TABLE_COLUMN_PX;
        const start = Math.round(before * scale);
        before += width;
        return Math.max(MIN_TABLE_COLUMN_PX, Math.round(before * scale) - start);
    });
}

// A column the grid gives no width is 0 in a cell over others, as the editor gives it on open; over none, null.
function widths(columnPx: number[], column: number, colspan: number): number[] | null {
    const spanned = columnPx.slice(column, column + colspan);
    return spanned.some((width) => width > 0) ? spanned : null;
}

// A cell whose paragraphs share one alignment is an aligned cell.
function hoistAlignment(content: JSONContent[]): { align?: string } {
    const aligns = content.map((node) =>
        PROSE_TEXTBLOCKS.includes(node.type ?? '') ? node.attrs?.['textAlign'] : 'mixed',
    );
    const [first] = aligns;
    if (typeof first !== 'string' || first === 'mixed' || !aligns.every((align) => align === first)) return {};
    for (const node of content) if (node.attrs) node.attrs['textAlign'] = null;
    return { align: first };
}
