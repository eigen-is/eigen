// A cell's value as text: what the grid shows, how General aligns it, the type and format that typed input infers,
// such as "25%" read as 0.25 in a percent format, and the type and display a formula's result writes. Its callers
// include the grid, recalc and the xlsx import. The number format itself is the formula package's numberDisplay, which
// a chart's ticks share.

import { isDateFormat, isError, numberDisplay } from '@workspace/formula/format';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import numeral from 'numeral';
import type { Literal } from './book/handle';
import type { Cell, CellType, FormulaArg } from './types';
import { ID_CARD_NUMBER, isdatetime, isPlainNumber, isRealNum, valueIsError } from './validation';

const DAY_MS = 86_400_000;
// Excel serial 1 is 1900-01-01, and serial 60 is the 1900-02-29 that never existed
// (the Lotus leap-year bug), so every date from 1900-03-01 on sits one day later.
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 31);
const LOTUS_LEAP_MS = Date.UTC(1900, 2, 1);

// A Date's Excel serial, from its local calendar fields: a Date a person typed or picked means that local day, which
// west of Greenwich is the day before in UTC.
export function dateToSerial(value: Date): number {
    const local = Date.UTC(
        value.getFullYear(),
        value.getMonth(),
        value.getDate(),
        value.getHours(),
        value.getMinutes(),
        value.getSeconds(),
        value.getMilliseconds(),
    );
    return (local - EXCEL_EPOCH_MS + (local >= LOTUS_LEAP_MS ? DAY_MS : 0)) / DAY_MS;
}

// Excel's uppercase TRUE/FALSE, for a typed or imported boolean and a formula's alike.
export function booleanDisplay(value: boolean): string {
    return value ? 'TRUE' : 'FALSE';
}

// A cell's horizontal alignment code, 0 center, 1 left and 2 right, as the canvas and the HTML export draw it: its
// own, or General's for the value it holds, which puts a number right and a boolean or an error in the center.
export function horizontalAlign(look: Readonly<Pick<CellAttrs, 'ht'>>, value: Literal | null): '0' | '1' | '2' {
    const own = String(look.ht);
    if (own === '0' || own === '1' || own === '2') return own;
    if (typeof value === 'number') return '2';
    return typeof value === 'boolean' || isError(value) ? '0' : '1';
}

// A cell's vertical alignment code, 0 middle, 1 top and 2 bottom: its own, else the middle.
export function verticalAlign(look: Readonly<Pick<CellAttrs, 'vt'>>): '0' | '1' | '2' {
    return look.vt === 1 ? '1' : look.vt === 2 ? '2' : '0';
}

// A number as text, in a formula and on the clipboard: Excel's 15 significant digits, so 0.1+0.2 is "0.3", and
// E notation past 15 digits (1.23456789012346E+15) and, where JavaScript writes it, below 1E-6.
export function numberText(value: number): string {
    const rounded = Number(value.toPrecision(15));
    const text = Math.abs(rounded) >= 1e15 ? rounded.toExponential() : String(rounded);
    const [mantissa, exponent] = text.split('e');
    return exponent === undefined ? mantissa : `${mantissa}E${exponent[0]}${exponent.slice(1).padStart(2, '0')}`;
}

// A value as text joins it (`&`, TEXTJOIN, CONCAT): a boolean upper-case, a formulajs Date as the serial the grid
// stores, not as Date.toString().
export function valueText(value: FormulaArg | Date): string {
    if (typeof value === 'boolean') return booleanDisplay(value);
    if (value instanceof Date) return numberText(dateToSerial(value));
    if (typeof value === 'number') return numberText(value);
    return value?.toString() ?? '';
}

// Wrap breaks any value but a number, which stays on one line and clips, as in Excel and Google Sheets.
export function wrapsText(tb: string | undefined, value: unknown): boolean {
    return tb === '2' && typeof value !== 'number';
}

// A rich-text cell keeps its text in its runs; neither `v` nor `m` holds it.
function inlineStringText(ct: CellType): string {
    return (ct.s ?? []).map((run) => run.v ?? '').join('');
}

// A cell's text when it is rich text, so every reader of a value or a display reads one source; undefined otherwise.
export function richText(cell: Cell | null | undefined): string | undefined {
    return cell?.ct?.t === 'inlineStr' && cell.ct.s?.length ? inlineStringText(cell.ct) : undefined;
}

// The value a reader compares, sorts or counts: a rich cell's text, any other cell's `v`.
export function cellValue(cell: Cell | null | undefined): Cell['v'] {
    return cell ? (richText(cell) ?? cell.v) : undefined;
}

export function parseCellInput(value: string | number | boolean): [string, CellType, string | number | boolean] {
    const text = String(value);
    let m = '';
    let ct: CellType = {};
    let v: string | number | boolean = value;

    if (/^-?[0-9]{1,}[,][0-9]{3}(\.[0-9]{1,2})?$/.test(text)) {
        // String representing a monetary amount, e.g. 12,000.00 or -12,000.00
        m = text;
        v = Number(text.replace(',', ''));
        let fa = '#,##0';
        if (text.split('.')[1]) {
            fa = '#,##0.';
            for (let i = 0; i < text.split('.')[1].length; i += 1) {
                fa += '0';
            }
        }
        ct = { fa, t: 'n' };
    } else if (text.substring(0, 1) === "'") {
        m = text.substring(1);
        ct = { fa: '@', t: 's' };
    } else if (text.toUpperCase() === 'TRUE') {
        m = booleanDisplay(true);
        ct = { fa: 'General', t: 'b' };
        v = true;
    } else if (text.toUpperCase() === 'FALSE') {
        m = booleanDisplay(false);
        ct = { fa: 'General', t: 'b' };
        v = false;
    } else if (valueIsError(text)) {
        m = text;
        ct = { fa: 'General', t: 'e' };
    } else if (ID_CARD_NUMBER.test(text)) {
        m = text;
        ct = { fa: '@', t: 's' };
    } else if (
        isRealNum(value) &&
        Number.isFinite(parseFloat(text)) &&
        Math.abs(parseFloat(text)) > 0 &&
        (Math.abs(parseFloat(text)) >= 1e11 || Math.abs(parseFloat(text)) < 1e-9)
    ) {
        v = parseFloat(text);
        const str = v.toExponential();
        let fa: string;
        if (str.indexOf('.') > -1) {
            let strlen = str.split('.')[1].split('e')[0].length;
            if (strlen > 5) {
                strlen = 5;
            }

            fa = `#0.${new Array(strlen + 1).join('0')}E+00`;
        } else {
            fa = '#0.E+00';
        }

        ct = { fa, t: 'n' };
        m = numberDisplay(v, fa);
    } else if (text.indexOf('%') > -1) {
        const index = text.indexOf('%');
        const value2 = text.substring(0, index);
        const value3 = value2.replace(/,/g, '');

        if (index === text.length - 1 && isRealNum(value3)) {
            if (value2.indexOf('.') > -1) {
                if (value2.indexOf('.') === value2.lastIndexOf('.')) {
                    const value4 = value2.split('.')[0];
                    const value5 = value2.split('.')[1];

                    let len = value5.length;
                    if (len > 9) {
                        len = 9;
                    }

                    if (value4.indexOf(',') > -1) {
                        let isThousands = true;
                        const ThousandsArr = value4.split(',');

                        for (let i = 1; i < ThousandsArr.length; i += 1) {
                            if (ThousandsArr[i].length < 3) {
                                isThousands = false;
                                break;
                            }
                        }

                        if (isThousands) {
                            const fa = `#,##0.${new Array(len + 1).join('0')}%`;
                            ct = { fa, t: 'n' };
                            v = numeral(value).value() ?? 0;
                            m = numberDisplay(v, fa);
                        } else {
                            m = text;
                            ct = { fa: '@', t: 's' };
                        }
                    } else {
                        const fa = `0.${new Array(len + 1).join('0')}%`;
                        ct = { fa, t: 'n' };
                        v = numeral(value).value() ?? 0;
                        m = numberDisplay(v, fa);
                    }
                } else {
                    m = text;
                    ct = { fa: '@', t: 's' };
                }
            } else if (value2.indexOf(',') > -1) {
                let isThousands = true;
                const ThousandsArr = value2.split(',');

                for (let i = 1; i < ThousandsArr.length; i += 1) {
                    if (ThousandsArr[i].length < 3) {
                        isThousands = false;
                        break;
                    }
                }

                if (isThousands) {
                    const fa = '#,##0%';
                    ct = { fa, t: 'n' };
                    v = numeral(value).value() ?? 0;
                    m = numberDisplay(v, fa);
                } else {
                    m = text;
                    ct = { fa: '@', t: 's' };
                }
            } else {
                const fa = '0%';
                ct = { fa, t: 'n' };
                v = numeral(value).value() ?? 0;
                m = numberDisplay(v, fa);
            }
        } else {
            m = text;
            ct = { fa: '@', t: 's' };
        }
    } else if (text.indexOf('.') > -1) {
        if (text.indexOf('.') === text.lastIndexOf('.')) {
            const value1 = text.split('.')[0];
            const value2 = text.split('.')[1];

            let len = value2.length;
            if (len > 9) {
                len = 9;
            }

            if (value1.indexOf(',') > -1) {
                let isThousands = true;
                const ThousandsArr = value1.split(',');

                for (let i = 1; i < ThousandsArr.length; i += 1) {
                    if (!isRealNum(ThousandsArr[i]) || ThousandsArr[i].length < 3) {
                        isThousands = false;
                        break;
                    }
                }

                if (isThousands) {
                    const fa = `#,##0.${new Array(len + 1).join('0')}`;
                    ct = { fa, t: 'n' };
                    v = numeral(value).value() ?? 0;
                    m = numberDisplay(v, fa);
                } else {
                    m = text;
                    ct = { fa: '@', t: 's' };
                }
            } else {
                if (isRealNum(value1) && isRealNum(value2)) {
                    const fa = `0.${new Array(len + 1).join('0')}`;
                    ct = { fa, t: 'n' };
                    v = numeral(value).value() ?? 0;
                    m = numberDisplay(v, fa);
                } else {
                    m = text;
                    ct = { fa: '@', t: 's' };
                }
            }
        } else {
            m = text;
            ct = { fa: '@', t: 's' };
        }
    } else if (isPlainNumber(value)) {
        v = parseFloat(text);
        m = numberDisplay(v);
        ct = { fa: 'General', t: 'n' };
    } else if (isdatetime(value, '24') && (text.indexOf('.') > -1 || text.indexOf(':') > -1 || text.length < 16)) {
        v = dateToSerial(new Date(text.replace(/-/g, '/')));

        let fa: string;
        if (v.toString().indexOf('.') > -1) {
            if (text.length > 18) {
                fa = 'yyyy-MM-dd hh:mm:ss';
            } else if (text.length > 11) {
                fa = 'yyyy-MM-dd hh:mm';
            } else {
                fa = 'yyyy-MM-dd';
            }
        } else {
            fa = 'yyyy-MM-dd';
        }

        ct = { fa, t: 'd' };
        m = numberDisplay(v, fa);
    } else if (isdatetime(value, '12') && (text.indexOf('.') > -1 || text.indexOf(':') > -1 || text.length < 20)) {
        v = dateToSerial(
            new Date(
                text
                    .replace(/-/g, '/')
                    .replace(/(AM|PM)/gi, ' $1')
                    .replace(/ {2,}/g, ' '),
            ),
        );

        let fa: string;
        if (v.toString().indexOf('.') > -1) {
            if (text.length > 20) {
                fa = 'yyyy-MM-dd hh:mm:ss AM/PM';
            } else if (text.length > 13) {
                fa = 'yyyy-MM-dd hh:mm AM/PM';
            } else {
                fa = 'yyyy-MM-dd';
            }
        } else {
            fa = 'yyyy-MM-dd';
        }

        ct = { fa, t: 'd' };
        m = numberDisplay(v, fa);
    } else {
        m = text;
        ct = { fa: 'General', t: 'g' };
    }

    return [m, ct, v];
}

export { isValidFormat as isValidNumberFormat } from 'numfmt';

export function is_date(fmt: number | string): boolean {
    if (typeof fmt !== 'string') return false;
    return isDateFormat(fmt);
}
