// Excel's vocabulary, one source for the xlsx writer that writes it and the xlsx reader that recognizes it: content
// types, the date systems, column widths in pixels, Excel's limits, sheet names repaired to its rule, number formats,
// the _xHHHH_ escapes, the names of conditional formats and data validations, and the prefixes the reader takes off
// the functions Excel added after 2007. The OOXML every format shares sits in its own module.

import { sheetNameKey } from '@workspace/formula/text';
import type { EigenFont } from '@workspace/lib/constants/fonts';
import type { ConditionalFormatConditionName } from '@workspace/lib/sheets';
import {
    columnLabelToIndex,
    MAX_SHEET_NAME_LENGTH,
    REFERENCE_COLUMN_COUNT,
    REFERENCE_ROW_COUNT,
    SHEET_DEFAULT_DIGIT_WIDTH,
    SHEET_DEFAULT_FONT,
    SHEET_NAME_END_QUOTES,
    SHEET_NAME_FORBIDDEN,
} from '@workspace/lib/sheets';
import { stripNonXmlChars } from '@workspace/lib/xml';

// The prefix of SpreadsheetML's content types, and the content type of a sheet's drawing part, which is DrawingML's.
export const SPREADSHEETML = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
export const DRAWING_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.drawing+xml';

// The format a date shows in when its own format draws no date. It is Excel's for a bare serial in the US locale.
export const DATE_FORMAT = 'm/d/yyyy';

// Day 0 of Excel's 1900 date system is 1899-12-30, because Lotus 1-2-3 counted a 29 February 1900 that never was.
export const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);
export const DAY_MS = 86_400_000;
// A 1904 workbook counts its days from 1904-01-01, 1,462 days after the 1900 system's day 0.
export const DAYS_1904 = 1462;

// A sheet's defaults when its sheetFormatPr names none (ECMA-376 Part 1 § 18.3.1.81). The column is baseColWidth's 8
// digits, and the row is Excel's at Calibri 11, in points.
export const DEFAULT_BASE_COL_WIDTH = 8;
export const DEFAULT_ROW_HEIGHT_PT = 15;
// Excel's default font size, Calibri 11's. Excel and LibreOffice grow a row that isn't custom for a font above it.
export const DEFAULT_FONT_SIZE_PT = 11;

// The default font's widest digit in pixels, as Excel for Windows draws it at 96 dpi. Each entry holds from its point
// size up. These are GDI's hinted advances, not the outline's, so they are measured: EPPlus' FontSize table, which the
// corpus's Excel-written widths agree with. Aptos Narrow draws Calibri's grid, and a metric-compatible face counts as
// the face it stands in for.
const CALIBRI_DIGIT: [number, number][] = [
    [7.5, 6],
    [9.5, 7],
    [12, 8],
    [12.5, 9],
    [14, 10],
    [15.5, 11],
];
const ARIAL_DIGIT: [number, number][] = [
    [9, 7],
    [10.5, 8],
    [12, 9],
    [13.5, 10],
    [14, 11],
    [15.5, 12],
];
const TIMES_DIGIT: [number, number][] = [
    [10.5, 7],
    [12, 8],
    [12.5, 9],
    [15, 10],
    [15.5, 11],
];
const DIGIT_WIDTHS = new Map<string, [number, number][]>([
    ['calibri', CALIBRI_DIGIT],
    ['carlito', CALIBRI_DIGIT],
    ['aptos narrow', CALIBRI_DIGIT],
    ['arial', ARIAL_DIGIT],
    ['liberation sans', ARIAL_DIGIT],
    // Cambria's digits are Arial's up to 16 pt.
    ['cambria', ARIAL_DIGIT],
    ['caladea', ARIAL_DIGIT],
    ['times new roman', TIMES_DIGIT],
    ['liberation serif', TIMES_DIGIT],
]);
// The digit of Calibri 11, Excel's default since 2007, and of Arial 10 before it.
const FALLBACK_DIGIT_WIDTH = 7;

// An Eigen export's default font is Inter, so the writer converts its widths through Inter's digit.
export function maxDigitWidth(font: string | undefined, size: number): number {
    if (font === SHEET_DEFAULT_FONT.name) return SHEET_DEFAULT_DIGIT_WIDTH;
    let digit = FALLBACK_DIGIT_WIDTH;
    for (const [from, px] of DIGIT_WIDTHS.get(font?.toLowerCase() ?? '') ?? []) if (size >= from) digit = px;
    return digit;
}

// A column width counts digits plus 5 px of padding, in 256ths of a digit (ECMA-376 Part 1 § 18.3.1.13). The writer
// truncates to the 256th below, and the reader rounds by half a 256th, so a width lands back on its pixel.
export function columnWidthToPx(width: number, digit: number): number {
    return Math.trunc(((256 * width + Math.trunc(128 / digit)) / 256) * digit);
}

export function pxToColumnWidth(px: number, digit: number): number {
    return Math.trunc((px * 256) / digit) / 256;
}

// Excel's limits on the characters of a formula and of a number format, and of a string a formula quotes, such as a
// list validation's literal.
export const MAX_FORMULA_LENGTH = 8192;
export const MAX_NUMBER_FORMAT_LENGTH = 255;
export const MAX_FORMULA_STRING_LENGTH = 255;
// Excel's limits on a cell's text, a workbook's cell formats and a sheet's links. The limits on a sheet name are the
// formula engine's.
export const MAX_TEXT_LENGTH = 32_767;
export const MAX_CELL_FORMATS = 64_000;
export const MAX_SHEET_LINKS = 65_530;
// Excel's limit on a validation's input message.
export const MAX_PROMPT_LENGTH = 255;
// Whether a ref's cells, after its sheet's name, all lie in Excel's grid. A defined name shaped like a cell, such as
// UkRegion2, names a column past XFD.
export function inExcelGrid(ref: string): boolean {
    return ref
        .slice(ref.lastIndexOf('!') + 1)
        .split(':')
        .every((end) => {
            const column = end.replace(/[^A-Za-z]/g, '');
            const row = end.replace(/\D/g, '');
            return (
                (!column || columnLabelToIndex(column) < REFERENCE_COLUMN_COUNT) &&
                (!row || Number(row) <= REFERENCE_ROW_COUNT)
            );
        });
}

// What a file's sheets are called, each unique in any case: the first holding a name keeps it, any other is repaired
// and numbered as Excel numbers a copy. `reserved` holds names none may take, such as the workbook's own on an add.
export function legalSheetNames(names: readonly string[], reserved: readonly string[] = []): string[] {
    const taken = new Set(reserved.map(sheetNameKey));
    const kept = names.map((name) => {
        if (!name || name !== legalSheetName(name) || taken.has(sheetNameKey(name))) return undefined;
        taken.add(sheetNameKey(name));
        return name;
    });
    return kept.map((name, index) => {
        if (name !== undefined) return name;
        const base = legalSheetName(names[index]) || `Sheet${index + 1}`;
        let candidate = base;
        for (let copy = 2; taken.has(sheetNameKey(candidate)); copy += 1) {
            const suffix = ` (${copy})`;
            candidate = `${fit(base, MAX_SHEET_NAME_LENGTH - suffix.length)}${suffix}`;
        }
        taken.add(sheetNameKey(candidate));
        return candidate;
    });
}

function legalSheetName(name: string): string {
    const replaced = stripNonXmlChars(name).replace(SHEET_NAME_FORBIDDEN, '_');
    const legal = fit(replaced, MAX_SHEET_NAME_LENGTH).replace(SHEET_NAME_END_QUOTES, '');
    return legal.trim() ? legal : '';
}

// A cut between a surrogate pair's halves leaves a character XML can't hold, which the strip takes off.
function fit(name: string, length: number): string {
    return name.length > length ? stripNonXmlChars(name.slice(0, length)) : name;
}

// ECMA-376 § 18.8.30's built-in formats that name one code whatever the locale.
export const BUILTIN_NUMBER_FORMATS = new Map<number, string>([
    [0, 'General'],
    [1, '0'],
    [2, '0.00'],
    [3, '#,##0'],
    [4, '#,##0.00'],
    [9, '0%'],
    [10, '0.00%'],
    [11, '0.00E+00'],
    [12, '# ?/?'],
    [13, '# ??/??'],
    [14, 'mm-dd-yy'],
    [15, 'd-mmm-yy'],
    [16, 'd-mmm'],
    [17, 'mmm-yy'],
    [18, 'h:mm AM/PM'],
    [19, 'h:mm:ss AM/PM'],
    [20, 'h:mm'],
    [21, 'h:mm:ss'],
    [22, 'm/d/yy h:mm'],
    [37, '#,##0 ;(#,##0)'],
    [38, '#,##0 ;[Red](#,##0)'],
    [39, '#,##0.00 ;(#,##0.00)'],
    [40, '#,##0.00 ;[Red](#,##0.00)'],
    [45, 'mm:ss'],
    [46, '[h]:mm:ss'],
    [47, 'mmss.0'],
    [48, '##0.0E+0'],
    [49, '@'],
]);

// The tokens of a number format whose letters are never date codes: quoted text, an escaped, skipped or repeated
// character, a bracket and AM/PM. The reader and the writer both walk a format past them, so a letter in one is never
// read as a month or a minute.
export const NUMBER_FORMAT_LITERAL = /"[^"]*"?|\\.|[_*].|\[[^\]]*\]?|[aA][mM]\/[pP][mM]|[aA]\/[pP]/;

// A font's category as styles.xml's <family> numbers it (ECMA-376 Part 1 § 18.8.18).
export const FONT_FAMILY_NUMBER: Record<EigenFont['category'], number> = {
    serif: 1,
    'sans-serif': 2,
    monospace: 3,
    'hand-drawn': 4,
};

// A character XML can't hold is written as _xHHHH_. An underscore that starts a literal _xHHHH_ is written as _x005F_.
const ESCAPED = /_x([0-9A-Fa-f]{4})_/g;

export function decodeEscapes(text: string): string {
    return text.includes('_x')
        ? text.replace(ESCAPED, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
        : text;
}

// The characters to escape: a control character XML 1.0 can't hold, and the underscore of a literal escape. XML holds
// tab, line feed and carriage return, and the controls from U+007F on, so those stay as they are.
const UNESCAPED = /[\p{Cc}\uFFFE\uFFFF]|_(?=x[0-9A-Fa-f]{4}_)/gu;

export function encodeEscapes(text: string): string {
    return text.replace(UNESCAPED, (char) => {
        const code = char.charCodeAt(0);
        const held = char === '\t' || char === '\n' || char === '\r' || (code >= 0x7f && code < 0xfffe);
        return held ? char : `_x${code.toString(16).toUpperCase().padStart(4, '0')}_`;
    });
}

// A number as a rule's operand holds it, unquoted. Any other operand is a reference, a function or a quoted string.
export const NUMERIC = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/;

// A cellIs rule's operators, which the engine's comparisons are named after.
export const CF_CELL_IS_CONDITION = new Map<string, ConditionalFormatConditionName>([
    ['greaterThan', 'greaterThan'],
    ['greaterThanOrEqual', 'greaterThanOrEqual'],
    ['lessThan', 'lessThan'],
    ['lessThanOrEqual', 'lessThanOrEqual'],
    ['equal', 'equal'],
    ['notEqual', 'notEqual'],
    ['between', 'between'],
    ['notBetween', 'notBetween'],
]);

// The engine's top and bottom rules as a top10 rule's flags, one table both ways.
export const TOP10_CONDITION = new Map<ConditionalFormatConditionName, { percent: boolean; bottom: boolean }>([
    ['top10', { percent: false, bottom: false }],
    ['top10_percent', { percent: true, bottom: false }],
    ['last10', { percent: false, bottom: true }],
    ['last10_percent', { percent: true, bottom: true }],
]);

// A duplicateValue rule's value and Excel's rule for it, one list both ways.
const DUPLICATE_RULES: [string, string][] = [
    ['0', 'duplicateValues'],
    ['1', 'uniqueValues'],
];
export const DUPLICATE_XLSX_RULE = new Map(DUPLICATE_RULES);
export const DUPLICATE_RULE = new Map(DUPLICATE_RULES.map(([value, type]) => [type, value]));

// A data validation's type and the engine's for it, one list both ways. Excel's decimal admits any number, as the
// engine's number does. The engine's number_decimal rejects integers, so it is written as decimal and reads back as
// number.
const DV_TYPES: [string, string][] = [
    ['list', 'dropdown'],
    ['whole', 'number_integer'],
    ['decimal', 'number'],
    ['textLength', 'text_length'],
    ['date', 'date'],
];
export const DV_TYPE = new Map(DV_TYPES);
export const DV_XLSX_TYPE = new Map([
    ...DV_TYPES.map(([type, engineType]): [string, string] => [engineType, type]),
    ['number_decimal', 'decimal'],
]);

type DvOperator =
    | 'between'
    | 'notBetween'
    | 'equal'
    | 'notEqual'
    | 'greaterThan'
    | 'lessThan'
    | 'greaterThanOrEqual'
    | 'lessThanOrEqual';

// A data validation's operator and the engine's type2 for it (DataValidationRule), one list both ways. A date rule
// words its comparisons as the date dialog does.
const DV_COMMON_OPERATORS: [DvOperator, string][] = [
    ['between', 'between'],
    ['notBetween', 'notBetween'],
    ['equal', 'equal'],
    ['notEqual', 'notEqualTo'],
];
const DV_OPERATORS: [DvOperator, string][] = [
    ...DV_COMMON_OPERATORS,
    ['greaterThan', 'moreThanThe'],
    ['lessThan', 'lessThan'],
    ['greaterThanOrEqual', 'greaterOrEqualTo'],
    ['lessThanOrEqual', 'lessThanOrEqualTo'],
];
const DV_DATE_OPERATORS: [DvOperator, string][] = [
    ...DV_COMMON_OPERATORS,
    ['greaterThan', 'laterThan'],
    ['lessThan', 'earlierThan'],
    ['greaterThanOrEqual', 'noEarlierThan'],
    ['lessThanOrEqual', 'noLaterThan'],
];

export const DV_OPERATOR = new Map<string, string>(DV_OPERATORS);
export const DV_DATE_OPERATOR = new Map<string, string>(DV_DATE_OPERATORS);
export const DV_XLSX_OPERATOR = new Map<string, DvOperator>(DV_OPERATORS.map(([operator, type2]) => [type2, operator]));
export const DV_XLSX_DATE_OPERATOR = new Map<string, DvOperator>(
    DV_DATE_OPERATORS.map(([operator, type2]) => [type2, operator]),
);

// A file stores each function Excel added after 2007 as `_xlfn.NAME`, and a worksheet function such as FILTER as
// `_xlfn._xlws.FILTER`. The engine knows a function by its name alone, so a stored formula loses its prefixes and
// recomputes.
const PREFIXES = ['_xlfn.', '_xlws.'];

export function withoutFuturePrefixes(formula: string): string {
    return renameFunctions(formula, (name) => {
        let bare = name;
        for (const prefix of PREFIXES) if (bare.toLowerCase().startsWith(prefix)) bare = bare.slice(prefix.length);
        return bare;
    });
}

// Renames each name that a `(` follows. Strings, quoted sheet names and a structured reference's brackets are skipped.
function renameFunctions(formula: string, rename: (name: string) => string): string {
    let out = '';
    let at = 0;
    while (at < formula.length) {
        const char = formula[at];
        if (char === '"' || char === "'") {
            // A doubled quote is one inside the text.
            let end = at + 1;
            while (end < formula.length && (formula[end] !== char || formula[end + 1] === char))
                end += formula[end] === char ? 2 : 1;
            out += formula.slice(at, end + 1);
            at = end + 1;
        } else if (char === '[') {
            // Inside the brackets a `'` escapes the character after it, a bracket too.
            let depth = 0;
            let end = at;
            for (; end < formula.length; end++) {
                if (formula[end] === "'") end++;
                else if (formula[end] === '[') depth++;
                else if (formula[end] === ']' && --depth === 0) break;
            }
            out += formula.slice(at, end + 1);
            at = end + 1;
        } else if (isNameStart(char) && (at === 0 || !isNamePart(formula[at - 1]))) {
            let end = at + 1;
            while (end < formula.length && isNamePart(formula[end])) end++;
            const name = formula.slice(at, end);
            out += formula[end] === '(' ? rename(name) : name;
            at = end;
        } else {
            out += char;
            at++;
        }
    }
    return out;
}

function isNameStart(char: string): boolean {
    return (char >= 'A' && char <= 'Z') || (char >= 'a' && char <= 'z') || char === '_';
}

function isNamePart(char: string): boolean {
    return isNameStart(char) || (char >= '0' && char <= '9') || char === '.';
}
