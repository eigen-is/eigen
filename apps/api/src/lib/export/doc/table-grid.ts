// A doc's table laid out for an exported document file: each cell at its place in the grid, whatever a peer stored, the
// fill it draws, and each column's width in the text column. The document writers' tables start from these and write
// their own XML.

import type { JSONContent } from '@tiptap/core';
import { readHexColor } from '@workspace/lib/constants/colors';
import { columnFit, isWidth, MIN_TABLE_COLUMN_PX } from '@workspace/lib/docs/eigendoc';
import { readIntIn } from '@workspace/lib/guards';
import { HEADER_CELL_LOOK } from '../../document/looks';

const CELL_TYPES = new Set(['tableCell', 'tableHeader']);

export type GridCell = { node: JSONContent; content: JSONContent[]; column: number; colspan: number; rowspan: number };

// Far above any real table; a sum of any row of them stays finite.
const MAX_COLWIDTH_PX = 1e6;

// Spans hold their columns; stray content gets a cell, one past the last column joins the cell there: no text is lost.
// `widths` holds each column's stored width, and `cut` says that the table lost columns past `maxColumns`.
export function placedCells(
    rowNodes: JSONContent[],
    maxColumns: number,
): { grid: GridCell[][]; widths: (number | undefined)[]; cut: boolean } {
    const rows = rowNodes.map((row) =>
        (row.type === 'tableRow' ? (row.content ?? []) : [row]).map((cell) =>
            CELL_TYPES.has(cell.type ?? '') ? cell : { type: 'tableCell', content: [cell] },
        ),
    );
    const carry: number[] = [];
    const holders: GridCell[] = [];
    const widths: (number | undefined)[] = [];
    let cut = false;
    const grid = rows.map((cells, rowIndex) => {
        let column = 0;
        const placed: GridCell[] = [];
        for (const node of cells) {
            while ((carry[column] ?? 0) > 0) column++;
            const last = holders[maxColumns - 1];
            if (column >= maxColumns && last) {
                for (const block of node.content ?? []) last.content.push(block);
                cut = true;
                continue;
            }
            const colspan = readIntIn(node.attrs?.['colspan'], 1, maxColumns - column) ?? 1;
            cut ||= (readIntIn(node.attrs?.['colspan'], 1, Number.MAX_SAFE_INTEGER) ?? 1) > colspan;
            const rowspan = readIntIn(node.attrs?.['rowspan'], 1, rows.length - rowIndex) ?? 1;
            const colwidth = node.attrs?.['colwidth'];
            const cell = { node, content: [...(node.content ?? [])], column, colspan, rowspan };
            for (let k = 0; k < colspan; k++) {
                const width: unknown = Array.isArray(colwidth) ? colwidth[k] : undefined;
                // At most MAX_COLWIDTH_PX, so a row of them sums to a number and the ratios between them stay.
                widths[column + k] ??= isWidth(width) ? Math.min(width, MAX_COLWIDTH_PX) : undefined;
                carry[column + k] = rowspan;
                holders[column + k] = cell;
            }
            column += colspan;
            placed.push(cell);
        }
        for (const [index, rowsLeft] of carry.entries()) carry[index] = Math.max(0, rowsLeft - 1);
        return placed;
    });
    return { grid, widths, cut };
}

// Known columns fit the column, as the editor's table does, or with `paperPx` keep their widths within the paper; unknown
// ones share what the known ones leave, as width: 100%.
export function laidOutColumns(widths: (number | undefined)[], columnPx: number, paperPx?: number): number[] {
    const known = widths.filter((width) => width !== undefined);
    const sum = known.reduce((total, width) => total + width, 0);
    const unknown = widths.length - known.length;
    const fit = paperPx === undefined ? columnFit(columnPx, sum) : (width: number) => Math.min(width, paperPx);
    const fitted = paperPx === undefined ? Math.min(sum, columnPx) : sum;
    const share = unknown > 0 ? Math.max(MIN_TABLE_COLUMN_PX, Math.floor((columnPx - fitted) / unknown)) : 0;
    return widths.map((width) => (width === undefined ? share : fit(width)));
}

// The fill a cell draws as RRGGBB: its own, or else a header's gray.
export function cellFill({ type, attrs }: JSONContent): string | undefined {
    const own = readHexColor(attrs?.['backgroundColor'])?.slice(1).toUpperCase();
    return own ?? (type === 'tableHeader' ? HEADER_CELL_LOOK.fill : undefined);
}
