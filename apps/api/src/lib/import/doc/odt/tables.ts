// The odt reader's tables: each cell at the place the file gives it, with the columns' widths fitted to the room the
// table has. A file may say that a column, a cell or a row repeats any number of times, so a repeat is charged before
// it is made. The walk calls it for each table and nests the result where the table's margin puts it.

import type { JSONContent } from '@tiptap/core';
import { pagePx, ptToPx, twipsToPt } from '@workspace/lib/docs/eigendoc';
import { ApiError } from '../../../core/errors';
import type { XmlElement } from '../../../core/xml';
import { TABLE_CELL_PADDING } from '../../../document/looks';
import { odfAttr, odfElements, odfName, readCount, readLength } from '../../../odf/odf';
import { IMPORT_MESSAGES } from '../../messages';
import { MAX_DOC_WEIGHT, SLOTS_PER_UNIT, sizeOf } from '../blocks';
import { columnWidths, fillerCell, fittedColumns, MAX_MERGED_ROWS } from '../table-grid';
import type { Reader, Scope } from './paragraphs';
import { readFlow, scopeInside } from './paragraphs';

// Each table nests three nodes deep, and deep nesting overflows the transform process's stack.
const MAX_TABLE_DEPTH = 8;

// Fitting the columns can cost their number squared. No real table comes near.
const MAX_COLUMNS = 1000;

type Cell = { type: string; colspan: number; rowspan: number; content: JSONContent[] };
// A row's cells by place, with a mark where a merged cell covers one.
type Row = (Cell | 'covered')[];

const ROW_GROUPS = new Set(['table:table-rows', 'table:table-row-group', 'table:table-header-rows']);
const COLUMN_GROUPS = new Set(['table:table-columns', 'table:table-column-group', 'table:table-header-columns']);

// The table, or several where the editor would open a long merged one too slowly.
export function readTable(reader: Reader, table: XmlElement, scope: Scope): JSONContent[] {
    const { columns, rows } = partsOf(table);
    if (scope.tables >= MAX_TABLE_DEPTH)
        return rows.flatMap(({ row }) =>
            odfElements(row).flatMap((cell) => readFlow(reader, odfElements(cell), scopeInside(scope))),
        );
    const widths = columns.flatMap((column) => {
        const style = reader.styles.chain('table-column', odfAttr(column, 'table:style-name'));
        const width = readLength(style.property('style:table-column-properties', 'style:column-width')) ?? 0;
        return repeated(reader, column, 'table:number-columns-repeated', ptToPx(width), 0);
    });
    if (widths.length > MAX_COLUMNS) throw new ApiError(413, IMPORT_MESSAGES.odt.tooLarge);
    // A page-less doc's table in the body keeps its widths past the text column, as the editor draws it, each column
    // within the paper; any other fits the room it has.
    const paperPx = Math.floor(pagePx(reader.page).width);
    const columnPx =
        reader.page.pageless && scope.story === 'body' && scope.tables === 0
            ? fittedColumns(widths, Number.POSITIVE_INFINITY).map((width) => Math.min(width, paperPx))
            : fittedColumns(widths, scope.room ?? reader.columnPx);
    const read = rows.flatMap(({ row, header }) => {
        const cells = readRow(reader, row, header, columnPx, scope);
        const content = cells.flatMap((cell) => (cell === 'covered' ? [] : cell.content));
        return repeated(reader, row, 'table:number-rows-repeated', cells, cells.length + sizeOf(content).weight);
    });
    const width = read.reduce((widest, row) => Math.max(widest, row.length), columnPx.length);
    if (width > MAX_COLUMNS) throw new ApiError(413, IMPORT_MESSAGES.odt.tooLarge);
    reader.repeats.charge((read.length * width) / SLOTS_PER_UNIT);
    return placed(read, columnPx, width);
}

// The value as often as the element says it repeats. Each repeat is charged before it is made: one for itself, however
// empty, and the weight of what it holds.
function repeated<T>(
    reader: Reader,
    element: XmlElement,
    name: 'table:number-columns-repeated' | 'table:number-rows-repeated',
    value: T,
    held: number,
): T[] {
    const count = readCount(odfAttr(element, name), MAX_DOC_WEIGHT);
    reader.repeats.charge((count - 1) * (1 + held));
    return Array<T>(count).fill(value);
}

// Where the table starts in points, which a table centered on the page or at its right doesn't say.
export function marginOf(reader: Reader, table: XmlElement): number {
    const style = reader.styles.chain('table', odfAttr(table, 'table:style-name'));
    return readLength(style.property('style:table-properties', 'fo:margin-left')) ?? 0;
}

function partsOf(table: XmlElement): { columns: XmlElement[]; rows: { row: XmlElement; header: boolean }[] } {
    const columns: XmlElement[] = [];
    const rows: { row: XmlElement; header: boolean }[] = [];
    const walk = (parent: XmlElement, header: boolean) => {
        for (const child of odfElements(parent)) {
            const name = odfName(child) ?? '';
            if (name === 'table:table-column') columns.push(child);
            else if (name === 'table:table-row') rows.push({ row: child, header });
            else if (ROW_GROUPS.has(name)) walk(child, header || name === 'table:table-header-rows');
            else if (COLUMN_GROUPS.has(name)) walk(child, header);
        }
    };
    walk(table, false);
    return { columns, rows };
}

function readRow(reader: Reader, row: XmlElement, header: boolean, columnPx: number[], scope: Scope): Row {
    const cells: Row = [];
    for (const element of odfElements(row)) {
        const covered = odfName(element) === 'table:covered-table-cell';
        if (!covered && odfName(element) !== 'table:table-cell') continue;
        const colspan = readCount(odfAttr(element, 'table:number-columns-spanned'), MAX_COLUMNS);
        const widths = columnWidths(columnPx, cells.length, colspan);
        const room = widths && widths.reduce((sum, width) => sum + width, 0) - CELL_PADDING_PX;
        const content = covered
            ? []
            : readFlow(reader, odfElements(element), {
                  ...scopeInside(scope),
                  tables: scope.tables + 1,
                  room: room ?? scope.room,
              });
        const cell: Row[number] = covered
            ? 'covered'
            : {
                  type: header || isMarkedHeader(reader, element) ? 'tableHeader' : 'tableCell',
                  colspan,
                  rowspan: readCount(odfAttr(element, 'table:number-rows-spanned'), MAX_DOC_WEIGHT),
                  content,
              };
        const name = 'table:number-columns-repeated';
        for (const each of repeated(reader, element, name, cell, sizeOf(content).weight)) cells.push(each);
    }
    return cells;
}

const CELL_PADDING_PX = ptToPx(twipsToPt(2 * TABLE_CELL_PADDING.horizontal));

// LibreOffice's style for a header cell, by which the writer marks one in a row that also holds a body cell.
function isMarkedHeader(reader: Reader, cell: XmlElement): boolean {
    return odfElements(cell).some(
        (child) =>
            odfName(child) === 'text:p' &&
            reader.styles
                .chain('paragraph', odfAttr(child, 'text:style-name'))
                .styles.some(({ name }) => name === 'Table Heading'),
    );
}

type Attrs = { colspan: number; rowspan: number; colwidth: number[] | null };

// The rows on the doc's grid, where every column of a row is one cell's: a merge stops at the cells it runs into, at the
// last row and where a long table splits, and a column no cell takes gets an empty one.
function placed(rows: Row[], columnPx: number[], width: number): JSONContent[] {
    const merges = rows.some((row) => row.some((cell) => cell !== 'covered' && cell.rowspan > 1));
    const part = merges ? MAX_MERGED_ROWS : Math.max(1, rows.length);
    const tables: JSONContent[] = [];
    // Per column, the cell that holds it and how many rows more it does.
    const held: { attrs: Attrs; content: JSONContent[]; rows: number }[] = [];
    const isFree = (column: number) => column < width && !((held[column]?.rows ?? 0) > 0);
    for (const [index, row] of rows.entries()) {
        const left = Math.min(part - (index % part), rows.length - index);
        const cells: { column: number; node: JSONContent }[] = [];
        let column = 0;
        for (const cell of row) {
            if (cell === 'covered') {
                column++;
                continue;
            }
            while (column < width && !isFree(column)) column++;
            // A row that runs past the last column loses no text.
            if (column >= width) {
                for (const block of cell.content) held[width - 1]?.content.push(block);
                continue;
            }
            let end = column + 1;
            while (end < column + cell.colspan && isFree(end)) end++;
            const rowspan = Math.min(cell.rowspan, left);
            const attrs: Attrs = {
                colspan: end - column,
                rowspan,
                colwidth: columnWidths(columnPx, column, end - column),
            };
            const content = cell.content.length > 0 ? [...cell.content] : [{ type: 'paragraph' }];
            cells.push({ column, node: { type: cell.type, attrs, content } });
            for (let at = column; at < end; at++) held[at] = { attrs, content, rows: rowspan };
            column++;
        }
        const type = cells[0]?.node.type;
        for (let start = 0; start < width; start++) {
            if (!isFree(start)) continue;
            let end = start + 1;
            while (isFree(end)) end++;
            cells.push({ column: start, node: fillerCell(columnPx, start, end - start, type) });
            start = end;
        }
        if (index % part === 0) tables.push({ type: 'table', content: [] });
        if (cells.length > 0) {
            const content = cells.sort((a, b) => a.column - b.column).map(({ node }) => node);
            tables.at(-1)?.content?.push({ type: 'tableRow', content });
        }
        // The doc holds no row without a cell of its own, so the cells over such a row are one row shorter.
        else for (const attrs of new Set(held.map((cell) => cell.attrs))) attrs.rowspan--;
        for (const cell of new Set(held)) if (cell) cell.rows--;
    }
    return tables.filter((table) => table.content?.length);
}
