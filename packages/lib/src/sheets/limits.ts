// The limits of a workbook and of what enters one, such as how many sheets, value slots and style runs a workbook may
// hold, how long a text or a batch of ops may be, and how tall a row a person may set. The op validators check the
// bounds on what a peer or a file wrote, and the workbook's load and its appliers weigh the result with `fits`, so
// every reader refuses one edit.

import { MOST_TEXT } from '@workspace/formula/text';
import { ptToPx } from '../docs/eigendoc/page';
import type { RefusalKey } from './refusal';

// Slots count each column's length, never its capacity.
export const MAX_VALUE_SLOTS = 4_000_000;
export const MAX_STYLE_RUNS = 4_000_000;
// A band weighs BAND_WEIGHT runs: its object and its entry.
export const BAND_WEIGHT = 32;
// A unit of what cells hold beyond a value, the bytes of one rich-text run, weighs EXTRA_WEIGHT runs.
export const EXTRA_WEIGHT = 5;

export const MAX_ID_LENGTH = 64;
export const MAX_ORDER_KEY = 64;

// A batch's text as a log entry holds it, in UTF-16 code units; a text a cell or a field holds, where a formula has
// the engine's own bound (`MAX_STORED_LENGTH`); a short text such as a color, a number format or a font name.
export const MAX_BATCH_JSON = 16 * 1024 * 1024;
export const MAX_TEXT_LENGTH = 131_072;
export const MAX_SHORT_TEXT = 256;
// The longest number format a file brings in or takes, as Excel bounds it.
export const MAX_NUMBER_FORMAT_LENGTH = 255;
// The options of one drop-down list and the help text of a validation rule.
export const MAX_LIST_OPTIONS = 1_000;
export const MAX_HELP_TEXT = 1_000;

// The tallest row in points, and the tallest row and the widest column a person sets in pixels, as Excel bounds them.
export const MAX_ROW_HEIGHT_PT = 409;
export const MAX_LINE_SIZE = { row: Math.round(ptToPx(MAX_ROW_HEIGHT_PT)), column: 2038 } as const;
// Records of one type on one sheet.
export const MAX_RECORDS_PER_TYPE = 100_000;
// Rich-text runs in one cell.
export const MAX_RUNS_PER_CELL = 1_000;
export const MAX_SHEETS = 1_000;
// The times a limit on cells or formats a workbook may pass inside a batch: a workbook that fits and a result that fits
// are together at most twice a limit, so a write is weighed without what its op frees.
export const MIDWAY = 2;

// `extras` is the units of what cells hold beyond a value; `text` the characters of value text the cells hold, which
// the engine counts and bounds by `MOST_TEXT`; `records` the most records of one type on one sheet.
export type WorkbookWeight = {
    readonly slots: number;
    readonly runs: number;
    readonly bands: number;
    readonly extras: number;
    readonly text: number;
    readonly records: number;
    readonly sheets: number;
};

// What the limit on formats counts, in runs: the runs, the bands and what cells hold beyond a value.
export function formatsOf({ runs, bands, extras }: Pick<WorkbookWeight, 'runs' | 'bands' | 'extras'>): number {
    return runs + bands * BAND_WEIGHT + extras * EXTRA_WEIGHT;
}

// The first limit a workbook of this weight is over, or null: the limits as they are for a workbook a batch leaves,
// `times` each for one inside a batch.
export function fits(weight: WorkbookWeight, times = 1): RefusalKey | null {
    if (weight.slots > times * MAX_VALUE_SLOTS) return 'too-many-cells';
    if (formatsOf(weight) > times * MAX_STYLE_RUNS) return 'too-many-formats';
    if (weight.text > times * MOST_TEXT) return 'too-much-text';
    if (weight.records > times * MAX_RECORDS_PER_TYPE) return 'too-many-records';
    if (weight.sheets > times * MAX_SHEETS) return 'too-many-sheets';
    return null;
}
