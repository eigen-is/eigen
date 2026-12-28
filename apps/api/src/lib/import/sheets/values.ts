// What a cell of a spreadsheet file holds, read the one way every format's reader reads it: a number, an ISO date as a
// serial, the characters its value counts and whether it holds a result someone would take for an answer.

import { ERROR_LITERALS, serialAt } from '@workspace/formula/text';
import type { CellContent } from '@workspace/lib/sheets/ops';

// A number as a file writes one, such as 1E-7. Anything beside the number makes it a calculation.
export const NUMBER_LITERAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

export const ERRORS: ReadonlySet<string> = new Set(ERROR_LITERALS);

// None for what no spreadsheet computes, such as INF or 1e999. A negative zero is zero.
export function finiteNumber(text: string): number | undefined {
    const number = NUMBER_LITERAL.test(text.trim()) ? Number(text) + 0 : Number.NaN;
    return Number.isFinite(number) ? number : undefined;
}

// A date as a file writes one: ISO 8601, read as a serial in the 1900 system.
const ISO_DATE = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2})(?::(\d{2}(?:\.\d+)?))?)?/;

// None for a date or a time that doesn't exist, such as 30 February.
export function isoSerial(text: string): number | undefined {
    const [, date = '', time = '00:00', second = '0'] = ISO_DATE.exec(text) ?? [];
    const midnight = Date.parse(`${date}T00:00Z`);
    const ms = Date.parse(`${date}T${time}Z`) + Number(second) * 1000;
    // Bun reads 30 February as 1 March.
    const exists = Number.isFinite(ms) && new Date(midnight).toISOString().startsWith(date) && Number(second) < 60;
    return exists ? serialAt(ms) : undefined;
}

// Whether a cell shows a value a reader would take for an answer: an error or an empty text already looks wrong.
export function holdsResult({ v, s, e }: CellContent): boolean {
    return s !== undefined || (v !== undefined && v !== '' && e === undefined);
}

export function textLength(value: unknown): number {
    return typeof value === 'string' ? value.length : 0;
}

// The characters of a cell's value text: a rich string's runs, or its value. A formula's cached text counts too,
// though only a kept formula holds it once the book computes, and an error's few characters do.
export function valueLength({ v, s }: CellContent): number {
    return s ? s.reduce((text, run) => text + run.v.length, 0) : textLength(v);
}
