// What a cell of an ods holds: the value under the type its number format shows it as, since other programs read a date
// or a time by its type, the formula it comes from, and the text the cell shows, with its runs and its link.

import { FUNCTIONS } from '@workspace/formula';
import { formatKind, isError } from '@workspace/formula/format';
import {
    dateSerial,
    isLegacy,
    LAST_SERIAL,
    parseStored,
    printOpenFormula,
    serialDate,
    xlsxTree,
} from '@workspace/formula/text';
import { escapeXml } from '@workspace/lib/xml';
import type { Sheet } from '@workspace/sheet/engine';
import type { Lost } from '../../../document/transform/protocol';
import { textXml } from '../../../odf/text';
import type { StyleRegistry } from './styles';

export type ValueContext = {
    lost: Lost;
    // The name a formula writes a sheet under, by the sheet's id.
    sheetName: (id: string) => string | undefined;
    styles: StyleRegistry;
};

export function cellValue(
    sheet: Sheet,
    row: number,
    column: number,
    context: ValueContext,
    href?: string,
): { attributes: string; text: string } {
    const value = sheet.value(row, column);
    const stored = sheet.hasFormula(row, column) ? sheet.content(row, column)?.f : undefined;
    const formula = stored === undefined ? '' : formulaAttributes(stored, row, column, context);
    if (value === null) return { attributes: formula, text: paragraphsXml([], href) };
    if (isError(value)) {
        // The format has no type for an error, so a constant one is a formula of nothing else, as LibreOffice writes it.
        const written = formula || ` table:formula="of:=${escapeXml(value.text)}"`;
        return {
            attributes: `${written} office:value-type="string" office:string-value="" calcext:value-type="error"`,
            text: paragraphsXml([{ text: value.text }], href),
        };
    }
    // ONLYOFFICE reads a formula's text from the attribute alone. A plain text has none, as in LibreOffice's own files.
    const type =
        typeof value === 'number'
            ? numberAttributes(value, sheet.look(row, column).fa)
            : typeof value === 'boolean'
              ? ` office:value-type="boolean" office:boolean-value="${value}"`
              : ` office:value-type="string"${formula && ` office:string-value="${escapeXml(value)}"`}`;
    const attributes = `${formula}${type}`;
    if (typeof value !== 'string')
        return { attributes, text: paragraphsXml([{ text: sheet.display(row, column) }], href) };
    const runs = sheet.content(row, column)?.s?.map((run) => ({
        text: run.v,
        style: context.styles.run(run, sheet.look(row, column)),
    }));
    return { attributes, text: paragraphsXml(runs ?? [{ text: value }], href) };
}

type TextRun = { text: string; style?: string };

// A line of a cell is a paragraph. Every run holds the cell's link itself, inside its span, since LibreOffice loses the
// text of a span in a link. It also loses a tab in a span and any element in a link, so those stand between. A linked
// cell without a text holds an empty link.
export function paragraphsXml(runs: readonly TextRun[], href: string | undefined): string {
    if (runs.length === 0 && href === undefined) return '';
    const lines = [''];
    const linked = (xml: string) =>
        href === undefined ? xml : `<text:a xlink:type="simple" xlink:href="${escapeXml(href)}">${xml}</text:a>`;
    const between = href === undefined ? /(<text:tab\/>)/ : /(<[^>]+>)/;
    // White space at the start of a line or after other white space is dropped by a reader unless it is an element.
    let collapsing = true;
    for (const { text, style } of runs)
        for (const [index, part] of text.split('\n').entries()) {
            if (index > 0) {
                lines.push('');
                collapsing = true;
            }
            if (!part) continue;
            const dressed = (xml: string) =>
                style ? `<text:span text:style-name="${style}">${linked(xml)}</text:span>` : linked(xml);
            const pieces = textXml(part, collapsing).split(between);
            lines[lines.length - 1] += pieces
                .map((piece) => (!piece || between.test(piece) ? piece : dressed(piece)))
                .join('');
            collapsing = /\s$/.test(part);
        }
    if (!lines.some((line) => line.includes('<text:a '))) lines[0] += linked('');
    return lines.map((line) => `<text:p>${line}</text:p>`).join('');
}

// A stored key as the file writes it at a cell, none where the format can't hold it, and whether it is an array formula.
export function formulaText(
    stored: string,
    row: number,
    column: number,
    sheetName: ValueContext['sheetName'],
): { text: string | undefined; dynamic: boolean } {
    const tree = parseStored(stored);
    if ('reason' in tree) return { text: undefined, dynamic: false };
    const legacy = isLegacy(tree, FUNCTIONS);
    const text = printOpenFormula(xlsxTree(tree, FUNCTIONS, legacy), row, column, sheetName) ?? undefined;
    return { text, dynamic: !legacy };
}

// Nothing for a formula the format can't hold, which leaves the cell its value.
function formulaAttributes(stored: string, row: number, column: number, { lost, sheetName }: ValueContext): string {
    const { text, dynamic } = formulaText(stored, row, column, sheetName);
    if (text === undefined) {
        lost('formulas-dropped');
        return '';
    }
    // The engine has no spill, so an array formula fills its own cell. Excel takes one without a size for a plain one.
    const size = dynamic ? ' table:number-matrix-columns-spanned="1" table:number-matrix-rows-spanned="1"' : '';
    return `${size} table:formula="${escapeXml(text)}"`;
}

// A book holds no infinity or NaN.
function numberAttributes(value: number, format: string | undefined): string {
    const kind = format === undefined ? 'amount' : formatKind(format);
    const date = kind === 'date' ? isoDate(value) : undefined;
    if (date !== undefined) return ` office:value-type="date" office:date-value="${date}"`;
    if (kind === 'time' && value >= 0) {
        const { hours, minutes, seconds } = clock(value);
        return ` office:value-type="time" office:time-value="PT${hours}H${minutes}M${seconds}S"`;
    }
    return ` office:value-type="${kind === 'percent' ? 'percentage' : 'float'}" office:value="${value}"`;
}

// LibreOffice counts in the Julian calendar before 1583, and a year past 9999 takes a fifth digit.
const FIRST_DAY = dateSerial(1583, 1, 1);

function isoDate(serial: number): string | undefined {
    // A time that rounds up to midnight is the next day's.
    const day = Math.floor(serial + 0.5 / MICROSECONDS);
    if (day < FIRST_DAY || day > LAST_SERIAL) return undefined;
    const { year, month, day: dayOfMonth } = serialDate(day);
    const date = `${year}-${twoDigits(month)}-${twoDigits(dayOfMonth)}`;
    const { hours, minutes, seconds } = clock(Math.max(serial - day, 0));
    return hours === '00' && minutes === '00' && seconds === '00' ? date : `${date}T${hours}:${minutes}:${seconds}`;
}

const MICROSECONDS = 86_400_000_000;

// A part of a day as digits, to the microsecond: a serial of today holds no more.
function clock(days: number): { hours: string; minutes: string; seconds: string } {
    const count = Math.round(days * MICROSECONDS);
    const fraction = String(count % 1_000_000)
        .padStart(6, '0')
        .replace(/0+$/, '');
    const whole = Math.floor(count / 1_000_000);
    return {
        hours: twoDigits(Math.floor(whole / 3600)),
        minutes: twoDigits(Math.floor(whole / 60) % 60),
        seconds: `${twoDigits(whole % 60)}${fraction && `.${fraction}`}`,
    };
}

function twoDigits(value: number): string {
    return String(value).padStart(2, '0');
}
