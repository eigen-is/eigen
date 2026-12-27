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
import { borderValue, paragraphStyle } from './styles';

// The reader takes no table of more columns.
const MAX_COLUMNS = 1000;

export function tableOf(node: JSONContent, context: Context): Block[] {
    const { pkg, column, indent, closing } = context;
    const { grid, widths, cut } = placedCells(node.content ?? [], MAX_COLUMNS);
    if (widths.length === 0) return [];
    if (cut) pkg.lost('tables-simplified');
    const room = column - indent;
    const columnPx = laidOutColumns(widths, ptToPx(twipsToPt(room)));
    // A table that stores no width at all fills its room evenly, and says no width, so it reads back with none.
    const sized = widths.some((width) => width !== undefined);
    const total = columnPx.reduce((sum, width) => sum + width, 0);
    const left = pt(twipsToPt(indent));
    const place = sized
        ? `style:width="${pt(pxToPt(total))}" table:align="left" fo:margin-left="${left}"`
        : `table:align="margins" fo:margin-left="${left}" fo:margin-right="0pt"`;
    const margins = `fo:margin-top="${pt(twipsToPt(TABLE_MARGIN))}" fo:margin-bottom="${pt(twipsToPt(Math.max(TABLE_MARGIN, closing)))}"`;
    const tableStyle = pkg.automatic.use(
        'Table',
        (name) =>
            `<style:style style:name="${name}" style:family="table"><style:table-properties ${place} ${margins} table:border-model="collapsing"/></style:style>`,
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
    const covered = new Set<string>();
    for (const [rowIndex, cells] of grid.entries())
        for (const cell of cells)
            for (let row = 0; row < cell.rowspan; row++)
                for (let at = 0; at < cell.colspan; at++)
                    if (row > 0 || at > 0) covered.add(`${rowIndex + row}:${cell.column + at}`);
    const rows = grid.map((cells, rowIndex) => {
        const byColumn = new Map(cells.map((cell) => [cell.column, cell]));
        const written = columnPx.map((_width, at) => {
            if (covered.has(`${rowIndex}:${at}`)) return '<table:covered-table-cell/>';
            const cell = byColumn.get(at);
            const { colspan = 1 } = cell ?? {};
            const inside = ptToTwips(pxToPt(columnPx.slice(at, at + colspan).reduce((sum, width) => sum + width, 0)));
            return cellXml(cell, inside - 2 * TABLE_CELL_PADDING.horizontal, context);
        });
        return `<table:table-row>${written.join('')}</table:table-row>`;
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

// A cell is a flow of its own, with no list or quote around it. A place no cell takes gets an empty one.
function cellXml(cell: GridCell | undefined, column: number, { pkg, numbered }: Context): string {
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
        flowXml(cell?.content ?? [], inner) || `<text:p text:style-name="${paragraphStyle(inner, undefined)}"/>`;
    return `<table:table-cell table:style-name="${style}"${spans}>${content}</table:table-cell>`;
}
