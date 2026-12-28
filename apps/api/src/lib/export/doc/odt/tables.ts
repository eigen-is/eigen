// The odt writer's tables: a doc's table in its grid, its columns as wide as the editor draws them, and each cell in
// Eigen's border and padding. A table stands at the indent of the list item or quote that holds it, where the reader
// finds its place again. A cell's own fill, borders and alignment are not written yet.

import type { JSONContent } from '@tiptap/core';
import { ptToPx, ptToTwips, pxToPt, twipsToPt } from '@workspace/lib/docs/eigendoc';
import { CELL_BORDER, HEADER_CELL_LOOK, TABLE_CELL_PADDING, TABLE_MARGIN } from '../../../document/looks';
import { pt } from '../../../odf/odf';
import type { GridCell } from '../table-grid';
import { laidOutColumns, placedCells } from '../table-grid';
import type { Block, Context } from './paragraphs';
import { flowXml } from './paragraphs';
import { borderValue, PARAGRAPH, paragraphStyle, takePageBreak } from './styles';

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
    const wide = !context.cell && !context.list && context.quotes === 0;
    const columnPx = laidOutColumns(widths, ptToPx(twipsToPt(room)), wide ? pkg.pagelessPaperPx : undefined);
    // A table that stores no width at all fills its room evenly, and says no width, so it reads back with none.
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
    const columns = columnPx.map((width) => {
        if (!sized) return '<table:table-column/>';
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
            // Neighbors are one element, as a merge can cover a million places.
            const covered = isHeld(start);
            while (at < held.length && !byColumn.has(at) && isHeld(at) === covered) at++;
            const repeat = at - start > 1 ? ` table:number-columns-repeated="${at - start}"` : '';
            written += covered ? `<table:covered-table-cell${repeat}/>` : cellXml(undefined, 0, context, repeat);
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

// A cell is a flow of its own, with no list or quote around it. Places no cell takes get an empty one that repeats.
function cellXml(cell: GridCell | undefined, column: number, { pkg, numbered }: Context, repeat = ''): string {
    const header = cell?.node.type === 'tableHeader';
    const inner: Context = {
        pkg,
        column,
        indent: 0,
        quotes: 0,
        numbered,
        closing: 0,
        cell: header ? 'Table Heading' : 'Table Contents',
    };
    const vertical = pt(twipsToPt(TABLE_CELL_PADDING.vertical));
    const horizontal = pt(twipsToPt(TABLE_CELL_PADDING.horizontal));
    const padding = `fo:padding-top="${vertical}" fo:padding-bottom="${vertical}" fo:padding-left="${horizontal}" fo:padding-right="${horizontal}"`;
    const style = pkg.automatic.use(
        'Cell',
        (name) =>
            `<style:style style:name="${name}" style:family="table-cell"><style:table-cell-properties${header ? ` fo:background-color="#${HEADER_CELL_LOOK.fill}"` : ''} fo:border="${borderValue(CELL_BORDER)}" ${padding}/></style:style>`,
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
