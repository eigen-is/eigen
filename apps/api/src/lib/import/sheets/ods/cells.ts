// The rows of an ods sheet as a grid: each cell's value, formula and look, the merges and the rows' heights. A row or a
// cell may repeat to the end of the sheet. One that holds something is charged for every copy before the first is made,
// and an empty one stays a single span however far it reaches.

import { ERROR_LITERALS } from '@workspace/formula/text';
import { ptToPx } from '@workspace/lib/docs/eigendoc';
import { REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';
import type { CellContent, Rect, Scalar, Span } from '@workspace/lib/sheets/ops';
import { ApiError } from '../../../core/errors';
import type { XmlElement } from '../../../core/xml';
import type { Lost } from '../../../document/transform/protocol';
import { odfAttr, odfElements, odfName, odfWork, readCount } from '../../../odf/odf';
import type { OdfStyles } from '../../../odf/styles';
import { readText } from '../../../odf/text';
import { TOO_MANY_CELLS } from '../../messages';
import type { Grid, GridCell, Look, LookSpan, RowLine } from '../grid';
import { firstReaching, mergeList, showsEmpty, spanAt } from '../grid';
import { finiteNumber, holdsResult, isoSerial, textLength, valueLength } from '../values';
import type { ObjectFrame } from './drawing';
import { countCellParts } from './left-out';
import { mergeBorders } from './merge-borders';
import type { OdsLooks, ShownAs } from './styles';
import { isHidden } from './worksheet';

// What parsing a character of a formula takes. Its references count from its cell, so each copy parses it again.
export const FORMULA_CHAR_WORK = 8;

type GridContext = {
    styles: OdfStyles;
    looks: OdsLooks;
    // The columns' own looks, ascending, which a cell without a style of its own or its row's wears.
    columns: readonly [Span, Look][];
    // Called for each place the grid emits with the characters it writes, and with the characters of each value.
    charge(cells: number, text: number): void;
    chargeValue(text: number): void;
    // The stored key of a file's formula at its cell, or none for one that can't be stored. A plain formula is no
    // array formula.
    stored(formula: string, row: number, column: number, plain: boolean): string | undefined;
    // Whether a cell holding this stored key keeps the value it came with, whatever cell is edited.
    fixed(key: string): boolean;
    // The days from Eigen's day 0 to the file's.
    epoch: number;
    // Called once for a frame that holds an object, however often its cell repeats.
    onObject(placed: ObjectFrame): void;
    lost: Lost;
};

export function readGrid(rows: Iterable<XmlElement>, context: GridContext): Grid & { merges: Rect[] } {
    const { looks, charge, lost } = context;
    const cells: GridCell[] = [];
    const lines: [Span, RowLine][] = [];
    const { merges, add: merge } = mergeList(charge);
    const plain = looks.cell(undefined);
    const empties = emptyLooks(context.columns, plain, charge);
    const borders = mergeBorders();
    const columnLook = (column: number) => spanAt(context.columns, column) ?? plain;
    // Per column, the last row an array formula fills.
    const filled = new Map<number, number>();
    let bottom = 0;
    for (const row of rows) {
        const top = bottom;
        bottom = Math.min(
            top + readCount(odfAttr(row, 'table:number-rows-repeated'), REFERENCE_ROW_COUNT),
            REFERENCE_ROW_COUNT,
        );
        if (bottom > top) addLine(lines, [top, bottom - 1], lineOf(row, looks), charge);
        empties.nextRow([top, bottom - 1]);
        const rowStyle = odfAttr(row, 'table:default-cell-style-name');
        const rowLook = rowStyle === undefined ? undefined : looks.cell(rowStyle);
        const covered: [Span, Look | undefined][] = [];
        let right = 0;
        for (const element of odfElements(row)) {
            const name = odfName(element);
            if (name !== 'table:table-cell' && name !== 'table:covered-table-cell') continue;
            const left = right;
            const repeated = readCount(odfAttr(element, 'table:number-columns-repeated'), REFERENCE_COLUMN_COUNT);
            right = Math.min(left + repeated, REFERENCE_COLUMN_COUNT);
            countCellParts(element, lost, (frame) => context.onObject({ frame, row: top, column: left }));
            const read = readCell(element, context);
            const copies = (bottom - top) * (right - left);
            if (copies === 0) {
                // A file may fill up more rows and columns than there are, but not write in them.
                if (read) throw new ApiError(413, TOO_MANY_CELLS);
                continue;
            }
            const style = odfAttr(element, 'table:style-name');
            const stated = style === undefined ? rowLook : looks.cell(style);
            let look = stated;
            for (const rect of mergedRects(element, [top, bottom - 1], [left, right - 1])) {
                merge(rect);
                look = borders.spread(stated ?? columnLook(rect[1]), rect);
            }
            if (name === 'table:covered-table-cell') covered.push([[left, right - 1], look]);
            if (!read) {
                if (look) empties.wear(look, [left, right - 1]);
                continue;
            }
            const { formula, matrix, kind } = read;
            charge(copies * (1 + (matrix?.columns ?? 0)), copies * (textLength(read.cell.v) + (formula?.length ?? 0)));
            context.chargeValue(copies * valueLength(read.cell));
            odfWork.charge((copies - 1) * (formula?.length ?? 0) * FORMULA_CHAR_WORK);
            const isMultiline = typeof read.cell.v === 'string' && read.cell.v.includes('\n');
            for (let r = top; r < bottom; r++)
                for (let c = left; c < right; c++) {
                    for (let at = c; at < c + (matrix?.columns ?? 0); at++) filled.set(at, r + (matrix?.rows ?? 1) - 1);
                    const key = formula === undefined ? undefined : context.stored(formula, r, c, !matrix);
                    if (formula !== undefined && key === undefined) lost('formulas-dropped');
                    const cell = key === undefined ? read.cell : { ...read.cell, f: key };
                    const isFixed = key === undefined ? !matrix && r <= (filled.get(c) ?? -1) : context.fixed(key);
                    if (isFixed && holdsResult(cell)) lost('results-fixed');
                    const own = borders.over(look ?? columnLook(c), r, c);
                    const shown = kind ? looks.showing(own, kind) : own;
                    // A date states its day, and a bare number that shows as one counts from the file's day 0.
                    const days = !kind && own.isDate && typeof cell.v === 'number' ? cell.v + context.epoch : undefined;
                    cells.push({
                        row: r,
                        column: c,
                        look: isMultiline ? looks.wrapped(shown) : shown,
                        cell: days === undefined ? cell : { ...cell, v: days },
                    });
                }
        }
        for (const place of borders.left([top, bottom - 1], (column) => spanAt(covered, column) ?? columnLook(column)))
            cells.push(place);
    }
    return { cells, looks: empties.spans, rows: lines, merges };
}

// The cells each copy of a cell covers with others, where it spans more than itself.
function* mergedRects(element: XmlElement, [top, bottom]: Span, [left, right]: Span): Generator<Rect> {
    const rows = readCount(odfAttr(element, 'table:number-rows-spanned'), REFERENCE_ROW_COUNT);
    const columns = readCount(odfAttr(element, 'table:number-columns-spanned'), REFERENCE_COLUMN_COUNT);
    if (rows === 1 && columns === 1) return;
    for (let row = top; row <= bottom; row += rows)
        for (let column = left; column <= right; column += columns) {
            const last = Math.min(row + rows, REFERENCE_ROW_COUNT) - 1;
            const lastColumn = Math.min(column + columns, REFERENCE_COLUMN_COUNT) - 1;
            if (last > row || lastColumn > column) yield [row, column, last, lastColumn];
        }
}

// Collects the looks of empty cells where they show otherwise than their columns' do. A row like the one above makes
// that one's spans longer.
function emptyLooks(columns: readonly [Span, Look][], plain: Look, charge: GridContext['charge']) {
    const spans: LookSpan[] = [];
    // The columns whose look shows on an empty cell.
    const shown = columns.filter(([, look]) => showsEmpty(look));
    let rows: Span = [0, 0];
    let above = new Map<number, LookSpan>();
    let worn = new Map<number, LookSpan>();
    const isSeen = (look: Look, [first, last]: Span) => {
        if (!showsEmpty(look)) {
            const under = shown[firstReaching(shown, first)];
            return showsEmpty(plain) || (under !== undefined && under[0][0] <= last);
        }
        const under = columns[firstReaching(columns, first)];
        return !(under && under[1] === look && under[0][0] <= first && last <= under[0][1]);
    };
    return {
        spans,
        nextRow: (next: Span) => {
            rows = next;
            above = worn;
            worn = new Map();
        },
        wear: (look: Look, span: Span) => {
            if (!isSeen(look, span)) return;
            let wearing = above.get(span[0]);
            if (wearing?.columns[1] === span[1] && wearing.look === look) wearing.rows = [wearing.rows[0], rows[1]];
            else {
                charge(1, 0);
                wearing = { rows, columns: span, look };
                spans.push(wearing);
            }
            worn.set(span[0], wearing);
        },
    };
}

function lineOf(row: XmlElement, looks: OdsLooks): RowLine {
    const line = looks.row(odfAttr(row, 'table:style-name'));
    // A height that draws no pixel is a row the file draws as none, as the editor draws a hidden one.
    const isNone = line.height !== undefined && Math.round(ptToPx(line.height)) <= 0;
    if (!isNone && !isHidden(row)) return line;
    return { ...(!isNone && line), hidden: true };
}

function addLine(lines: [Span, RowLine][], rows: Span, line: RowLine, charge: GridContext['charge']): void {
    const previous = lines.at(-1);
    if (
        previous?.[0][1] === rows[0] - 1 &&
        previous[1].height === line.height &&
        previous[1].custom === line.custom &&
        previous[1].hidden === line.hidden
    ) {
        previous[0] = [previous[0][0], rows[1]];
        return;
    }
    charge(1, 0);
    lines.push([rows, line]);
}

type ReadCell = {
    cell: CellContent;
    // As the file writes it.
    formula?: string;
    // The size an array formula fills.
    matrix?: { rows: number; columns: number };
    kind?: ShownAs;
};

const ERRORS: ReadonlySet<string> = new Set(ERROR_LITERALS);

// None when it holds no value, text or formula.
function readCell(element: XmlElement, context: GridContext): ReadCell | undefined {
    if (element.children.length === 0 && Object.keys(element.attributes).length === 0) return undefined;
    const written = odfAttr(element, 'table:formula');
    const type = odfAttr(element, 'calcext:value-type') ?? odfAttr(element, 'office:value-type');
    if (written === undefined && type === undefined && element.children.length === 0) return undefined;
    // A constant error is written as a formula of nothing else, as the format has no type for one. Excel gives it 0.
    const constant = written?.slice(written.indexOf('=') + 1);
    if (constant !== undefined && ERRORS.has(constant)) return { cell: { v: constant, e: 1 } };
    if (type === 'error') {
        const text = cellText(element, context) || odfAttr(element, 'office:string-value') || '';
        const cell: CellContent = { v: ERRORS.has(text) ? text : '#VALUE!', e: 1 };
        return { cell, ...(written !== undefined && formulaOf(element, written)) };
    }
    const { value, kind } = typedValue(element, type) ?? {
        value: odfAttr(element, 'office:string-value') ?? cellText(element, context),
    };
    if (written !== undefined) return { cell: { v: value }, kind, ...formulaOf(element, written) };
    return value === '' ? undefined : { cell: { v: value }, kind };
}

function formulaOf(element: XmlElement, formula: string): Pick<ReadCell, 'formula' | 'matrix'> {
    const rows = odfAttr(element, 'table:number-matrix-rows-spanned');
    const columns = odfAttr(element, 'table:number-matrix-columns-spanned');
    if (rows === undefined && columns === undefined) return { formula };
    return {
        formula,
        matrix: {
            rows: readCount(rows, REFERENCE_ROW_COUNT),
            columns: readCount(columns, REFERENCE_COLUMN_COUNT),
        },
    };
}

// The value a type's own attribute gives. None for a text, and for a number, date or time no spreadsheet computes,
// which is the text the cell shows.
function typedValue(element: XmlElement, type: string | undefined): { value: Scalar; kind?: ShownAs } | undefined {
    const given = (value: Scalar | undefined, kind?: ShownAs) => (value === undefined ? undefined : { value, kind });
    switch (type) {
        case 'float':
        case 'currency':
            return given(finiteNumber(odfAttr(element, 'office:value') ?? ''));
        case 'percentage':
            return given(finiteNumber(odfAttr(element, 'office:value') ?? ''), 'percentage');
        case 'date':
            return given(isoSerial(odfAttr(element, 'office:date-value') ?? ''), 'date');
        case 'time':
            return given(durationDays(odfAttr(element, 'office:time-value') ?? ''), 'time');
        case 'boolean':
            return given(odfAttr(element, 'office:boolean-value') === 'true');
        default:
            return undefined;
    }
}

const DURATION = /^(-?)P(?:(\d{1,9})D)?(?:T(?:(\d{1,9})H)?(?:(\d{1,9})M)?(?:(\d{1,9}(?:\.\d+)?)S)?)?$/;

function durationDays(text: string): number | undefined {
    const match = DURATION.exec(text);
    if (!match) return undefined;
    const [, sign, days = '0', hours = '0', minutes = '0', seconds = '0'] = match;
    const size = Number(days) + (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) / 86_400;
    return sign ? -size : size;
}

// The paragraphs of a cell, a line each.
function cellText(element: XmlElement, { styles }: GridContext): string {
    const lines = odfElements(element)
        .filter((child) => odfName(child) === 'text:p')
        .map((paragraph) =>
            readText(paragraph, styles, 'kept')
                .map((piece) => (piece.kind === 'text' ? piece.text : piece.kind === 'break' ? '\n' : ''))
                .join(''),
        );
    return lines.join('\n');
}
