// The docx writer's tables: a doc's table as a Word table, its grid laid out as the editor lays it out, each cell
// with its fill and, in a table where any cell stores sides of its own, all four of its sides.

import type { JSONContent } from '@tiptap/core';
import { readHexColor } from '@workspace/lib/constants/colors';
import { CELL_BORDER_SIDES, readBorder } from '@workspace/lib/docs/eigendoc';
import { CELL_BORDER, HEADER_CELL_LOOK, TABLE_CELL_PADDING, TABLE_MARGIN } from '../../../document/looks';
import {
    BORDER_EIGHTHS_PER_PX,
    BORDER_SIDES,
    JUSTIFICATION,
    MAX_TABLE_COLUMNS,
    NO_STORED_WIDTH,
    STYLE_NAMES,
    TWIPS_PER_PX,
    WORD_BORDER_STYLES,
} from '../../../ooxml/wordml';
import type { GridCell } from '../table-grid';
import { laidOutColumns, placedCells } from '../table-grid';
import type { Context } from './package';
import type { Block } from './paragraphs';
import { blocksOf, blocksXml, bordersXml, paragraphXml, textProps } from './paragraphs';
import type { StyleDef } from './styles';

export const TABLE_BORDER_SIDES = [...BORDER_SIDES, 'insideH', 'insideV'] as const;

// Based on Normal, it looks as Normal does, and stays out of Word's gallery.
const TABLE_HEADER_STYLE: StyleDef = {
    type: 'paragraph',
    id: 'TableHeader',
    name: STYLE_NAMES.TableHeader,
    basedOn: 'Normal',
    semiHidden: true,
};

export const TABLE_LOOK = {
    border: { ...CELL_BORDER, space: 0 },
    padding: TABLE_CELL_PADDING,
    margin: TABLE_MARGIN,
};

// A table wider than Word's 63 columns loses its last columns' layout, so it is counted once as simplified.
export function tableOf(rowNodes: JSONContent[], context: Context): Block[] {
    const { grid, widths, cut } = placedCells(rowNodes, MAX_TABLE_COLUMNS);
    if (widths.length === 0) return [];
    if (cut) context.pkg.lost('tables-simplified');
    // Word resolves a cell's own side against the table's, so a table whose cells store sides writes every cell's.
    const ownSides = grid.some((cells) =>
        cells.some((cell) => CELL_BORDER_SIDES.some(([name]) => readBorder(cell.node.attrs?.[name]))),
    );

    // A page-less doc's table in the body, outside a list or a quote, keeps its widths, as the editor draws it past the
    // text; nested ones fit their column, as there.
    const wide = context.pkg.pageless && context.positions && context.depth === 0 && context.quotes === 0;
    const dxa = laidOutColumns(
        widths,
        (context.column - context.indent) / TWIPS_PER_PX,
        wide ? context.pkg.paper / TWIPS_PER_PX : undefined,
    ).map((width) => Math.round(width * TWIPS_PER_PX));
    const fixed = widths.every((width) => width !== undefined);
    const spanWidth = (column: number, colspan: number) =>
        dxa.slice(column, column + colspan).reduce((sum, width) => sum + width, 0);
    // The merge each covered position continues.
    const covered = new Map<string, GridCell>();
    for (const [rowIndex, cells] of grid.entries()) {
        for (const cell of cells) {
            for (let k = 1; k < cell.rowspan; k++) covered.set(`${rowIndex + k}:${cell.column}`, cell);
        }
    }
    const rowsXml = grid.map((cells, rowIndex) => {
        const byColumn = new Map(cells.map((cell) => [cell.column, cell]));
        // Only an all-header row repeats; a reader may take an explicit off as on. A header cell beside a body cell is
        // marked by its paragraphs' style.
        const header = cells.length > 0 && cells.every((cell) => cell.node.type === 'tableHeader');
        const tcs: string[] = [];
        for (let column = 0; column < dxa.length; ) {
            const cell = byColumn.get(column);
            const merged = covered.get(`${rowIndex}:${column}`);
            const owner = cell ?? merged;
            const colspan = owner?.colspan ?? 1;
            const width = spanWidth(column, colspan);
            // Word draws a fill per cell, so a merge's covered cells carry it too; a cell's own wins over a header's gray.
            const fill =
                readHexColor(owner?.node.attrs?.['backgroundColor'])?.slice(1).toUpperCase() ??
                (owner?.node.type === 'tableHeader' ? HEADER_CELL_LOOK.fill : undefined);
            // A cell over columns without a width has none either: the grid lays it out, and the reader reads it back unset.
            const tcW = widths.slice(column, column + colspan).every((known) => known === undefined)
                ? `<w:tcW w:w="0" w:type="${NO_STORED_WIDTH}"/>`
                : `<w:tcW w:w="${width}" w:type="dxa"/>`;
            // A merge's covered cells draw its sides too, as Word reads the bottom of its last.
            const sides = ownSides && owner ? tcBorders(owner.node) : '';
            const tcPr = (merge: string) =>
                `<w:tcPr>${tcW}${colspan > 1 ? `<w:gridSpan w:val="${colspan}"/>` : ''}${merge}${sides}${fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : ''}</w:tcPr>`;
            if (cell) {
                const merge = cell.rowspan > 1 ? '<w:vMerge w:val="restart"/>' : '';
                const marked = !header && cell.node.type === 'tableHeader';
                tcs.push(
                    `<w:tc>${tcPr(merge)}${cellXml(cell, width - 2 * TABLE_LOOK.padding.horizontal, context, marked)}</w:tc>`,
                );
            } else tcs.push(`<w:tc>${tcPr(merged === undefined ? '' : '<w:vMerge/>')}<w:p/></w:tc>`);
            column += colspan;
        }
        return `<w:tr>${header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${tcs.join('')}</w:tr>`;
    });

    const border = TABLE_LOOK.border;
    const margin = (side: string, width: number) => `<w:${side} w:w="${width}" w:type="dxa"/>`;
    const tblPr = [
        `<w:tblW w:w="${spanWidth(0, dxa.length)}" w:type="dxa"/>`,
        `<w:tblInd w:w="${context.indent}" w:type="dxa"/>`,
        ownSides
            ? ''
            : `<w:tblBorders>${bordersXml(TABLE_BORDER_SIDES, { top: border, left: border, bottom: border, right: border, insideH: border, insideV: border })}</w:tblBorders>`,
        fixed ? '<w:tblLayout w:type="fixed"/>' : '',
        `<w:tblCellMar>${margin('top', TABLE_LOOK.padding.vertical)}${margin('left', TABLE_LOOK.padding.horizontal)}${margin('bottom', TABLE_LOOK.padding.vertical)}${margin('right', TABLE_LOOK.padding.horizontal)}</w:tblCellMar>`,
    ].join('');
    const tblGrid = dxa.map((width) => `<w:gridCol w:w="${width}"/>`).join('');
    return [
        { table: `<w:tbl><w:tblPr>${tblPr}</w:tblPr><w:tblGrid>${tblGrid}</w:tblGrid>${rowsXml.join('')}</w:tbl>` },
    ];
}

// A cell's four sides, in tcBorders' order: a side it stores none of is Eigen's gray, and none is nil.
function tcBorders(node: JSONContent): string {
    const sideXml = (side: (typeof BORDER_SIDES)[number], value: unknown) => {
        const border = readBorder(value);
        if (border === 'none') return `<w:${side} w:val="nil"/>`;
        if (!border) return bordersXml([side], { [side]: TABLE_LOOK.border });
        const [val] = WORD_BORDER_STYLES[border.style];
        const sz = Math.round(border.width * BORDER_EIGHTHS_PER_PX);
        return `<w:${side} w:val="${val}" w:sz="${sz}" w:space="0" w:color="${border.color.slice(1).toUpperCase()}"/>`;
    };
    const attrs = node.attrs ?? {};
    return `<w:tcBorders>${sideXml('top', attrs['borderTop'])}${sideXml('left', attrs['borderLeft'])}${sideXml('bottom', attrs['borderBottom'])}${sideXml('right', attrs['borderRight'])}</w:tcBorders>`;
}

// A cell is a flow of its own: no indent or list around it, its paragraphs flush and aligned as the cell is. Only an
// untyped list in it still numbers by the lists around the table, as eigen-prose.css draws it.
function cellXml(
    { node, content }: GridCell,
    column: number,
    { pkg, orderedListsAround }: Context,
    marked: boolean,
): string {
    const align = node.attrs?.['align'];
    const cell: Context = {
        pkg,
        firstInFlow: false,
        column,
        indent: 0,
        depth: 0,
        orderedListsAround,
        quotes: 0,
        after: 0,
        align: typeof align === 'string' ? JUSTIFICATION.get(align) : undefined,
    };
    const blocks = blocksOf(content, textProps({}, cell), cell);
    const empty = textProps({}, cell);
    if (marked) {
        pkg.styles.set('TableHeader', TABLE_HEADER_STYLE);
        for (const { props } of [...blocks.filter((block) => 'props' in block), { props: empty }])
            props.style ??= 'TableHeader';
    }
    return blocks.length > 0 ? blocksXml(blocks, pkg.styles) : paragraphXml({ props: empty, runs: '' });
}
