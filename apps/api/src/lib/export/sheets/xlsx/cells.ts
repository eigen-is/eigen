// A worksheet's grid as <sheetData>'s rows, handed over a batch at a time so a sheet of millions of cells is never one
// string: each cell's value, type, formula and look, and each row's height, hidden flag and style. A formula that may
// return an array is marked as Excel 365 marks one. The cells that hold a value are listed once in row order and walked
// beside the rows' lines and the rows lookLayout writes, never the rows or columns between.

import { FUNCTIONS } from '@workspace/formula';
import { isError } from '@workspace/formula/format';
import { isLegacy, parseStored, printXlsx, quoteSheetName, xlsxTree } from '@workspace/formula/text';
import { pxToPt } from '@workspace/lib/docs/eigendoc';
import { cellFontSize, columnIndexToLabel, REFERENCE_COLUMN_COUNT, sheetDefaultRowHeight } from '@workspace/lib/sheets';
import type { CellAttrs, CellContent, LineAttrs, Rect } from '@workspace/lib/sheets/ops';
import { escapeXml } from '@workspace/lib/xml';
import type { Literal, Sheet } from '@workspace/sheet/engine';
import { rangeToA1, toA1, unquoteSheetName, wrapsText } from '@workspace/sheet/engine';
import type { Lost } from '../../../document/transform/protocol';
import { SML_NS } from '../../../ooxml/ooxml';
import { DEFAULT_FONT_SIZE_PT, MAX_FORMULA_LENGTH } from '../../../ooxml/spreadsheetml';
import { MAX_ZIP_BYTES, zipNeedsZip64 } from '../../../ooxml/zip';
import { firstAtOrPast, trackLength } from '../cell-style';
import type { LookColumns, LookRows } from './looks';
import { lookLayout } from './looks';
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
    // The columns' styles, which the sheet's <cols> carry.
    columns: readonly LookColumns[];
    rows(): Generator<string>;
};

type Look = Readonly<CellAttrs>;

const NO_LINE: Readonly<LineAttrs> = {};

// A rectangle as the A1 range of its corners.
export function rectToA1([top, left, bottom, right]: Rect, absolute = false): string {
    return rangeToA1({ row: [top, bottom], column: [left, right] }, absolute);
}

// The fewest bytes a cell is written in, `<c r="A1"/>`: a part with more cells than the zip's limit over this can't be
// zipped, so the grid refuses it before it writes a row.
const MIN_CELL_BYTES = '<c r="A1"/>'.length;

const NO_LOOKS: LookRows = { first: Number.POSITIVE_INFINITY, last: Number.POSITIVE_INFINITY, cells: [] };

export function sheetGrid(sheet: Sheet, context: GridContext): Grid {
    // The cells that hold a value or a formula, each once as row * REFERENCE_COLUMN_COUNT + column, ascending.
    const keys: number[] = [];
    for (const { r, c } of sheet.values()) keys.push(r * REFERENCE_COLUMN_COUNT + c);
    const values = Float64Array.from(keys).sort();
    const layout = lookLayout(sheet);
    const rowOf = (key: number) => Math.floor(key / REFERENCE_COLUMN_COUNT);
    let [top, left, bottom, right] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, -1, -1];
    for (const key of values) {
        left = Math.min(left, key % REFERENCE_COLUMN_COUNT);
        right = Math.max(right, key % REFERENCE_COLUMN_COUNT);
    }
    if (values.length > 0) [top, bottom] = [rowOf(values[0]), rowOf(values[values.length - 1])];
    // The layout is walked here for the area and the count of cells it writes, then again as the rows are written:
    // holding its rows instead would hold a forged sheet's.
    let lookCells = 0;
    for (const { first, last, cells } of layout.rows()) {
        if (cells.length === 0) continue;
        for (const run of cells) lookCells += (run.last - run.first + 1) * (last - first + 1);
        if (lookCells * MIN_CELL_BYTES >= MAX_ZIP_BYTES) throw zipNeedsZip64();
        [top, bottom] = [Math.min(top, first), Math.max(bottom, last)];
        [left, right] = [Math.min(left, cells[0].first), Math.max(right, cells[cells.length - 1].last)];
    }
    const dimension = bottom < 0 ? 'A1' : rectToA1([top, left, bottom, right]);

    const labels: string[] = [];
    const reference = (r: number, c: number) => `${(labels[c] ??= columnIndexToLabel(c))}${r + 1}`;
    const columnStyle = (c: number) => {
        const { columns } = layout;
        const at = firstAtOrPast(columns, ({ last }) => last, c);
        return at < columns.length && columns[at].first <= c ? context.styles.xf(columns[at].look) : 0;
    };
    // A merge's other cells keep their values, as Excel keeps them for the formulas that read them. ECMA reads a cell
    // without `s` as style 0, as Excel and our import do, LibreOffice as its row's or column's, so s="0" goes only where
    // both are 0.
    const cellXml = (
        r: number,
        c: number,
        look: Look,
        content: CellContent | null,
        value: Literal | null,
        rowStyle: number | undefined,
    ): string => {
        const s = context.styles.xf(look);
        const written = valueXml(content, value, r, c, context);
        const styled = s !== 0 || (rowStyle ?? columnStyle(c)) !== 0;
        const attributes = `${styled ? ` s="${s}"` : ''}${written?.t ? ` t="${written.t}"` : ''}${written?.dynamic ? ' cm="1"' : ''}`;
        return written?.xml
            ? `<c r="${reference(r, c)}"${attributes}>${written.xml}</c>`
            : `<c r="${reference(r, c)}"${attributes}/>`;
    };
    // Whether Excel and LibreOffice would fit a row that isn't custom to this cell on open: it wraps text it shows, as
    // the editor's own auto-grow asks, or its font or one of its runs' is larger than Excel's default.
    const refitsOnOpen = (r: number, c: number, look: Look, content: CellContent | null, value: Literal | null) => {
        if (wrapsText(look.tb, value) && sheet.display(r, c) !== '') return true;
        return largeFont(look) || (content?.s?.some((run) => cellFontSize(run.fs) > DEFAULT_FONT_SIZE_PT) ?? false);
    };
    // The editor draws a row without a height of its own at the default. Excel and LibreOffice fit a row that isn't
    // custom to its content on open, so a row whose content they would grow, or a custom one, is written custom at the
    // default.
    const defaultHeight = sheetDefaultRowHeight(sheet.fields);
    const rowAttributes = (
        { size, custom, hidden }: Readonly<LineAttrs>,
        style: number | undefined,
        refits: boolean,
    ) => {
        const px = trackLength(size) ?? (refits || custom ? defaultHeight : 0);
        const s = style === undefined ? '' : ` s="${style}" customFormat="1"`;
        return `${s}${px ? ` ht="${pxToPt(px)}" customHeight="1"` : ''}${hidden ? ' hidden="1"' : ''}`;
    };
    const lines = sheet.lines('rows');

    function* rows(): Generator<string> {
        const looks = layout.rows();
        let batch = '';
        let nextCell = 0;
        let nextLine = 0;
        let pending = looks.next().value ?? NO_LOOKS;
        // The first row of the current run of lines not yet written.
        let lineRow = lines.length > 0 ? lines[0][0][0] : Number.POSITIVE_INFINITY;
        for (;;) {
            const valueRow = nextCell < values.length ? rowOf(values[nextCell]) : Number.POSITIVE_INFINITY;
            const r = Math.min(valueRow, lineRow, pending.first);
            if (r === Number.POSITIVE_INFINITY) break;
            let line = NO_LINE;
            if (r === lineRow) {
                const [[, last], attrs] = lines[nextLine];
                line = attrs;
                if (r < last) lineRow = r + 1;
                else lineRow = ++nextLine < lines.length ? lines[nextLine][0][0] : Number.POSITIVE_INFINITY;
            }
            const inLooks = r === pending.first;
            const { style, cells } = inLooks ? pending : NO_LOOKS;
            const s = style && context.styles.xf(style);
            let content = '';
            let refits = style !== undefined && largeFont(style);
            // The cells written for their look alone, in the columns from `at` up to `end`, which a value holds.
            let at = 0;
            let span = 0;
            const looksBefore = (end: number) => {
                for (; span < cells.length && cells[span].first < end; span += 1) {
                    const { first, last, look } = cells[span];
                    if (largeFont(look)) refits = true;
                    for (let c = Math.max(first, at); c <= Math.min(last, end - 1); c += 1) {
                        content += cellXml(r, c, look, null, null, s);
                    }
                    if (last >= end) break;
                }
                at = end + 1;
            };
            const end = (r + 1) * REFERENCE_COLUMN_COUNT;
            for (; nextCell < values.length && values[nextCell] < end; nextCell += 1) {
                const c = values[nextCell] - r * REFERENCE_COLUMN_COUNT;
                looksBefore(c);
                const look = sheet.look(r, c);
                const held = sheet.content(r, c);
                const value = sheet.value(r, c);
                if (!refits) refits = refitsOnOpen(r, c, look, held, value);
                content += cellXml(r, c, look, held, value, s);
            }
            looksBefore(REFERENCE_COLUMN_COUNT);
            if (inLooks) {
                pending =
                    pending.first < pending.last
                        ? { ...pending, first: pending.first + 1 }
                        : (looks.next().value ?? NO_LOOKS);
            }
            const attributes = rowAttributes(line, s, refits);
            if (content || attributes) batch += `<row r="${r + 1}"${attributes}>${content}</row>`;
            if (batch.length >= BATCH_CHARS) {
                yield batch;
                batch = '';
            }
        }
        if (batch) yield batch;
    }

    return { dimension, columns: layout.columns, rows };
}

function largeFont(look: Look): boolean {
    return cellFontSize(look.fs) > DEFAULT_FONT_SIZE_PT;
}

// A range's text, such as a list's source or a link's, with its sheet named as the workbook writes it, quoted where
// Excel would misread it bare. A text that names no sheet, or one no sheet has, stays as it is.
export function respelled(
    address: string,
    { sheetName, findSheet }: Pick<GridContext, 'sheetName' | 'findSheet'>,
): string {
    const { prefix, quoted, ref } = splitAtSheet(address);
    if (prefix === undefined) return address;
    const name = unquoteSheetName(prefix);
    const found = findSheet(name);
    const written = found && sheetName(found.id);
    if (written === undefined || (written === name && (quoted || quoteSheetName(name) === prefix))) return address;
    return `${quoteSheetName(written)}!${ref}`;
}

// A range's text split at its sheet's prefix, quoted or bare. A text with no prefix names no sheet.
export function splitAtSheet(address: string): { prefix?: string; quoted: boolean; ref: string } {
    const quoted = address.match(/^('(?:[^']|'')*')!(.+)$/);
    if (quoted) return { prefix: quoted[1], quoted: true, ref: quoted[2] };
    const bang = address.lastIndexOf('!');
    if (bang < 0) return { quoted: false, ref: address };
    return { prefix: address.slice(0, bang), quoted: false, ref: address.slice(bang + 1) };
}

// A stored key as Excel reads it at a cell, in the file's spellings, such as its future functions marked, and whether
// Excel writes it as a dynamic array formula: one isLegacy calls dynamic. Text that never parsed is written plain, as
// it was typed.
export function formulaText(
    stored: string,
    row: number,
    column: number,
    sheetName: GridContext['sheetName'],
): { text: string; dynamic: boolean } {
    const tree = parseStored(stored);
    if ('reason' in tree) return { text: stored.slice(2), dynamic: false };
    const legacy = isLegacy(tree, FUNCTIONS);
    return { text: printXlsx(xlsxTree(tree, FUNCTIONS, legacy), row, column, sheetName), dynamic: !legacy };
}

// Whether a sheet holds a dynamic array formula, whose cell points at the workbook's cell metadata part. The parts are
// declared before a sheet is written, so this walk comes first and stops at the first.
export function holdsDynamic(sheet: Sheet): boolean {
    // Equal keys are one shape, so each is parsed once: a corpus book of 71,145 formulas walks in 12 ms, not 194.
    const seen = new Set<string>();
    for (const { r, c } of sheet.values()) {
        if (!sheet.hasFormula(r, c)) continue;
        const stored = sheet.content(r, c)?.f;
        if (stored === undefined || seen.has(stored)) continue;
        seen.add(stored);
        const tree = parseStored(stored);
        if (!('reason' in tree) && !isLegacy(tree, FUNCTIONS)) return true;
    }
    return false;
}

// The cell metadata part as Excel writes it: one record, the dynamic-array property, which every cm="1" points at.
export const CELL_METADATA_XML = [
    `<metadata xmlns="${SML_NS}" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray">`,
    '<metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/></metadataTypes>',
    '<futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata>',
    '<cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata></metadata>',
].join('');

// A formula with its cached result, else the value: a number, a boolean, an error or text. Text a cell shows is a
// shared string, a formula's result inline, as Excel writes them. The engine has no spill, so a dynamic array
// formula's range is its own cell.
function valueXml(
    content: CellContent | null,
    value: Literal | null,
    row: number,
    column: number,
    context: GridContext,
): { t?: string; xml: string; dynamic?: boolean } | undefined {
    let formula = content?.f === undefined ? undefined : formulaText(content.f, row, column, context.sheetName);
    if (formula && formula.text.length > MAX_FORMULA_LENGTH) {
        context.lost('formulas-dropped');
        formula = undefined;
    }
    const dynamic = formula?.dynamic;
    const f = formula?.text
        ? `<f${dynamic ? ` t="array" ref="${toA1(row, column)}"` : ''}>${escapeXml(formula.text)}</f>`
        : '';
    if (isError(value)) return { t: 'e', xml: `${f}<v>${escapeXml(value.text)}</v>`, dynamic };
    if (f) {
        if (typeof value === 'string')
            return { t: 'str', xml: `${f}<v>${escapeXml(cutText(value, context.lost))}</v>`, dynamic };
        const result = value === null ? undefined : scalarXml(value);
        return { t: result?.t, xml: `${f}${result?.xml ?? ''}`, dynamic };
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
