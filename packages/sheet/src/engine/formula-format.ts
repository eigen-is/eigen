// The number format a typed formula gives a General cell, decided as it is typed, as Excel decides it: =TODAY() shows a
// date and a sum of euros shows euros. It is worked out from the formula's text and the formats of the cells it names,
// never from a value, so the writer of typing can put it in the batch that holds the formula. General is the answer
// for a result that shows as a plain number.

import { formatKind } from '@workspace/formula/format';
import type { FormulaNode } from '@workspace/formula/text';
import {
    endsAt,
    GRID_COLUMNS,
    GRID_ROWS,
    NodeKind,
    parseStored,
    RefKind,
    SheetKind,
    Token,
} from '@workspace/formula/text';
import type { Rect } from '@workspace/lib/sheets/ops';
import type { Book, Sheet } from './book/handle';
import { currencyOf, DATE_FORMAT, DATE_TIME_FORMAT, TIME_FORMAT } from './format';

const PLAIN = 'General';

// The formats that say nothing about the number in a cell: none, text, and the one that hides it.
const SILENT = [PLAIN, '@', ';;;'];

// How many spans of one look a range is read for, so a formula over a whole column stays cheap to type.
const MOST_SPANS = 100;

// The cell a formula is typed in, which its references count from.
type Host = { readonly book: Book; readonly sheet: Sheet; readonly row: number; readonly column: number };

type Area = { readonly sheet: Sheet; readonly rect: Rect };

export function formulaFormat(host: Host, stored: string): string {
    const tree = parseStored(stored);
    return 'reason' in tree ? PLAIN : (formatOf(tree, host) ?? PLAIN);
}

// What a part of a formula shows, or undefined for a literal, which has no say. A long sum is a chain down its left
// operands, so that side is read in a loop.
function formatOf(node: FormulaNode, host: Host): string | undefined {
    const chain: FormulaNode[] = [];
    let first = node;
    for (; first.kind === NodeKind.Binary; first = first.children[0]) chain.push(first);
    let format = operandFormat(first, host);
    for (const { op, children } of chain.reverse()) format = binaryFormat(op, format, formatOf(children[1], host));
    return format;
}

function operandFormat(node: FormulaNode, host: Host): string | undefined {
    switch (node.kind) {
        case NodeKind.Number:
        case NodeKind.String:
        case NodeKind.Boolean:
        case NodeKind.Error:
        case NodeKind.Empty:
        case NodeKind.Array:
            return undefined;
        case NodeKind.Ref:
            return areaFormat(areaOf(node, host));
        case NodeKind.Prefix:
        case NodeKind.Paren:
            return formatOf(node.children[0], host);
        case NodeKind.Call:
            return callFormat(node, host);
        default:
            return PLAIN;
    }
}

// Only a currency lives through a product or a quotient: (B2-A2)*24 is a number of hours, not a time.
function binaryFormat(op: number, left = PLAIN, right = PLAIN): string {
    switch (op) {
        case Token.Plus:
        case Token.Minus:
            return sumFormat(op, left, right);
        case Token.Multiply:
            if (currencyOf(left)) return currencyOf(right) ? PLAIN : left;
            return currencyOf(right) ? right : PLAIN;
        case Token.Divide:
            return currencyOf(left) && !currencyOf(right) ? left : PLAIN;
        default:
            return PLAIN;
    }
}

function sumFormat(op: number, left: string, right: string): string {
    const kinds = [formatKind(left), formatKind(right)];
    const days = kinds.filter((kind) => kind === 'date').length;
    const times = kinds.filter((kind) => kind === 'time').length;
    if (days === 2 && op === Token.Minus) return PLAIN;
    if (days === 1 && times === 1) return DATE_TIME_FORMAT;
    if (times === 2 || (kinds[0] === 'time' && op === Token.Minus)) return durationFormat(left, right);
    return left === PLAIN ? right : left;
}

// Times together can pass a day, and a time less another is no time of day, so [h] shows 40 hours, not 16:00.
function durationFormat(...times: string[]): string {
    return times.some((fa) => /s/i.test(fa)) ? '[h]:mm:ss' : '[h]:mm';
}

function callFormat({ text: name, children }: FormulaNode, host: Host): string | undefined {
    const argument = (at: number) => (at < children.length ? formatOf(children[at], host) : undefined);
    switch (name) {
        case 'TODAY':
        case 'DATE':
            return DATE_FORMAT;
        case 'NOW':
            return DATE_TIME_FORMAT;
        case 'TIME':
            return TIME_FORMAT;
        case 'EDATE':
        case 'EOMONTH':
        case 'WORKDAY':
        case 'WORKDAY.INTL': {
            const start = argument(0) ?? PLAIN;
            return formatKind(start) === 'date' ? start : DATE_FORMAT;
        }
        case 'SUM':
            return totalFormat(firstFormat(children, host));
        case 'SUMIF':
            return totalFormat(argument(2) ?? argument(0));
        case 'SUMIFS':
            return totalFormat(argument(0));
        case 'AVERAGE':
        case 'MEDIAN':
        case 'MIN':
        case 'MAX':
            return firstFormat(children, host);
        case 'MAXIFS':
        case 'MINIFS':
        case 'LARGE':
        case 'SMALL':
        case 'ROUND':
        case 'ROUNDUP':
        case 'ROUNDDOWN':
        case 'ABS':
            return argument(0);
        case 'IF':
            return branchFormat(argument(1), argument(2));
        case 'IFERROR':
        case 'IFNA':
            return branchFormat(argument(0), argument(1));
        case 'INDEX':
            return columnFormat(children[0], children[2], host);
        case 'VLOOKUP':
            return columnFormat(children[1], children[2], host);
        case 'XLOOKUP':
            return argument(2);
        case 'NA':
            return undefined;
        default:
            return PLAIN;
    }
}

function firstFormat(nodes: readonly FormulaNode[], host: Host): string {
    for (const node of nodes) {
        const format = formatOf(node, host) ?? PLAIN;
        if (format !== PLAIN) return format;
    }
    return PLAIN;
}

function totalFormat(format = PLAIN): string {
    return formatKind(format) === 'time' ? durationFormat(format) : format;
}

// Either branch may be the result, so both must show the same kind of number, and a plain one shows in no format.
function branchFormat(one: string | undefined, other: string | undefined): string | undefined {
    if (one === undefined || other === undefined) return one ?? other;
    if (other === PLAIN) return PLAIN;
    return formatKind(one) === formatKind(other) && currencyOf(one) === currencyOf(other) ? one : PLAIN;
}

// The format of the column of a table that a lookup reads: the one a literal names, or the only one.
function columnFormat(table: FormulaNode | undefined, column: FormulaNode | undefined, host: Host): string {
    const area = table?.kind === NodeKind.Ref ? areaOf(table, host) : undefined;
    if (!area) return PLAIN;
    const [top, left, bottom, right] = area.rect;
    const only = left === right ? 1 : 0;
    const at = left - 1 + (column?.kind === NodeKind.Number ? column.value : only);
    return at < left || at > right ? PLAIN : areaFormat({ sheet: area.sheet, rect: [top, at, bottom, at] });
}

// The first format in a range, so a header above the numbers hides nothing. A date in the first row alone, such as
// Jan 2026 above amounts, is a header too.
function areaFormat(area: Area | undefined): string {
    if (!area) return PLAIN;
    const [top, , bottom] = area.rect;
    let spans = 0;
    for (const { r1, look } of area.sheet.lookSpans(area.rect)) {
        const header = r1 === top && top < bottom;
        if (look.fa !== undefined && !SILENT.includes(look.fa) && !(header && formatKind(look.fa) === 'date')) {
            return look.fa;
        }
        spans += 1;
        if (spans === MOST_SPANS) break;
    }
    return PLAIN;
}

// The cells a reference names, or undefined when they are off the grid or on a sheet that is not in the book.
function areaOf(node: FormulaNode, { book, sheet: own, row, column }: Host): Area | undefined {
    const other = node.sheetKind === SheetKind.Id ? book.sheet(node.sheet) : undefined;
    const sheet = node.sheetKind === SheetKind.Host ? own : other;
    const rows = { first: 0, second: GRID_ROWS - 1 };
    const columns = { first: 0, second: GRID_COLUMNS - 1 };
    if (!sheet || (node.op !== RefKind.Columns && !endsAt(node, true, row, GRID_ROWS, rows))) return undefined;
    if (node.op !== RefKind.Rows && !endsAt(node, false, column, GRID_COLUMNS, columns)) return undefined;
    return {
        sheet,
        rect: [
            Math.min(rows.first, rows.second),
            Math.min(columns.first, columns.second),
            Math.max(rows.first, rows.second),
            Math.max(columns.first, columns.second),
        ],
    };
}
