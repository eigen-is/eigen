// The rows of an ods sheet as a grid: what each cell holds and wears, the merges, the rows' heights and the cells its
// rules are on. A row or a cell may repeat to the end of the sheet. One that holds something is charged for every copy
// before the first is made, and an empty one stays a single span however far it reaches.

import { ptToPx } from '@workspace/lib/docs/eigendoc';
import { REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';
import type { Rect, Span } from '@workspace/lib/sheets/ops';
import { ApiError } from '../../../core/errors';
import type { XmlElement } from '../../../core/xml';
import { odfAttr, odfElements, odfName, odfWork, readCount } from '../../../odf/odf';
import { TOO_MANY_CELLS } from '../../messages';
import type { OutputBudget } from '../book';
import type { Grid, GridCell, Look, LookSpan, RowLine } from '../grid';
import { firstReaching, mergeList, showsEmpty, spanAt } from '../grid';
import { holdsResult, textLength, valueLength } from '../values';
import type { ObjectFrame } from './drawing';
import { readFrames } from './drawing';
import { mergeBorders } from './merge-borders';
import type { WornRules } from './rules';
import type { OdsLooks } from './styles';
import type { ValueContext } from './values';
import { readCell, runsOf } from './values';
import { isHidden } from './worksheet';
import { wornSpans } from './worn';

// What parsing a character of a formula takes. Its references count from its cell, so each copy parses it again.
export const FORMULA_CHAR_WORK = 8;
// What handing on the look of a run of columns takes, which every row does again.
const COLUMN_LOOK_WORK = 3;

type GridContext = ValueContext & {
    looks: OdsLooks;
    // The columns' own looks, ascending, which a cell without a style of its own or its row's wears.
    columns: readonly [Span, Look][];
    // The looks that hold conditional formats, none in a sheet that lists its formats.
    maps: OdsLooks['maps'];
    // Whether the file has validations for its cells to name.
    isValidated: boolean;
    // Called for each place the grid emits with the characters it writes, and with the characters of each value.
    charge: OutputBudget['charge'];
    chargeValue(text: number): void;
    // The stored key of a file's formula at its cell, or none for one that can't be stored. A plain formula is no
    // array formula.
    stored(formula: string, row: number, column: number, plain: boolean): string | undefined;
    // Whether a cell holding this stored key keeps the value it came with, whatever cell is edited.
    fixed(key: string): boolean;
    // The days from Eigen's day 0 to the file's.
    epoch: number;
    // Called once for a frame that holds an object or a picture, however often its cell repeats.
    onObject(placed: ObjectFrame): void;
};

export function readGrid(
    rows: Iterable<XmlElement>,
    context: GridContext,
): Grid & { merges: Rect[]; rules: WornRules } {
    const { looks, charge, lost } = context;
    const cells: GridCell[] = [];
    const lines: [Span, RowLine][] = [];
    const { merges, add: merge } = mergeList(charge);
    const plain = looks.cell(undefined);
    const empties = emptyLooks(context.columns, plain, charge);
    const borders = mergeBorders();
    const rules = wornRules(context);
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
        rules.nextRow([top, bottom - 1]);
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
            readFrames(element, context, (frame) => context.onObject({ frame, row: top, column: left }));
            const read = readCell(element, context);
            const copies = (bottom - top) * (right - left);
            if (copies === 0) {
                // A file may fill up more rows and columns than there are, but not write in them.
                if (read) throw new ApiError(413, TOO_MANY_CELLS);
                continue;
            }
            const style = odfAttr(element, 'table:style-name');
            const stated = style === undefined ? rowLook : looks.cell(style);
            rules.wear(element, stated, [left, right - 1]);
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
            const { formula, matrix, kind, parts } = read;
            const text = textLength(read.cell.v) + (formula?.length ?? 0) + textLength(read.href);
            charge(copies * (1 + (matrix?.columns ?? 0) + (parts?.length ?? 0)), copies * text);
            context.chargeValue(copies * valueLength(read.cell));
            odfWork.charge((copies - 1) * (formula?.length ?? 0) * FORMULA_CHAR_WORK);
            const isMultiline = typeof read.cell.v === 'string' && read.cell.v.includes('\n');
            for (let r = top; r < bottom; r++)
                for (let c = left; c < right; c++) {
                    for (let at = c; at < c + (matrix?.columns ?? 0); at++) filled.set(at, r + (matrix?.rows ?? 1) - 1);
                    const key = formula === undefined ? undefined : context.stored(formula, r, c, !matrix);
                    if (formula !== undefined && key === undefined) lost('formulas-dropped');
                    const own = borders.over(look ?? columnLook(c), r, c);
                    const runs = parts && runsOf(parts, own.attrs, context.styles);
                    const cell = runs
                        ? { s: runs, ...(read.cell.link && { link: read.cell.link }) }
                        : key === undefined
                          ? read.cell
                          : { ...read.cell, f: key };
                    const isFixed = key === undefined ? !matrix && r <= (filled.get(c) ?? -1) : context.fixed(key);
                    if (isFixed && holdsResult(cell)) lost('results-fixed');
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
    return { cells, looks: empties.spans(), rows: lines, merges, rules: rules.close() };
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

// Collects the looks of empty cells where they show otherwise than their columns' do.
function emptyLooks(columns: readonly [Span, Look][], plain: Look, charge: GridContext['charge']) {
    const { nextRow, wear, close } = wornSpans<Look>(charge);
    // The columns whose look shows on an empty cell.
    const shown = columns.filter(([, look]) => showsEmpty(look));
    const isSeen = (look: Look, [first, last]: Span) => {
        if (!showsEmpty(look)) {
            const under = shown[firstReaching(shown, first)];
            return showsEmpty(plain) || (under !== undefined && under[0][0] <= last);
        }
        const under = columns[firstReaching(columns, first)];
        return !(under && under[1] === look && under[0][0] <= first && last <= under[0][1]);
    };
    return {
        nextRow,
        wear: (look: Look, span: Span) => {
            if (isSeen(look, span)) wear(look, span);
        },
        spans: (): LookSpan[] => close().map(({ rows, columns, worn }) => ({ rows, columns, look: worn })),
    };
}

// Collects the cells that name a validation and the ones whose look holds conditional formats.
function wornRules({ columns, maps, isValidated, charge }: GridContext) {
    const validations = wornSpans<string>(charge);
    const mapped = wornSpans<Look>(charge);
    return {
        nextRow: (rows: Span) => {
            validations.nextRow(rows);
            mapped.nextRow(rows);
        },
        wear: (element: XmlElement, look: Look | undefined, span: Span) => {
            const validation = isValidated ? odfAttr(element, 'table:content-validation-name') : undefined;
            if (validation) validations.wear(validation, span);
            if (maps.size === 0) return;
            if (look) {
                if (maps.has(look)) mapped.wear(look, span);
                return;
            }
            const [first, last] = span;
            for (let at = firstReaching(columns, first); at < columns.length && columns[at][0][0] <= last; at++) {
                const [[from, to], under] = columns[at];
                odfWork.charge(COLUMN_LOOK_WORK);
                if (maps.has(under)) mapped.wear(under, [Math.max(from, first), Math.min(to, last)]);
            }
        },
        close: (): WornRules => ({ validations: validations.close(), mapped: mapped.close() }),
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
