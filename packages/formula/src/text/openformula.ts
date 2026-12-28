// The OpenFormula dialect of an OpenDocument sheet, such as of:=SUM([.A1:.B2];[$Data.C3]), beside the xlsx one. Reading
// rewrites the text to the A1 text of the same formula, as every suite mixes Excel's spellings in, and the reader then
// puts in the ranges of its names and hands it to parseXlsx. Writing prints a tree as xlsxTree spelled it, or answers
// null for a formula LibreOffice would show as #NAME?, which a file then holds as its value alone. One name can mean
// two functions: FDIST here is Excel's F.DIST, and CEILING its CEILING.MATH.

import { EXCEL_FUTURE_FUNCTIONS, isExcelName } from '../functions/excel-names';
import { NA } from '../values/errors';
import { ERROR_LITERALS, SYMBOLS, Token } from './lexer';
import type { RangeText, SheetFinder } from './parser';
import { parseRangeText } from './parser';
import type { SheetNames } from './printer';
import { cornersAt, numberText } from './printer';
import { inQuotes } from './sheet-name';
import type { FormulaNode } from './tree';
import { NodeKind, RefKind, SheetKind } from './tree';

const EXCEL_PREFIX = 'COM.MICROSOFT.';
// The marks on a function that has Excel's name: the prefix every suite writes, and the xlsx ones Google leaves on.
const EXCEL_MARKS = /^(?:COM\.MICROSOFT\.|_XLFN\.(?:_XLWS\.)?)/;
// The functions OpenDocument has under another name, theirs by Excel's.
const RENAMED: ReadonlyMap<string, string> = new Map([
    ['CHIDIST', 'LEGACY.CHIDIST'],
    ['CHIINV', 'LEGACY.CHIINV'],
    ['CHISQ.DIST', 'CHISQDIST'],
    ['CHISQ.INV', 'CHISQINV'],
    ['CHITEST', 'LEGACY.CHITEST'],
    ['F.DIST', 'FDIST'],
    ['F.INV', 'FINV'],
    ['FDIST', 'LEGACY.FDIST'],
    ['FINV', 'LEGACY.FINV'],
    ['FORMULATEXT', 'FORMULA'],
    ['NORMSDIST', 'LEGACY.NORMSDIST'],
    ['NORMSINV', 'LEGACY.NORMSINV'],
    ['SKEW.P', 'SKEWP'],
    ['TDIST', 'LEGACY.TDIST'],
]);
// Excel's by theirs. A bare CEILING rounds a negative number as CEILING.MATH does; ours carries the prefix.
const EXCEL_NAMES: ReadonlyMap<string, string> = new Map([
    ...[...RENAMED].map(([excel, theirs]): [string, string] => [theirs, excel]),
    ['CEILING', 'CEILING.MATH'],
    ['FLOOR', 'FLOOR.MATH'],
]);
// The functions Excel 2010 gave a second name, under the first, which a file holds: Excel answers #NAME? to its own
// COM.MICROSOFT.STDEV.S. One whose arguments changed as well, such as NORM.S.DIST, is not here.
const OLDER_NAMES: ReadonlyMap<string, string> = new Map([
    ['BETA.INV', 'BETAINV'],
    ['BINOM.DIST', 'BINOMDIST'],
    ['BINOM.INV', 'CRITBINOM'],
    ['CHISQ.DIST.RT', 'CHIDIST'],
    ['CHISQ.INV.RT', 'CHIINV'],
    ['CHISQ.TEST', 'CHITEST'],
    ['CONFIDENCE.NORM', 'CONFIDENCE'],
    ['COVARIANCE.P', 'COVAR'],
    ['EXPON.DIST', 'EXPONDIST'],
    ['F.DIST.RT', 'FDIST'],
    ['F.INV.RT', 'FINV'],
    ['F.TEST', 'FTEST'],
    ['FORECAST.LINEAR', 'FORECAST'],
    ['GAMMA.DIST', 'GAMMADIST'],
    ['GAMMA.INV', 'GAMMAINV'],
    ['GAMMALN.PRECISE', 'GAMMALN'],
    ['LOGNORM.INV', 'LOGINV'],
    ['MODE.SNGL', 'MODE'],
    ['NORM.DIST', 'NORMDIST'],
    ['NORM.INV', 'NORMINV'],
    ['NORM.S.INV', 'NORMSINV'],
    ['PERCENTILE.INC', 'PERCENTILE'],
    ['PERCENTRANK.INC', 'PERCENTRANK'],
    ['POISSON.DIST', 'POISSON'],
    ['QUARTILE.INC', 'QUARTILE'],
    ['RANK.EQ', 'RANK'],
    ['STDEV.P', 'STDEVP'],
    ['STDEV.S', 'STDEV'],
    ['T.INV.2T', 'TINV'],
    ['T.TEST', 'TTEST'],
    ['VAR.P', 'VARP'],
    ['VAR.S', 'VAR'],
    ['WEIBULL.DIST', 'WEIBULL'],
    ['Z.TEST', 'ZTEST'],
]);
// The functions of Excel 2007 a file spells with the prefix, and the later ones it spells without.
const PREFIXED: ReadonlySet<string> = new Set(['BAHTTEXT', 'CEILING', 'FLOOR', 'ISO.CEILING']);
const BARE: ReadonlySet<string> = new Set([
    ...['ACOT', 'ACOTH', 'ARABIC', 'BASE', 'BINOM.DIST.RANGE', 'BITAND', 'BITLSHIFT', 'BITOR', 'BITRSHIFT', 'BITXOR'],
    ...['COMBINA', 'COT', 'COTH', 'CSC', 'CSCH', 'DAYS', 'DECIMAL', 'GAMMA', 'GAUSS', 'IFNA', 'IMCOSH', 'IMCOT'],
    ...['IMCSC', 'IMCSCH', 'IMSEC', 'IMSECH', 'IMSINH', 'IMTAN', 'ISFORMULA', 'ISOWEEKNUM', 'MUNIT', 'NUMBERVALUE'],
    ...['PDURATION', 'PERMUTATIONA', 'PHI', 'RRI', 'SEC', 'SECH', 'SHEET', 'SHEETS', 'UNICHAR', 'UNICODE', 'XOR'],
]);
// Excel's functions that LibreOffice 26.8 knows under no name.
const UNREADABLE: ReadonlySet<string> = new Set([
    ...['ANCHORARRAY', 'ARRAYTOTEXT', 'BYCOL', 'BYROW', 'CALL', 'CUBEKPIMEMBER', 'CUBEMEMBER', 'CUBEMEMBERPROPERTY'],
    ...['CUBERANKEDMEMBER', 'CUBESET', 'CUBESETCOUNT', 'CUBEVALUE', 'DBCS', 'DETECTLANGUAGE', 'GROUPBY', 'IMAGE'],
    ...['ISOMITTED', 'LAMBDA', 'MAKEARRAY', 'MAP', 'PERCENTOF', 'PHONETIC', 'PIVOTBY', 'QUERYSTRING', 'REDUCE'],
    ...['REGEXEXTRACT', 'REGEXREPLACE', 'REGEXTEST', 'REGISTER.ID', 'RTD', 'SCAN', 'SINGLE', 'STOCKHISTORY'],
    ...['TRANSLATE', 'TRIMRANGE', 'VALUETOTEXT'],
]);
// A function of a suite's own, such as ORG.LIBREOFFICE.EASTERSUNDAY.
const SUITE_FUNCTION = /^(?:ORG|COM)\./;
const PARAMETER = /^_xlpm\./i;

const FORMULA = /^(?:(\w+):)?=?=?(.*)$/s;
const EXCEL_GRAMMAR = 'msoxl';
// A boolean, a function's name, a reference in brackets and the sheet before a name are told apart by their group. A
// doubled quote ends one quoted part and opens the next: a second way to read it would double the time of a bracket that
// never ends with every pair.
const PIECE =
    /"(?:[^"]|"")*"|(TRUE|FALSE)\(\)|([\p{L}_][\p{L}\p{N}_.]*)(?=\s*\()|\[((?:'[^']*'|[^[\]'])*)\]|\$?('(?:[^']|'')*')|\$\$|#[\w/]+[!?]?|[\p{L}_][\p{L}\p{N}_.]*|\s+|./gisu;
// One side of a reference in brackets: its sheet, bare or in quotes, a dot, and what it names there.
const SIDE = "(?:\\$?('(?:[^']|'')*'|[^'.:#$]+)?\\.)?([^.:'#]+)";
const REFERENCE = new RegExp(`^${SIDE}(?::${SIDE})?$`, 'u');
const QUOTED = /'(?:[^']|'')*'/g;

// The formula of a table:formula as an xlsx writes it, or null when it names a cell in a way no A1 text does, such as in
// another file.
export function openFormulaText(text: string): string | null {
    const [, prefix, body] = FORMULA.exec(text) ?? ['', '', text];
    return prefix === EXCEL_GRAMMAR ? body : a1Text(body);
}

// The cells an address outside a formula names, such as $'My Sheet'.A1:.B2, as parseRangeText reads A1 text.
export function parseOpenRange(address: string, findSheet: SheetFinder): RangeText | null {
    const a1 = a1Reference(address);
    return a1 === null ? null : parseRangeText(a1, findSheet);
}

// The table:formula of a tree in the spellings of an xlsx, or null when it holds what LibreOffice does not read: a
// function it lacks, a name, a table, another workbook or an error of the newer Excels.
export function printOpenFormula(
    tree: FormulaNode,
    hostRow: number,
    hostColumn: number,
    sheetName: SheetNames,
): string | null {
    const text = print(tree, hostRow, hostColumn, sheetName);
    return text === null ? null : `of:=${text}`;
}

// The brackets a piece stands in, the text's own among them: where their current part starts, whether a union in that
// part needs brackets of its own, as SUM((A1,B1)) does, and whether they hold an array.
type Frame = { from: number; readonly fence: boolean; readonly array: boolean; union: boolean };

function a1Text(text: string): string | null {
    const pieces: string[] = [];
    const frames: Frame[] = [];
    let frame: Frame = { from: 0, fence: true, array: false, union: false };
    const endPart = () => {
        if (frame.union && frame.fence) {
            pieces[frame.from] = `(${pieces[frame.from]}`;
            pieces.push(')');
        }
        frame.union = false;
    };
    // Whether a ( after the piece before it calls something.
    let calls = false;
    for (const [piece, boolean, name, reference, sheet] of text.matchAll(PIECE)) {
        const called: boolean = calls;
        calls = name !== undefined || piece === ')' || (called && piece.trim() === '');
        if (boolean !== undefined) pieces.push(boolean);
        else if (name !== undefined) pieces.push(excelName(name));
        else if (reference !== undefined) {
            const label = a1Reference(reference);
            if (label === null) return null;
            pieces.push(label);
        } else if (sheet !== undefined) pieces.push(sheet);
        // A sheet's own name is 'Sheet'.name in LibreOffice's files and 'Sheet'.$$name in Excel's, which marks each name.
        else if (piece === '.' && pieces.at(-1)?.endsWith("'")) pieces.push('!');
        else if (piece === '$$') continue;
        else if (piece === '(' || piece === '{') {
            pieces.push(piece);
            frames.push(frame);
            frame = { from: pieces.length, fence: called, array: piece === '{', union: false };
        } else if (piece === ')' || piece === '}') {
            endPart();
            const outer = frames.pop();
            if (outer === undefined) return null;
            frame = outer;
            pieces.push(piece);
        } else if (piece === ';' || (piece === '|' && frame.array)) {
            endPart();
            pieces.push(piece === ';' ? ',' : ';');
            frame.from = pieces.length;
        } else if (piece === '~') {
            frame.union = true;
            pieces.push(',');
        } else pieces.push(piece === '!' ? ' ' : piece);
    }
    endPart();
    return frames.length > 0 ? null : pieces.join('');
}

function excelName(name: string): string {
    const upper = name.toUpperCase();
    const bare = upper.replace(EXCEL_MARKS, '');
    return bare === upper ? (EXCEL_NAMES.get(upper) ?? upper) : bare;
}

function a1Reference(text: string): string | null {
    if (text.replace(QUOTED, '').includes('#REF!')) return '#REF!';
    const match = REFERENCE.exec(text);
    if (!match) return null;
    const [, first, start, second, end] = match;
    const cells = end === undefined ? start : `${start}:${end}`;
    if (first === undefined) return cells;
    const sheet = unquoted(first);
    const last = second === undefined ? sheet : unquoted(second);
    if (last === sheet) return `${inQuotes(sheet)}!${cells}`;
    // One cell on a run of sheets names the cell twice here, and once in A1 text.
    return `${inQuotes(`${sheet}:${last}`)}!${start === end ? start : cells}`;
}

function unquoted(sheet: string): string {
    return sheet.startsWith("'") ? sheet.slice(1, -1).replaceAll("''", "'") : sheet;
}

function print(node: FormulaNode, row: number, column: number, sheetName: SheetNames): string | null {
    const { children, space } = node;
    switch (node.kind) {
        case NodeKind.Number:
            return space + numberText(node.value);
        case NodeKind.String:
            return `${space}"${node.text.replaceAll('"', '""')}"`;
        case NodeKind.Boolean:
            return `${space}${booleanName(node)}()`;
        case NodeKind.Empty:
            return '';
        case NodeKind.Error:
            return node.value > NA.code ? null : space + ERROR_LITERALS[node.value - 1];
        case NodeKind.Name:
            return node.sheetKind === SheetKind.Host && PARAMETER.test(node.text) ? space + node.text : null;
        case NodeKind.Table:
        case NodeKind.Invoke:
            return null;
        case NodeKind.Ref: {
            const text = reference(node, row, column, sheetName);
            return text === null ? null : space + text;
        }
        case NodeKind.Call: {
            const name = odfName(node.text.toUpperCase().replace(EXCEL_MARKS, ''));
            if (name === null) return null;
            const parts = children.map((child) => print(child, row, column, sheetName));
            return parts.includes(null) ? null : `${space}${name}(${parts.join(';')}${node.spaceEnd})`;
        }
        case NodeKind.Prefix: {
            const operand = print(children[0], row, column, sheetName);
            return operand === null ? null : space + SYMBOLS[node.op] + operand;
        }
        case NodeKind.Postfix: {
            const operand = print(children[0], row, column, sheetName);
            return operand === null ? null : operand + space + SYMBOLS[node.op];
        }
        case NodeKind.Binary: {
            // A sum of thousands of terms is a chain that deep down its left operands, so it is read in a loop.
            let chain = node;
            let text = '';
            while (chain.kind === NodeKind.Binary) {
                const right = print(chain.children[1], row, column, sheetName);
                if (right === null) return null;
                text = operator(chain) + right + text;
                [chain] = chain.children;
            }
            const first = print(chain, row, column, sheetName);
            return first === null ? null : first + text;
        }
        case NodeKind.Paren: {
            const inner = print(children[0], row, column, sheetName);
            return inner === null ? null : `${space}(${inner}${node.spaceEnd})`;
        }
        case NodeKind.Array: {
            let text = '';
            for (const [i, child] of children.entries()) {
                // LibreOffice reads no call inside an array, so a boolean stands bare.
                const boolean = child.kind === NodeKind.Boolean;
                const element = boolean ? child.space + booleanName(child) : print(child, row, column, sheetName);
                if (element === null) return null;
                text += (i === 0 ? '' : i % node.op === 0 ? '|' : ';') + element;
            }
            return `${space}{${text}${node.spaceEnd}}`;
        }
    }
}

function booleanName(node: FormulaNode): string {
    return node.value === 1 ? 'TRUE' : 'FALSE';
}

function operator({ op, space }: FormulaNode): string {
    if (op === Token.Space) return '!';
    return space + (op === Token.Comma ? '~' : SYMBOLS[op]);
}

// A function's name in a file, or null for one LibreOffice lacks.
function odfName(excel: string): string | null {
    const name = OLDER_NAMES.get(excel) ?? excel;
    if (UNREADABLE.has(name)) return null;
    if (!isExcelName(name)) return SUITE_FUNCTION.test(name) ? name : null;
    const prefixed = PREFIXED.has(name) || (EXCEL_FUTURE_FUNCTIONS.has(name) && !BARE.has(name));
    return RENAMED.get(name) ?? (prefixed ? EXCEL_PREFIX + name : name);
}

function reference(node: FormulaNode, row: number, column: number, sheetName: SheetNames): string | null {
    const { op, sheet, sheetKind } = node;
    let first = '';
    let last = '';
    if (sheetKind === SheetKind.External) return null;
    if (sheetKind === SheetKind.Span) {
        // The names between brackets are another workbook's.
        if (sheet.includes('[')) return null;
        [first, last] = sheet.split(':').map((name) => `$${inQuotes(name)}`);
    } else if (sheetKind !== SheetKind.Host) {
        const name = sheetKind === SheetKind.Id ? sheetName(sheet) : undefined;
        if (name === undefined) return '#REF!';
        first = `$${inQuotes(name)}`;
    }
    const corners = cornersAt(node, row, column);
    if (corners === null) return '#REF!';
    const { top, left, bottom, right } = corners;
    const start = op === RefKind.Rows ? top : op === RefKind.Columns ? left : left + top;
    const end = op === RefKind.Rows ? bottom : op === RefKind.Columns ? right : right + bottom;
    return op === RefKind.Cell && last === '' ? `[${first}.${start}]` : `[${first}.${start}:${last}.${end}]`;
}
