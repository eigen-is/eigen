// A worksheet's grid as <sheetData>'s rows, handed over a batch at a time so a sheet of millions of cells is never one
// string: each cell's value, type, formula and look, and each row's height and hidden flag. The cells that hold a value
// or wear a look are listed once in row order and walked beside the rows' lines, never the rows or columns between.

import { FUNCTIONS } from '@workspace/formula';
import { isError } from '@workspace/formula/format';
import type { FormulaNode } from '@workspace/formula/text';
import { isLegacy, parseStored, printXlsx, quoteSheetName, xlsxTree } from '@workspace/formula/text';
import { pxToPt } from '@workspace/lib/docs/eigendoc';
import { cellFontSize, columnIndexToLabel, REFERENCE_COLUMN_COUNT, sheetDefaultRowHeight } from '@workspace/lib/sheets';
import type { CellAttrs, CellContent, LineAttrs, Rect } from '@workspace/lib/sheets/ops';
import { escapeXml } from '@workspace/lib/xml';
import type { Literal, Sheet } from '@workspace/sheet/engine';
import { rangeToA1, unquoteSheetName, wrapsText } from '@workspace/sheet/engine';
import type { Lost } from '../../../document/transform/protocol';
import { DEFAULT_FONT_SIZE_PT, MAX_FORMULA_LENGTH } from '../../../ooxml/spreadsheetml';
import type { SharedStringTable } from './strings';
import { BATCH_CHARS, cutText } from './strings';
import type { StyleRegistry } from './styles';

export type GridContext = {
    styles: StyleRegistry;
    strings: SharedStringTable;
    lost: Lost;
    // The name a formula writes a sheet under, by the sheet's id, and the sheet a typed name finds, as the editor
    // finds it: its exact spelling first, then any case.
    sheetName: (id: string) => string | undefined;
    findSheet: (name: string) => { id: string } | undefined;
};

export type Grid = {
    // The area the cells span.
    dimension: string;
    rows(): Generator<string>;
};

type Look = Readonly<CellAttrs>;

const NO_LINE: Readonly<LineAttrs> = {};

// A rectangle as the A1 range of its corners.
export function rectToA1([top, left, bottom, right]: Rect, absolute = false): string {
    return rangeToA1({ row: [top, bottom], column: [left, right] }, absolute);
}

// The cells that hold a value or a formula or wear a look, each once as row * REFERENCE_COLUMN_COUNT + column,
// ascending.
function cellKeys(sheet: Sheet): Float64Array {
    const { lastRow, lastColumn } = sheet.extent();
    const keys: number[] = [];
    for (const { r, c } of sheet.values()) keys.push(r * REFERENCE_COLUMN_COUNT + c);
    if (lastRow >= 0) {
        for (const { r0, r1, c0, c1, look } of sheet.lookSpans([0, 0, lastRow, lastColumn])) {
            if (Object.keys(look).length === 0) continue;
            for (let r = r0; r <= r1; r += 1) {
                for (let c = c0; c <= c1; c += 1) keys.push(r * REFERENCE_COLUMN_COUNT + c);
            }
        }
    }
    const sorted = Float64Array.from(keys).sort();
    let length = 0;
    for (const key of sorted) if (length === 0 || sorted[length - 1] !== key) sorted[length++] = key;
    return sorted.subarray(0, length);
}

export function sheetGrid(sheet: Sheet, context: GridContext): Grid {
    const cells = cellKeys(sheet);
    const rowOf = (key: number) => Math.floor(key / REFERENCE_COLUMN_COUNT);
    let left = Number.POSITIVE_INFINITY;
    let right = -1;
    for (const key of cells) {
        left = Math.min(left, key % REFERENCE_COLUMN_COUNT);
        right = Math.max(right, key % REFERENCE_COLUMN_COUNT);
    }
    const dimension =
        cells.length === 0 ? 'A1' : rectToA1([rowOf(cells[0]), left, rowOf(cells[cells.length - 1]), right]);

    const labels: string[] = [];
    // A merge's other cells keep their values, as Excel keeps them for the formulas that read them.
    const cellXml = (r: number, c: number, look: Look, content: CellContent | null, value: Literal | null): string => {
        const s = context.styles.xf(look);
        const written = valueXml(content, value, r, c, context);
        if (!written && s === 0) return '';
        labels[c] ??= columnIndexToLabel(c);
        const attributes = `${s ? ` s="${s}"` : ''}${written?.t ? ` t="${written.t}"` : ''}`;
        return written?.xml
            ? `<c r="${labels[c]}${r + 1}"${attributes}>${written.xml}</c>`
            : `<c r="${labels[c]}${r + 1}"${attributes}/>`;
    };
    // Whether Excel and LibreOffice would fit a row that isn't custom to this cell on open: it wraps text it shows, as
    // the editor's own auto-grow asks, or its font or one of its runs' is larger than Excel's default.
    const refitsOnOpen = (r: number, c: number, look: Look, content: CellContent | null, value: Literal | null) => {
        if (wrapsText(look.tb, value) && sheet.display(r, c) !== '') return true;
        if (cellFontSize(look.fs) > DEFAULT_FONT_SIZE_PT) return true;
        return content?.s?.some((run) => cellFontSize(run.fs) > DEFAULT_FONT_SIZE_PT) ?? false;
    };
    // The editor draws a row without a height of its own at the default. Excel and LibreOffice fit a row that isn't
    // custom to its content on open, so a row whose content they would grow is written custom at the default.
    const defaultHeight = sheetDefaultRowHeight(sheet.fields);
    const rowAttributes = ({ size, hidden }: Readonly<LineAttrs>, refits: boolean): string => {
        const px = size ?? (refits ? defaultHeight : 0);
        return `${px ? ` ht="${pxToPt(px)}" customHeight="1"` : ''}${hidden ? ' hidden="1"' : ''}`;
    };
    const lines = sheet.lines('rows');

    function* rows(): Generator<string> {
        let batch = '';
        let nextCell = 0;
        let nextLine = 0;
        // The first row of the current run of lines not yet written.
        let lineRow = lines.length > 0 ? lines[0][0][0] : Number.POSITIVE_INFINITY;
        for (;;) {
            const r = Math.min(nextCell < cells.length ? rowOf(cells[nextCell]) : lineRow, lineRow);
            if (r === Number.POSITIVE_INFINITY) break;
            let line = NO_LINE;
            if (r === lineRow) {
                const [[, last], attrs] = lines[nextLine];
                line = attrs;
                if (r < last) lineRow = r + 1;
                else lineRow = ++nextLine < lines.length ? lines[nextLine][0][0] : Number.POSITIVE_INFINITY;
            }
            const end = (r + 1) * REFERENCE_COLUMN_COUNT;
            let content = '';
            let refits = false;
            for (; nextCell < cells.length && cells[nextCell] < end; nextCell += 1) {
                const c = cells[nextCell] - r * REFERENCE_COLUMN_COUNT;
                const look = sheet.look(r, c);
                const held = sheet.content(r, c);
                const value = sheet.value(r, c);
                if (!refits) refits = refitsOnOpen(r, c, look, held, value);
                content += cellXml(r, c, look, held, value);
            }
            const attributes = rowAttributes(line, refits);
            if (content || attributes) batch += `<row r="${r + 1}"${attributes}>${content}</row>`;
            if (batch.length >= BATCH_CHARS) {
                yield batch;
                batch = '';
            }
        }
        if (batch) yield batch;
    }

    return { dimension, rows };
}

// A formula's tree as Excel reads it at a cell, in the file's spellings, such as its future functions marked.
export function xlsxText(tree: FormulaNode, row: number, column: number, sheetName: GridContext['sheetName']): string {
    return printXlsx(xlsxTree(tree, FUNCTIONS, isLegacy(tree, FUNCTIONS)), row, column, sheetName);
}

// A range's text, such as a list's source or a link's, with its sheet named as the workbook writes it, quoted where
// Excel would misread it bare. A text that names no sheet, or one no sheet has, stays as it is.
export function respelled(
    address: string,
    { sheetName, findSheet }: Pick<GridContext, 'sheetName' | 'findSheet'>,
): string {
    const quoted = address.match(/^('(?:[^']|'')*')!(.+)$/);
    const bang = address.lastIndexOf('!');
    if (!quoted && bang < 0) return address;
    const [prefix, ref] = quoted ? [quoted[1], quoted[2]] : [address.slice(0, bang), address.slice(bang + 1)];
    const name = unquoteSheetName(prefix);
    const found = findSheet(name);
    const written = found && sheetName(found.id);
    if (written === undefined || (written === name && (quoted || quoteSheetName(name) === prefix))) return address;
    return `${quoteSheetName(written)}!${ref}`;
}

// Text that never parsed is written as it was typed.
function formulaText(stored: string, row: number, column: number, sheetName: GridContext['sheetName']): string {
    const tree = parseStored(stored);
    return 'reason' in tree ? stored.slice(2) : xlsxText(tree, row, column, sheetName);
}

// A formula with its cached result, else the value: a number, a boolean, an error or text. Text a cell shows is a shared
// string, a formula's result inline, as Excel writes them.
function valueXml(
    content: CellContent | null,
    value: Literal | null,
    row: number,
    column: number,
    context: GridContext,
): { t?: string; xml: string } | undefined {
    let formula = content?.f === undefined ? '' : formulaText(content.f, row, column, context.sheetName);
    if (formula.length > MAX_FORMULA_LENGTH) {
        context.lost('formulas-dropped');
        formula = '';
    }
    const f = formula && `<f>${escapeXml(formula)}</f>`;
    if (isError(value)) return { t: 'e', xml: `${f}<v>${escapeXml(value.text)}</v>` };
    if (f) {
        if (typeof value === 'string')
            return { t: 'str', xml: `${f}<v>${escapeXml(cutText(value, context.lost))}</v>` };
        const result = value === null ? undefined : scalarXml(value);
        return { t: result?.t, xml: `${f}${result?.xml ?? ''}` };
    }
    const runs = content?.s && context.strings.runs(content.s);
    if (runs !== undefined) return { t: 's', xml: `<v>${runs}</v>` };
    if (typeof value === 'string') return { t: 's', xml: `<v>${context.strings.text(value)}</v>` };
    return value === null ? undefined : scalarXml(value);
}

// A book holds no infinity or NaN.
function scalarXml(v: number | boolean): { t?: string; xml: string } {
    return typeof v === 'boolean' ? { t: 'b', xml: `<v>${v ? 1 : 0}</v>` } : { xml: `<v>${v}</v>` };
}
