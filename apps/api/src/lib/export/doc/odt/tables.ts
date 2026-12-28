// The odt writer's tables: a doc's table in its grid, its columns as wide as the editor draws them, and each cell with
// its fill, its four sides and Eigen's padding. A table stands at the indent of the list item or quote that holds it,
// where the reader finds its place again.

import type { JSONContent } from '@tiptap/core';
import { CELL_BORDER_SIDES, ptToPx, ptToTwips, pxToPt, readBorder, twipsToPt } from '@workspace/lib/docs/eigendoc';
import { CELL_BORDER, TABLE_CELL_PADDING, TABLE_MARGIN } from '../../../document/looks';
import { pt } from '../../../odf/odf';
import type { GridCell } from '../table-grid';
import { cellFill, laidOutColumns, placedCells } from '../table-grid';
import type { Context } from './package';
import type { Block } from './paragraphs';
import { ALIGNMENTS, flowXml } from './paragraphs';
import { borderOf, PARAGRAPH, paragraphStyle, pxBorder, takePageBreak } from './styles';

// The reader takes no table of more columns.
const MAX_COLUMNS = 1000;

export function tableOf(node: JSONContent, context: Context): Block[] {
    const { pkg, column, indent, closing, ends } = context;
    const { grid, widths, cut } = placedCells(node.content ?? [], MAX_COLUMNS);
    if (widths.length === 0) return [];
    if (cut) pkg.lost('tables-simplified');
    const room = column - indent;
    // A page-less doc's table in the body, outside a list or a quote, keeps its widths, as the editor draws it past the
    // text; nested ones fit their column, as there.
    const wide = pkg.pageless && !context.list && context.quotes === 0;
    const columnPx = laidOutColumns(widths, ptToPx(twipsToPt(room)), wide ? context.positions : undefined);
    // A table that stores no width fills its room, and a column without one takes what the others leave, as LibreOffice
    // gives them. Neither says a width, so both read back with none.
    const sized = widths.some((width) => width !== undefined);
    const total = columnPx.reduce((sum, width) => sum + width, 0);
    const left = pt(twipsToPt(indent));
    const place = sized
        ? `style:width="${pt(pxToPt(total))}" table:align="left" fo:margin-left="${left}"`
        : `table:align="margins" fo:margin-left="${left}" fo:margin-right="0pt"`;
    const below = ends ? 0 : Math.max(TABLE_MARGIN, closing);
    const breaks = takePageBreak(pkg) ? ' fo:break-before="page"' : '';
    const margins = `fo:margin-top="${pt(twipsToPt(TABLE_MARGIN))}" fo:margin-bottom="${pt(twipsToPt(below))}"`;
    const tableStyle = pkg.automatic.use(
        'Table',
        (name) =>
            `<style:style style:name="${name}" style:family="table"><style:table-properties ${place} ${margins}${breaks} table:border-model="collapsing"/></style:style>`,
    );
    const columns = columnPx.map((width, index) => {
        if (widths[index] === undefined) return '<table:table-column/>';
        const style = pkg.automatic.use(
            'Column',
            (name) =>
                `<style:style style:name="${name}" style:family="table-column"><style:table-column-properties style:column-width="${pt(pxToPt(width))}"/></style:style>`,
        );
        return `<table:table-column table:style-name="${style}"/>`;
    });
    // How many more rows a merge holds each column.
    const held = columnPx.map(() => 0);
    const isHeld = (at: number) => (held[at] ?? 0) > 0;
    const rows = grid.map((cells) => {
        const byColumn = new Map(cells.map((cell) => [cell.column, cell]));
        let written = '';
        for (let at = 0; at < held.length; ) {
            const start = at++;
            const cell = byColumn.get(start);
            if (cell) {
                const end = start + cell.colspan;
                const inside = ptToTwips(pxToPt(columnPx.slice(start, end).reduce((sum, width) => sum + width, 0)));
                written += cellXml(cell, inside - 2 * TABLE_CELL_PADDING.horizontal, context);
                held.fill(cell.rowspan, start, end);
                continue;
            }
            // Calligra and AbiWord count one that repeats as one.
            if (isHeld(start)) {
                written += '<table:covered-table-cell/>';
                continue;
            }
            while (at < held.length && !byColumn.has(at) && !isHeld(at)) at++;
            const repeat = at - start > 1 ? ` table:number-columns-repeated="${at - start}"` : '';
            written += cellXml(undefined, 0, context, repeat);
        }
        for (const [at, rowsLeft] of held.entries()) held[at] = Math.max(0, rowsLeft - 1);
        return `<table:table-row>${written}</table:table-row>`;
    });
    // The rows that open a table and hold header cells alone repeat on each page.
    const body = grid.findIndex((cells) => !cells.length || cells.some(({ node }) => node.type !== 'tableHeader'));
    const head = rows.slice(0, body === -1 ? rows.length : body).join('');
    const xml = [
        `<table:table table:style-name="${tableStyle}">`,
        ...columns,
        head && `<table:table-header-rows>${head}</table:table-header-rows>`,
        ...rows.slice(body === -1 ? rows.length : body),
        '</table:table>',
    ].join('');
    return [{ xml, outside: true }];
}

// A cell is a flow of its own, with no list or quote around it and its paragraphs aligned as it is. Places no cell
// takes get an empty one that repeats.
function cellXml(
    cell: GridCell | undefined,
    column: number,
    { pkg, orderedListsAround }: Context,
    repeat = '',
): string {
    const header = cell?.node.type === 'tableHeader';
    const inner: Context = {
        pkg,
        column,
        indent: 0,
        quotes: 0,
        orderedListsAround,
        closing: 0,
        cell: header ? 'Table Heading' : 'Table Contents',
        align: ALIGNMENTS.get(cell?.node.attrs?.['align']),
    };
    const vertical = pt(twipsToPt(TABLE_CELL_PADDING.vertical));
    const horizontal = pt(twipsToPt(TABLE_CELL_PADDING.horizontal));
    const padding = `fo:padding-top="${vertical}" fo:padding-bottom="${vertical}" fo:padding-left="${horizontal}" fo:padding-right="${horizontal}"`;
    const fill = cell && cellFill(cell.node);
    const style = pkg.automatic.use(
        'Cell',
        (name) =>
            `<style:style style:name="${name}" style:family="table-cell"><style:table-cell-properties${fill ? ` fo:background-color="#${fill}"` : ''}${bordersXml(cell?.node)} ${padding}/></style:style>`,
    );
    const { colspan = 1, rowspan = 1 } = cell ?? {};
    const spans =
        colspan > 1 || rowspan > 1
            ? ` table:number-columns-spanned="${colspan}" table:number-rows-spanned="${rowspan}"`
            : '';
    const content =
        flowXml(cell?.content ?? [], inner) || `<text:p text:style-name="${paragraphStyle(inner, PARAGRAPH)}"/>`;
    return `<table:table-cell table:style-name="${style}"${spans}${repeat}>${content}</table:table-cell>`;
}

// A side the cell stores none of is Eigen's own.
function bordersXml(cell: JSONContent | undefined): string {
    const values = CELL_BORDER_SIDES.map(([name]) => {
        const border = readBorder(cell?.attrs?.[name]);
        if (!border) return borderOf(CELL_BORDER);
        return border === 'none' ? border : pxBorder(border);
    });
    const [first] = values;
    if (values.every((value) => value === first)) return ` fo:border="${first}"`;
    return CELL_BORDER_SIDES.map(([, side], index) => ` fo:border-${side}="${values[index]}"`).join('');
}
