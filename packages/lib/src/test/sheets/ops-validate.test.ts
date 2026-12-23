import { describe, expect, spyOn, test } from 'bun:test';
import { GRID_COLUMNS, GRID_ROWS, LAST_SERIAL, MAX_STORED_LENGTH } from '@workspace/formula/text';
import { FLAT_CHART_LOOK } from '../../charts';
import { MAX_CHART_SPEC_BYTES } from '../../charts/limits';
import { isRecord } from '../../core/guards';
import {
    MAX_BATCH_JSON,
    MAX_HELP_TEXT,
    MAX_ID_LENGTH,
    MAX_LIST_OPTIONS,
    MAX_ORDER_KEY,
    MAX_RECORDS_PER_TYPE,
    MAX_RUNS_PER_CELL,
    MAX_SHEETS,
    MAX_SHORT_TEXT,
    MAX_STYLE_RUNS,
    MAX_TEXT_LENGTH,
} from '../../sheets/limits';
import type { Batch, CellAttrKey, Op, Rect } from '../../sheets/ops';
import { keepsRecord, LOOK_KEYS } from '../../sheets/ops';
import { readBatch } from '../../sheets/ops-validate';
import { MAX_RULE_RANGES } from '../../sheets/range-rules';
import type { DataValidationRule } from '../../sheets/types';
import { costRatio } from '../cost-ratio';
import type { ListedSheet } from '../sheet-runs';
import { sheetAdd } from '../sheet-runs';

const CLOCK = { now: 46000.5, seed: -7 };
const batchOf = (...ops: unknown[]) => ({ g: 0, ...CLOCK, ops });
const read = (value: unknown) => readBatch(JSON.stringify(value));
const accepts = (op: unknown) => read(batchOf(op)) !== null;
// An op's own text, for a number or a key that no object literal writes the way JSON reads it.
const acceptsText = (op: string) => readBatch(`{"g":0,"now":1,"seed":0,"ops":[${op}]}`) !== null;
const LAST_ROW = GRID_ROWS - 1;
const LAST_COLUMN = GRID_COLUMNS - 1;

const BOX = { index: 'a0', x: 0, y: 0, width: 10, height: 10 };
const RULE: DataValidationRule = { type: 'list', source: { sheet: 's1', rect: [0, 0, 4, 0] } };
const SPEC = {
    ...{ specChart: '{}', specTitle: '{}', specLegend: '{}', specAxes: '{}' },
    ...{ specPlots: '{}', specSeries: '{}', specPoints: '{}', specData: '{}' },
};
const RANGE: Rect = [0, 0, 5, 0];

const REF = { sheet: 's2', rect: [0, 0, 9, 0] };
const options = (count: number, text = (at: number) => `o${at}`) =>
    Array.from({ length: count }, (_, at) => ({ text: text(at) }));
const LIST = { type: 'list', options: options(2) };
const RULES: [string, object][] = [
    [
        'a list of options',
        { type: 'list', options: [{ text: 'Red' }, { text: ' Blue', color: '#00f' }, { text: 'a,b' }] },
    ],
    ['a several-pick list', { ...LIST, several: 1 }],
    [
        'the most options, each the longest',
        { type: 'list', options: options(MAX_LIST_OPTIONS, (at) => `${at}`.padEnd(MAX_SHORT_TEXT, 'x')) },
    ],
    ['a list from a range', { type: 'list', source: REF, several: 1 }],
    ['a list whose cells are gone', { type: 'list', source: null }],
    ['a number between', { type: 'number', condition: 'between', values: [1.5, -10] }],
    ['a whole number', { type: 'number', kind: 'whole', condition: 'greaterThan', values: [5] }],
    ['a length', { type: 'length', condition: 'notBetween', values: [2, 8] }],
    ['a date', { type: 'date', condition: 'greaterThanOrEqual', values: [45322] }],
    ['the first and the last date', { type: 'date', condition: 'between', values: [0, LAST_SERIAL] }],
    ['a text', { type: 'text', match: 'notContains', text: 'x'.repeat(MAX_SHORT_TEXT) }],
    ['a tick box', { type: 'tickBox', checked: 'Yes', unchecked: 'x'.repeat(MAX_SHORT_TEXT) }],
    ['the longest help, and reject', { ...LIST, help: 'x'.repeat(MAX_HELP_TEXT), reject: 1 }],
    ['the built-in help', { ...LIST, help: '' }],
];
// Each a rule of RULES broken in one place, or the shape of a rule eigensheets/3 stored, which no batch holds.
const REFUSED_RULES: [string, unknown][] = [
    ['an eigensheets/3 rule', { type: 'dropdown', type2: '', value1: 'a,b', value2: '' }],
    ['an eigensheets/3 tick box', { type: 'checkbox', type2: '', value1: 'Yes', value2: 'No' }],
    ['a type no build knows', { type: 'custom', options: options(1) }],
    ['options and a source', { ...LIST, source: REF }],
    ['a list of no options', { type: 'list', options: [] }],
    ['a list past MAX_LIST_OPTIONS', { type: 'list', options: options(MAX_LIST_OPTIONS + 1) }],
    ['an empty option', { type: 'list', options: [{ text: 'a' }, { text: '' }] }],
    ['an option twice', { type: 'list', options: [{ text: 'a' }, { text: 'a' }] }],
    ['an option past MAX_SHORT_TEXT', { type: 'list', options: [{ text: 'x'.repeat(MAX_SHORT_TEXT + 1) }] }],
    ['a comma in a several-pick option', { type: 'list', options: [{ text: 'a,b' }], several: 1 }],
    ['an option color that is no color', { type: 'list', options: [{ text: 'a', color: 'red' }] }],
    ['an option of another field', { type: 'list', options: [{ text: 'a', bold: 1 }] }],
    ['a source on no sheet id', { type: 'list', source: { sheet: 'a[b', rect: [0, 0, 1, 0] } }],
    ['a source off the grid', { type: 'list', source: { sheet: 's2', rect: [0, 0, GRID_ROWS, 0] } }],
    ['a source as text', { type: 'list', source: "'Q1'!A1:A3" }],
    ['several as true', { ...LIST, several: true }],
    ['two values on greaterThan', { type: 'number', condition: 'greaterThan', values: [1, 2] }],
    ['one value on between', { type: 'number', condition: 'between', values: [1] }],
    ['no value', { type: 'number', condition: 'equal', values: [] }],
    ['a value as text', { type: 'number', condition: 'equal', values: ['1'] }],
    ['a condition of a text rule', { type: 'number', condition: 'contains', values: [1] }],
    ['an eigensheets/3 condition', { type: 'number', condition: 'moreThanThe', values: [1] }],
    ['a kind no build knows', { type: 'number', kind: 'integer', condition: 'equal', values: [1] }],
    ['a decimal kind, which no kind now says', { type: 'number', kind: 'decimal', condition: 'equal', values: [1] }],
    ['a length that is no count', { type: 'length', condition: 'equal', values: [1.5] }],
    ['a length below zero', { type: 'length', condition: 'equal', values: [-1] }],
    ['a date before the first serial', { type: 'date', condition: 'equal', values: [-1] }],
    ['a date past LAST_SERIAL', { type: 'date', condition: 'equal', values: [LAST_SERIAL + 1] }],
    ['a date with a time', { type: 'date', condition: 'equal', values: [45322.5] }],
    ['a text match no build knows', { type: 'text', match: 'include', text: 'a' }],
    ['a text past MAX_SHORT_TEXT', { type: 'text', match: 'exactly', text: 'x'.repeat(MAX_SHORT_TEXT + 1) }],
    [
        'a tick box value past MAX_SHORT_TEXT',
        { type: 'tickBox', checked: 'x'.repeat(MAX_SHORT_TEXT + 1), unchecked: '' },
    ],
    ['a tick box with one value', { type: 'tickBox', checked: 'Yes' }],
    ['help past MAX_HELP_TEXT', { ...LIST, help: 'x'.repeat(MAX_HELP_TEXT + 1) }],
    ['reject as true', { ...LIST, reject: true }],
    ['a field of another type', { ...LIST, match: 'exactly' }],
];
const FORMATS: [string, object][] = [
    [
        'a highlight that stops the rules after it',
        {
            ...{ type: 'default', look: { fc: '#9c0006', bg: 'rgb(255,199,206)', bl: 1, it: 1, un: 1, cl: 1 } },
            ...{ stop: 1, conditionName: 'greaterThan', conditionValue: [3] },
        },
    ],
    ['a bar', { type: 'dataBar', color: '#638ec6' }],
    [
        'a scale of three stops',
        {
            type: 'colorGradation',
            stops: [
                { color: '#f8696b', at: { number: -5 } },
                { color: '#ffeb84', at: { percentile: 50 } },
                { color: '#63be7b', at: { percent: 100 } },
            ],
        },
    ],
    [
        'a scale of three limits that are formulas',
        {
            type: 'colorGradation',
            stops: [
                { color: '#f8696b', at: { number: '=[s2]!R34C2' } },
                { color: '#ffeb84', at: { percentile: '=R1C6*10' } },
                { color: '#63be7b', at: { percent: '=R1C6' } },
            ],
        },
    ],
];
const SCALE = {
    type: 'colorGradation',
    stops: [
        { color: '#fff', at: 'min' },
        { color: '#000', at: 'max' },
    ],
};
const stop = (at: unknown) => ({ ...SCALE, stops: [{ color: '#fff', at }, SCALE.stops[1]] });
const HIGHLIGHT = { type: 'default', look: {}, conditionName: 'equal', conditionValue: [1] };
const REFUSED_FORMATS: [string, object][] = [
    ['an eigensheets/3 highlight', { ...HIGHLIGHT, look: undefined, format: { textColor: '#f00', cellColor: null } }],
    ['an eigensheets/3 bar', { type: 'dataBar', format: ['#638ec6'] }],
    ['an eigensheets/3 scale', { type: 'colorGradation', format: ['#fff', '#000'] }],
    ['a look color that is no color', { ...HIGHLIGHT, look: { fc: 'red' } }],
    ['a look that clears a key', { ...HIGHLIGHT, look: { bg: null } }],
    ['a look key no rule sets', { ...HIGHLIGHT, look: { fs: 12 } }],
    ['bold as 0', { ...HIGHLIGHT, look: { bl: 0 } }],
    ['stop as true', { ...HIGHLIGHT, stop: true }],
    ['stop on a scale', { ...SCALE, stop: 1 }],
    ['stop on a bar', { type: 'dataBar', color: '#000', stop: 1 }],
    ['a bar with no color', { type: 'dataBar' }],
    ['one stop', { ...SCALE, stops: [SCALE.stops[0]] }],
    ['four stops', { ...SCALE, stops: [...SCALE.stops, ...SCALE.stops] }],
    ['a stop color that is no color', { ...SCALE, stops: [{ color: 'red', at: 'min' }, SCALE.stops[1]] }],
    ['a stop at no place', stop('middle')],
    ['a stop at a percent past 100', stop({ percent: 101 })],
    ['a stop at a percentile below 0', stop({ percentile: -1 })],
    ['a stop at a number that is text', stop({ number: '5' })],
    ['a stop at a percent that is text', stop({ percent: '50%' })],
    ['a stop at a formula past the stored bound', stop({ number: `=${'1'.repeat(MAX_STORED_LENGTH)}` })],
    ['a stop at two places', stop({ number: 5, percent: 5 })],
];
const LINKS: [string, object][] = [
    ['a web page', { type: 'webpage', address: 'https://eigen.is' }],
    ['a sheet by id', { type: 'sheet', sheet: 's2' }],
    ['a range on a sheet by id', { type: 'range', ref: REF }],
];
const REFUSED_LINKS: [string, unknown][] = [
    ['an eigensheets/3 range', { type: 'cellrange', address: 'A1' }],
    ['an eigensheets/3 sheet', { type: 'sheet', address: 'Sheet2' }],
    ['a type no build knows', { type: 'email', address: 'a' }],
    ['a web page with no address', { type: 'webpage' }],
    ['a sheet with no id', { type: 'sheet', sheet: '' }],
    ['a range with no sheet', { type: 'range', ref: { rect: [0, 0, 0, 0] } }],
    ['a range that is no rectangle', { type: 'range', ref: { sheet: 's1', rect: [0, 0, 0] } }],
    ['a range field on a sheet link', { type: 'sheet', sheet: 's2', ref: REF }],
];

const input = (fields: object) => ({ kind: 'input', sheet: 's1', ...fields });
// One cell of an input: a formula it holds is the op's one text.
const cell = (content: object) => {
    if (!('f' in content)) return input({ cells: [[0, 0, content]] });
    const { f, ...rest } = content;
    return input({ texts: [f], cells: [[0, 0, { ...rest, f: 0 }]] });
};
const record = (type: string, fields: object) => ({ kind: 'record', sheet: 's1', type, id: 'r1', ...fields });
const lines = (fields: object) => ({
    kind: 'lines',
    sheet: 's1',
    rows: true,
    insert: true,
    spans: [[5, 5]],
    ...fields,
});
// A cell as a run holds it, as `runCell` writes one: a record only where `keepsRecord` says, else a value bare or a
// formula as its array.
const runCellOf = (cell: unknown) => {
    if (!isRecord(cell) || keepsRecord(cell)) return cell;
    const { f, v, e } = cell;
    return f === undefined ? v : [f, v, e].filter((part) => part !== undefined);
};
// Cells listed by their places, as written, in runs down the columns, a run going on while its column and rows do.
const runsOf = (cells: readonly (readonly unknown[])[]) => {
    const runs: unknown[][] = [];
    for (const [row, column, cell] of cells) {
        const run = runs.at(-1);
        if (run && run[0] === column && typeof row === 'number' && row === Number(run[1]) + run.length - 2)
            run.push(runCellOf(cell));
        else runs.push([column, row, runCellOf(cell)]);
    }
    return runs;
};
// A `sheet` op that adds these sheets as written, their cells in runs, each formula text of their cells listed once
// in its `texts`.
const sheetsAdded = (...sheets: { cells: readonly (readonly unknown[])[] }[]) => {
    const texts: string[] = [];
    const named = (cell: unknown) => {
        if (!isRecord(cell) || typeof cell['f'] !== 'string') return cell;
        const at = texts.indexOf(cell['f']);
        return { ...cell, f: at < 0 ? texts.push(cell['f']) - 1 : at };
    };
    const add = sheets.map((sheet) => ({ ...sheet, cells: runsOf(sheet.cells.map((entry) => entry.map(named))) }));
    return { kind: 'sheet', ...(texts.length > 0 && { texts }), add };
};
const added = (fields: object) => sheetsAdded({ ...SHEET, ...fields });
// Whether a sheet, its cells listed one by one, is one an add holds, as a snapshot does.
const isSheetContent = (value: unknown) => {
    if (!isRecord(value) || !Array.isArray(value['cells'])) return accepts({ kind: 'sheet', add: [value] });
    return accepts(sheetsAdded({ ...value, cells: value['cells'] }));
};

const SHEET: ListedSheet = {
    id: 's2',
    fields: { name: 'Sheet2', order: 'a1', frozenRows: 1, grid: 0, defaultColWidth: 80 },
    cells: [
        [0, 0, { v: 1 }],
        [3, 0, { f: '=A1*2', v: 2 }],
        [0, 1, { v: 'x', link: { type: 'webpage', address: 'https://eigen.is' }, qp: 1 }],
        [
            1,
            1,
            {
                s: [
                    { v: 'a', bl: 1 },
                    { v: 'b', fc: '#f00' },
                ],
            },
        ],
        [2, 1, { v: 3, spill: 1 }],
        [4, 1, { v: '#N/A', e: 1 }],
    ],
    looks: [{ bl: 1 }, { bg: '#eee', bdt: { style: 1, color: '#000' } }],
    bands: [0, 2, 0, 1, 10, 0, 3, 1, 0, 2, 5, 0],
    rows: [
        [[0, 0], { size: 30, custom: 1 }],
        [[4, 9], { hidden: 1 }],
    ],
    columns: [[[2, 2], { size: 120 }]],
    records: {
        merge: { m1: { rect: [0, 0, 1, 1] } },
        filter: { f1: { rect: [0, 0, 20, 4] } },
        filterColumn: {
            fc1: { filter: 'f1', column: 2, condition: { name: 'byValue', values: ['a'] }, rows: [[3, 3]] },
        },
        comment: { 'card-9': { row: 1, column: 1 } },
        conditionalFormat: {
            cf1: { ranges: [RANGE], order: 'a0', type: 'dataBar', color: '#f00' },
            cf2: {
                ranges: [RANGE],
                order: 'a1',
                type: 'default',
                look: { bg: '#f00' },
                conditionName: 'formula',
                conditionValue: ['=A1>1'],
            },
        },
        validation: { v1: { ranges: [RANGE], order: 'a0', rule: RULE } },
        image: { i1: { ...BOX, mediaName: 'photo.png', angle: 15 } },
        chart: { c1: { ...BOX, ...SPEC, fill: '{"type":"solid"}', strokeStyle: 'dashed', seed: 3 } },
    },
};

// The examples of the vocabulary's design, as its writers would build them.
const but = (...kept: CellAttrKey[]) => LOOK_KEYS.filter((key) => !kept.includes(key));
const EXAMPLES: Batch[] = [
    {
        g: 0,
        ...CLOCK,
        ops: [
            { kind: 'format', sheet: 's1', ranges: [[2, 1, 2, 1]], set: { fa: '0.0%' } },
            { kind: 'input', sheet: 's1', cells: [[2, 1, { v: 0.055 }]] },
        ],
    },
    {
        g: 0,
        ...CLOCK,
        ops: [
            { kind: 'format', sheet: 's1', ranges: [[1, 1, 1, 1]], clear: ['fc', 'un'] },
            { kind: 'input', sheet: 's1', runs: [[[0, 0, 99, 2], null]] },
        ],
    },
    {
        g: 0,
        ...CLOCK,
        ops: [
            { kind: 'format', sheet: 's1', ranges: [[1, 1, 1, 3]], set: { bdt: { style: 1, color: '#000' } } },
            { kind: 'format', sheet: 's1', ranges: [[4, 1, 4, 3]], set: { bdb: { style: 1, color: '#000' } } },
            { kind: 'format', sheet: 's1', ranges: [[1, 1, 4, 1]], set: { bdl: { style: 1, color: '#000' } } },
            { kind: 'format', sheet: 's1', ranges: [[1, 3, 4, 3]], set: { bdr: { style: 1, color: '#000' } } },
        ],
    },
    {
        g: 0,
        ...CLOCK,
        ops: [
            { kind: 'format', sheet: 's1', lines: 'rows', spans: [[3, 8]], set: { hidden: 1 } },
            { kind: 'record', sheet: 's1', type: 'filter', id: 'f1', whole: 1, set: { rect: [0, 0, 20, 4] } },
            {
                kind: 'record',
                sheet: 's1',
                type: 'filterColumn',
                id: 'fc1',
                whole: 1,
                set: {
                    filter: 'f1',
                    column: 2,
                    rows: [
                        [3, 3],
                        [7, 8],
                    ],
                },
            },
            { kind: 'record', sheet: 's1', type: 'comment', id: 'card-9', whole: 1, set: { row: 1, column: 1 } },
            { kind: 'record', sheet: 's1', type: 'merge', id: 'm1', whole: 1, set: { rect: [0, 0, 1, 1] } },
            {
                kind: 'input',
                sheet: 's1',
                runs: [
                    [[1, 0, 1, 0], null],
                    [[0, 1, 1, 1], null],
                ],
                cells: [[0, 0, { v: 'kept' }]],
            },
            { kind: 'record', sheet: 's1', type: 'chart', id: 'c1', set: { fill: null, x: 10 } },
            { kind: 'record', sheet: 's1', type: 'sheet', id: 's1', set: { name: 'Sales', frozenRows: 1 } },
            { kind: 'record', sheet: 's1', type: 'image', id: 'i1' },
            { kind: 'lines', sheet: 's1', rows: true, insert: true, spans: [[5, 6]], like: 'before' },
            { kind: 'move', sheet: 's1', from: [0, 0, 3, 3], toSheet: 's2', toRow: 10, toColumn: 0 },
        ],
    },
    {
        g: 0,
        ...CLOCK,
        ops: [
            { kind: 'format', sheet: 's1', ranges: [[0, 2, LAST_ROW, 2]], set: { bl: 1 } },
            { kind: 'format', sheet: 's1', ranges: [[4, 0, 4, LAST_COLUMN]], set: { bg: '#ff0' } },
        ],
    },
    {
        g: 0,
        ...CLOCK,
        ops: [
            { kind: 'format', sheet: 's1', ranges: [[0, 3, 0, 4]], set: { bl: 1, bg: '#eee' }, clear: but('bl', 'bg') },
            { kind: 'format', sheet: 's1', ranges: [[1, 3, 1, 4]], clear: [...LOOK_KEYS] },
            {
                kind: 'input',
                sheet: 's1',
                texts: ['=R[-1]C*2'],
                cells: [
                    [0, 3, { v: 1 }],
                    [1, 3, { f: 0 }],
                    [0, 4, { v: 'x', link: { type: 'webpage', address: 'https://eigen.is' } }],
                    [1, 4, null],
                ],
            },
        ],
    },
    {
        g: 0,
        ...CLOCK,
        ops: [
            { kind: 'input', sheet: 's1', texts: ['=R[-1]C+1'], runs: [[[1, 0, 100000, 0], { f: 0 }]] },
            { kind: 'format', sheet: 's1', ranges: [[1, 1, 1, 1]], clear: ['link', 'fc', 'un'] },
        ],
    },
    {
        g: 3,
        ...CLOCK,
        ops: [sheetAdd([SHEET]), { kind: 'sheet', delete: ['s1'] }],
    },
    {
        g: 0,
        ...CLOCK,
        ops: [
            { kind: 'reorder', sheet: 's1', rect: [1, 0, 4, 3], rows: true, order: [2, 0, 1, 3] },
            { kind: 'reorder', sheet: 's1', rect: [0, 2, 9, 3], rows: false, order: [1, 0] },
        ],
    },
    { g: 0, ...CLOCK, ops: [{ kind: 'sheet', copy: 's1', id: 's2', order: 'a1' }] },
];

describe('readBatch', () => {
    test('returns every example batch of the vocabulary from its text', () => {
        for (const batch of EXAMPLES) expect(read(batch)).toEqual(batch);
    });

    test('reads its text alone, so two reads of one text share nothing', () => {
        const text = JSON.stringify(EXAMPLES[0]);
        const first = readBatch(text);
        const second = readBatch(text);
        expect(first).toEqual(second);
        expect(first?.ops[0]).not.toBe(second?.ops[0]);
    });

    test('refuses a text that does not parse', () => {
        const text = JSON.stringify(EXAMPLES[0]);
        for (const bad of ['', 'x', '{', text.slice(0, -1), `${text},`, "{'g':0}", 'NaN', 'undefined']) {
            expect(readBatch(bad)).toBeNull();
        }
    });

    test('refuses anything but { g, now, seed, ops }', () => {
        for (const value of [null, 1, 'x', [], {}, { g: 0 }, { ops: [] }, { ...CLOCK, ops: [] }, { g: 0, ops: [] }]) {
            expect(read(value)).toBeNull();
        }
        expect(read({ g: 0, ...CLOCK, ops: [], h: 1 })).toBeNull();
        for (const g of [-1, 1.5, Number.NaN, '0', null]) expect(read({ g, ...CLOCK, ops: [] })).toBeNull();
        expect(read({ g: 0, ...CLOCK, ops: {} })).toBeNull();
        expect(read({ g: 0, ...CLOCK, ops: [] })).toEqual({ g: 0, ...CLOCK, ops: [] });
    });

    test('takes the clock as a serial of the days the engine dates, and the seed as a 32-bit integer', () => {
        const clock = (now: unknown, seed: unknown) => read({ g: 0, now, seed, ops: [] }) !== null;
        expect(clock(0, 0)).toBe(true);
        expect(clock(LAST_SERIAL + 0.999, 2 ** 31 - 1)).toBe(true);
        expect(clock(LAST_SERIAL + 1, 0)).toBe(false);
        expect(clock(1e300, 0)).toBe(false);
        expect(clock(1, -(2 ** 31))).toBe(true);
        for (const now of [-1, Number.NaN, Number.POSITIVE_INFINITY, '1']) expect(clock(now, 0)).toBe(false);
        for (const seed of [2 ** 31, -(2 ** 31) - 1, 0.5, Number.NaN, '1']) expect(clock(0, seed)).toBe(false);
        expect(readBatch('{"g":0,"now":1e400,"seed":0,"ops":[]}')).toBeNull();
    });

    test('refuses a whole batch for one op that is not valid', () => {
        const [good] = EXAMPLES;
        expect(read({ ...good, ops: [...good.ops, { kind: 'paste' }] })).toBeNull();
    });
});

describe('1. ids', () => {
    test('are text of at most MAX_ID_LENGTH', () => {
        expect(accepts({ kind: 'sheet', delete: ['a'.repeat(MAX_ID_LENGTH)] })).toBe(true);
        expect(accepts({ kind: 'sheet', delete: ['a'.repeat(MAX_ID_LENGTH + 1)] })).toBe(false);
        expect(accepts({ kind: 'sheet', delete: [''] })).toBe(false);
        expect(accepts({ kind: 'sheet', delete: [1] })).toBe(false);
        expect(accepts(record('merge', { id: 'b'.repeat(MAX_ID_LENGTH + 1) }))).toBe(false);
    });

    test('of a sheet hold no bracket', () => {
        for (const id of ['a[1', 'a]', '[']) {
            expect(accepts({ kind: 'sheet', delete: [id] })).toBe(false);
            expect(accepts(input({ sheet: id, cells: [[0, 0, null]] }))).toBe(false);
            expect(accepts(added({ id }))).toBe(false);
            expect(accepts({ kind: 'move', sheet: 's1', from: [0, 0, 0, 0], toSheet: id, toRow: 0, toColumn: 0 })).toBe(
                false,
            );
        }
        expect(accepts(record('merge', { id: 'a[1]', set: { rect: [0, 0, 1, 1] } }))).toBe(true);
    });

    test('are never a key that names an object prototype', () => {
        expect(accepts(record('merge', { id: '__proto__', set: { rect: [0, 0, 1, 1] } }))).toBe(false);
        const records = JSON.parse('{"merge":{"__proto__":{"rect":[0,0,1,1]}}}');
        expect(accepts(added({ records }))).toBe(false);
    });
});

describe('2. places', () => {
    test('are integers on the grid', () => {
        expect(accepts(input({ cells: [[LAST_ROW, LAST_COLUMN, null]] }))).toBe(true);
        for (const [row, column] of [
            [GRID_ROWS, 0],
            [0, GRID_COLUMNS],
            [-1, 0],
            [1.5, 0],
            [Number.NaN, 0],
            [Number.POSITIVE_INFINITY, 0],
            ['3', 0],
        ]) {
            expect(accepts(input({ cells: [[row, column, null]] }))).toBe(false);
        }
    });

    test('make ordered rectangles and spans', () => {
        expect(accepts({ kind: 'format', sheet: 's1', ranges: [[0, 0, 0, 0]], set: { bl: 1 } })).toBe(true);
        expect(accepts({ kind: 'format', sheet: 's1', ranges: [[1, 0, 0, 0]], set: { bl: 1 } })).toBe(false);
        expect(accepts({ kind: 'format', sheet: 's1', ranges: [[0, 1, 0, 0]], set: { bl: 1 } })).toBe(false);
        expect(accepts({ kind: 'format', sheet: 's1', ranges: [[0, 0, 0]], set: { bl: 1 } })).toBe(false);
        expect(accepts({ kind: 'format', sheet: 's1', lines: 'rows', spans: [[2, 1]], set: { hidden: 1 } })).toBe(
            false,
        );
        expect(
            accepts({ kind: 'format', sheet: 's1', lines: 'columns', spans: [[0, LAST_COLUMN]], set: { size: 9 } }),
        ).toBe(true);
        expect(
            accepts({ kind: 'format', sheet: 's1', lines: 'columns', spans: [[0, GRID_COLUMNS]], set: { size: 9 } }),
        ).toBe(false);
        expect(accepts({ kind: 'format', sheet: 's1', lines: 'rows', spans: [[0, LAST_ROW]], set: { size: 9 } })).toBe(
            true,
        );
    });

    test('in a cell list are sorted by column then row, no place twice', () => {
        const sorted = [
            [1, 0, null],
            [0, 1, null],
            [5, 1, null],
        ];
        expect(accepts(input({ cells: sorted }))).toBe(true);
        expect(accepts(input({ cells: [sorted[1], sorted[0]] }))).toBe(false);
        expect(accepts(input({ cells: [sorted[2], sorted[1]] }))).toBe(false);
        expect(accepts(input({ cells: [sorted[0], sorted[0]] }))).toBe(false);
        expect(
            accepts(
                added({
                    cells: [
                        [1, 0, { v: 1 }],
                        [0, 0, { v: 2 }],
                    ],
                }),
            ),
        ).toBe(false);
    });

    test('in runs are disjoint rectangles', () => {
        const run = (rect: number[]) => [rect, null];
        expect(accepts(input({ runs: [run([0, 0, 1, 1]), run([2, 0, 3, 1]), run([0, 2, 3, 2])] }))).toBe(true);
        expect(accepts(input({ runs: [run([0, 0, 1, 1]), run([1, 1, 3, 3])] }))).toBe(false);
        expect(accepts(input({ runs: [run([0, 0, 9, 9]), run([3, 3, 4, 4])] }))).toBe(false);
        expect(accepts(input({ runs: [run([3, 0, 3, 9]), run([0, 5, 9, 5])] }))).toBe(false);
        expect(accepts(input({ runs: [run([0, 0, 0, 0]), run([0, 0, 0, 0])] }))).toBe(false);
    });

    test('in an input a listed cell may lie inside a run, at every edge: runs land first, then cells', () => {
        const runs = [[[2, 3, 4, 5], null]];
        const listing = (row: number, column: number) => input({ runs, cells: [[row, column, { v: 1 }]] });
        for (const [row, column] of [
            [2, 3],
            [4, 3],
            [2, 5],
            [4, 5],
            [3, 4],
            [1, 4],
            [3, 6],
        ]) {
            expect(accepts(listing(row, column))).toBe(true);
        }
    });

    test('in an input of as many runs and cells as the budget holds are checked in milliseconds', () => {
        // Runs two rows tall down 160 columns, and the cells of the row below each run and of the column beside it.
        const count = 70_000;
        const runs = Array.from({ length: count }, (_, at) => {
            const [top, column] = [(at % 1_000) * 3, Math.floor(at / 1_000) * 2];
            return [[top, column, top + 1, column], null];
        });
        const cells = Array.from({ length: 2 * count }, (_, at) => {
            const [row, column] = [at % 1_000, Math.floor(at / 1_000)];
            return [column % 2 === 0 ? row * 3 + 2 : row, column, null];
        });
        const text = JSON.stringify(batchOf(input({ runs, cells })));
        expect(text.length).toBeLessThanOrEqual(MAX_BATCH_JSON);
        const started = performance.now();
        expect(readBatch(text)).not.toBeNull();
        expect(performance.now() - started).toBeLessThan(1_000);
    });

    test('in many runs are checked in about linear time', () => {
        const rows = Array.from({ length: 50_000 }, (_, row) => [[row, 0, row, LAST_COLUMN], null]);
        const started = performance.now();
        expect(accepts(input({ runs: rows }))).toBe(true);
        expect(accepts(input({ runs: [...rows, [[25_000, 7, 25_000, 7], null]] }))).toBe(false);
        expect(performance.now() - started).toBeLessThan(2_000);
    });

    test('of a move keep the block on the grid', () => {
        const move = (toRow: number, toColumn: number) => ({
            kind: 'move',
            sheet: 's1',
            from: [0, 0, 9, 1],
            toSheet: 's1',
            toRow,
            toColumn,
        });
        expect(accepts(move(GRID_ROWS - 10, GRID_COLUMNS - 2))).toBe(true);
        expect(accepts(move(GRID_ROWS - 9, 0))).toBe(false);
        expect(accepts(move(0, GRID_COLUMNS - 1))).toBe(false);
    });
});

describe('3. closed shapes', () => {
    test('refuse a key the type does not list', () => {
        for (const extra of [{ m: '1' }, { ct: { t: 'n' } }, { mc: { r: 0, c: 0 } }, { bl: 1 }, { spill: 1 }]) {
            expect(accepts(cell({ v: 1, ...extra }))).toBe(false);
        }
        expect(accepts({ ...cell({ v: 1 }), path: ['data', 0, 0] })).toBe(false);
        expect(accepts({ kind: 'format', sheet: 's1', ranges: [[0, 0, 0, 0]], set: { size: 9 } })).toBe(false);
        expect(
            accepts({
                kind: 'format',
                sheet: 's1',
                ranges: [[0, 0, 0, 0]],
                set: { bdt: { style: 1, color: '#000', w: 1 } },
            }),
        ).toBe(false);
        expect(accepts(record('merge', { set: { rect: [0, 0, 1, 1], extra: 1 } }))).toBe(false);
        expect(accepts(added({ fields: { name: 'S', order: 'a0', zoom: 1 } }))).toBe(false);
        expect(accepts({ ...added({}), extra: 1 })).toBe(false);
        expect(accepts({ kind: 'sheet', delete: ['s1'], extra: 1 })).toBe(false);
    });

    test('refuse a prototype key in place of a listed one', () => {
        expect(acceptsText('{"kind":"input","sheet":"s1","cells":[[0,0,{"v":1,"__proto__":{"f":"=1"}}]]}')).toBe(false);
        expect(acceptsText('{"kind":"sheet","delete":"s1","__proto__":{"add":{}}}')).toBe(false);
    });

    test('refuse a kind or a record type that does not exist', () => {
        expect(accepts({ kind: 'cells', sheet: 's1' })).toBe(false);
        expect(accepts({ kind: 'result', sheet: 's1', cells: [] })).toBe(false);
        expect(accepts(record('table', { set: { rect: [0, 0, 1, 1] } }))).toBe(false);
        expect(accepts(record('toString', {}))).toBe(false);
    });
});

describe('4. values and formulas', () => {
    test('a value is a finite number, a boolean or text within the bound', () => {
        for (const v of [0, -2.5, 1e300, true, false, '', 'x'.repeat(MAX_TEXT_LENGTH)])
            expect(accepts(cell({ v }))).toBe(true);
        for (const v of ['x'.repeat(MAX_TEXT_LENGTH + 1), null, [], {}]) expect(accepts(cell({ v }))).toBe(false);
        expect(acceptsText('{"kind":"input","sheet":"s1","cells":[[0,0,{"v":1e400}]]}')).toBe(false);
    });

    test('a value is never the negative zero, which a snapshot would read back as zero', () => {
        expect(acceptsText('{"kind":"input","sheet":"s1","cells":[[0,0,{"v":0}]]}')).toBe(true);
        expect(acceptsText('{"kind":"input","sheet":"s1","cells":[[0,0,{"v":-0}]]}')).toBe(false);
    });

    test('an error is a known error literal beside e: 1', () => {
        expect(accepts(cell({ v: '#DIV/0!', e: 1 }))).toBe(true);
        expect(accepts(cell({ v: '#BUSY!', e: 1 }))).toBe(true);
        expect(accepts(cell({ v: '#div/0!', e: 1 }))).toBe(false);
        expect(accepts(cell({ v: 'oops', e: 1 }))).toBe(false);
        expect(accepts(cell({ v: 7, e: 1 }))).toBe(false);
        expect(accepts(cell({ e: 1 }))).toBe(false);
        expect(accepts(cell({ v: '#N/A', e: 2 }))).toBe(false);
        expect(accepts(cell({ v: '#N/A' }))).toBe(true);
    });

    test('a formula starts with = and is at most 8,192 characters, parsed or not, where a text value is 131,072', () => {
        expect(accepts(cell({ f: '=1' }))).toBe(true);
        expect(accepts(cell({ f: '=(' }))).toBe(true);
        expect(accepts(cell({ f: `=${'1'.repeat(8191)}` }))).toBe(true);
        expect(accepts(cell({ f: `=${'1'.repeat(8192)}` }))).toBe(false);
        expect(accepts(cell({ v: 'x'.repeat(131_072) }))).toBe(true);
        expect(accepts(cell({ v: 'x'.repeat(131_073) }))).toBe(false);
        expect(accepts(cell({ f: '1' }))).toBe(false);
        expect(accepts(cell({ f: '' }))).toBe(false);
        expect(accepts(cell({ f: '=NOW()', v: 4, e: undefined }))).toBe(true);
        expect(accepts(cell({ f: '=1/0', v: '#DIV/0!', e: 1 }))).toBe(true);
    });

    test('an input lists each formula text once, and a cell names its text by index', () => {
        const filled = {
            texts: ['=R[-1]C+1', '=1'],
            runs: [[[0, 0, 9, 0], { f: 0 }]],
            cells: [[0, 1, { f: 1, v: 2 }]],
        };
        expect(accepts(input(filled))).toBe(true);
        // A text no cell names is refused, so an op has one form and no text a reader parses for nothing.
        expect(accepts(input({ ...filled, texts: ['=R[-1]C+1', '=1', '=2'] }))).toBe(false);
        expect(accepts(input({ texts: ['=1'], cells: [[0, 0, { v: 1 }]] }))).toBe(false);
        expect(
            accepts(
                input({
                    texts: ['=1', '=1'],
                    cells: [
                        [0, 0, { f: 0 }],
                        [1, 0, { f: 1 }],
                    ],
                }),
            ),
        ).toBe(false);
        // One text named twice does not stand for another named never.
        expect(
            accepts(
                input({
                    texts: ['=1', '=2'],
                    cells: [
                        [0, 0, { f: 0 }],
                        [1, 0, { f: 0 }],
                    ],
                }),
            ),
        ).toBe(false);
        expect(accepts(input({ ...filled, texts: ['=R[-1]C+1'] }))).toBe(false);
        expect(accepts(input({ ...filled, texts: undefined }))).toBe(false);
        expect(accepts(input({ texts: ['=1'], cells: [[0, 0, { f: -1 }]] }))).toBe(false);
        expect(accepts(input({ texts: ['=1'], cells: [[0, 0, { f: 0.5 }]] }))).toBe(false);
        expect(
            accepts(
                input({
                    texts: ['=1'],
                    cells: [
                        [0, 0, { f: 0 }],
                        [1, 0, { f: 0.5 }],
                    ],
                }),
            ),
        ).toBe(false);
        expect(
            accepts(
                input({
                    texts: ['=1'],
                    cells: [
                        [0, 0, { f: 0 }],
                        [1, 0, { f: -1 }],
                    ],
                }),
            ),
        ).toBe(false);
        expect(accepts(input({ texts: ['=1'], runs: [[[0, 0, 1, 1], { f: 1 }]] }))).toBe(false);
        expect(
            accepts(
                input({
                    texts: ['=1'],
                    cells: [
                        [0, 0, { f: 0 }],
                        [1, 0, { f: 1 }],
                    ],
                }),
            ),
        ).toBe(false);
        // The text is the cell's no more: a formula said in place is no input.
        expect(accepts(input({ cells: [[0, 0, { f: '=1' }]] }))).toBe(false);
        expect(accepts(input({ texts: [], cells: [[0, 0, { v: 1 }]] }))).toBe(false);
        expect(accepts(input({ texts: ['1'], cells: [[0, 0, { f: 0 }]] }))).toBe(false);
        expect(accepts(input({ texts: [`=${'1'.repeat(8192)}`], cells: [[0, 0, { f: 0 }]] }))).toBe(false);
        expect(accepts(input({ texts: [1], cells: [[0, 0, { f: 0 }]] }))).toBe(false);
    });

    test('a sheet add lists each formula text of all its sheets once, and a cell names its text by index', () => {
        const other = { ...SHEET, id: 's3', cells: [[0, 0, { f: '=A1*2' }] as const, [1, 0, { f: '=B1' }] as const] };
        const op = sheetsAdded(SHEET, other);
        expect(op.texts).toEqual(['=A1*2', '=B1']);
        expect(accepts(op)).toBe(true);
        const [first, second] = op.add;
        const withTexts = (texts: unknown, cells?: readonly (readonly unknown[])[]) => ({
            ...op,
            texts,
            add: [first, { ...second, cells: cells ? runsOf(cells) : second.cells }],
        });
        // A text no cell names, a text twice, an index past the list or not a count: each is refused.
        expect(accepts(withTexts(['=A1*2', '=B1', '=C1']))).toBe(false);
        expect(
            accepts(
                withTexts(
                    ['=A1*2', '=A1*2'],
                    [
                        [0, 0, { f: 0 }],
                        [1, 0, { f: 1 }],
                    ],
                ),
            ),
        ).toBe(false);
        expect(
            accepts(
                withTexts(
                    ['=A1*2', '=B1'],
                    [
                        [0, 0, { f: 0 }],
                        [1, 0, { f: 0 }],
                    ],
                ),
            ),
        ).toBe(false);
        expect(accepts(withTexts(['=A1*2', '=B1'], [[0, 0, { f: 2 }]]))).toBe(false);
        expect(
            accepts(
                withTexts(
                    ['=A1*2', '=B1'],
                    [
                        [0, 0, { f: 0 }],
                        [1, 0, { f: -1 }],
                    ],
                ),
            ),
        ).toBe(false);
        expect(
            accepts(
                withTexts(
                    ['=A1*2', '=B1'],
                    [
                        [0, 0, { f: 0 }],
                        [1, 0, { f: 1.5 }],
                    ],
                ),
            ),
        ).toBe(false);
        expect(accepts(withTexts(['=A1*2'], [[0, 0, { f: 0 }]]))).toBe(true);
        // The text is the cell's no more: a formula said in place, or with no texts to name, is no add.
        expect(accepts({ kind: 'sheet', add: [SHEET] })).toBe(false);
        expect(accepts({ ...op, texts: undefined })).toBe(false);
        expect(accepts(withTexts([], [[0, 0, { v: 1 }]]))).toBe(false);
        expect(accepts(withTexts(['1', '=B1']))).toBe(false);
        expect(accepts(withTexts([`=${'1'.repeat(8192)}`, '=B1']))).toBe(false);
        // A sheet with no formula needs no texts.
        expect(accepts(sheetsAdded({ ...SHEET, cells: [[0, 0, { v: 1 }]] }))).toBe(true);
    });

    test('rich text stands with neither a value nor a formula', () => {
        expect(
            accepts(cell({ s: [{ v: 'a' }, { v: 'b', bl: 1, it: 1, ff: 'Arial', fs: 11, fc: '#000', cl: 1, un: 1 }] })),
        ).toBe(true);
        expect(accepts(cell({ s: [{ v: 'a' }], v: 'a' }))).toBe(false);
        expect(accepts(cell({ s: [{ v: 'a' }], f: '=1' }))).toBe(false);
        expect(accepts(cell({ s: [{ v: 'a', bg: '#000' }] }))).toBe(false);
        expect(accepts(cell({ s: [{ bl: 1 }] }))).toBe(false);
        // A run's text is a string: an array has a length too, which the bound on the joined text would read.
        expect(accepts(cell({ s: [{ v: ['a'] }] }))).toBe(false);
        expect(accepts(input({ runs: [[[0, 0, 1, 1], { s: [{ v: ['a', 'b'] }] }]] }))).toBe(false);
        expect(accepts(added({ cells: [[0, 0, { s: [{ v: ['a'] }] }]] }))).toBe(false);
        expect(accepts(cell({ s: [{ v: 'x'.repeat(MAX_TEXT_LENGTH) }, { v: 'y' }] }))).toBe(false);
    });

    test('rich text has at most MAX_RUNS_PER_CELL runs, in an input and in a sheet add', () => {
        const runs = (count: number) => ({ s: Array.from({ length: count }, () => ({ v: 'a' })) });
        expect(accepts(cell(runs(MAX_RUNS_PER_CELL)))).toBe(true);
        expect(accepts(cell(runs(MAX_RUNS_PER_CELL + 1)))).toBe(false);
        expect(accepts(added({ cells: [[0, 0, runs(MAX_RUNS_PER_CELL)]] }))).toBe(true);
        expect(accepts(added({ cells: [[0, 0, runs(MAX_RUNS_PER_CELL + 1)]] }))).toBe(false);
    });

    test('a link and a quote prefix are content', () => {
        expect(accepts(cell({ v: 'x', link: { type: 'sheet', sheet: 's2' }, qp: 1 }))).toBe(true);
        expect(accepts(cell({ link: { type: 'email', address: 'a' } }))).toBe(false);
        expect(accepts(cell({ link: { type: 'webpage' } }))).toBe(false);
        expect(accepts(cell({ link: { type: 'sheet', address: 's2' } }))).toBe(false);
        expect(accepts(cell({ v: 'x', qp: true }))).toBe(false);
    });

    test.each(LINKS)('a link to %s is content and a format', (_, link) => {
        expect(accepts(cell({ v: 'x', link }))).toBe(true);
        expect(accepts({ kind: 'format', sheet: 's1', ranges: [[0, 0, 0, 0]], set: { link } })).toBe(true);
    });

    test.each(REFUSED_LINKS)('a link refuses %s', (_, link) => {
        expect(accepts(cell({ v: 'x', link }))).toBe(false);
        expect(accepts({ kind: 'format', sheet: 's1', ranges: [[0, 0, 0, 0]], set: { link } })).toBe(false);
    });

    test('spill stands only in a sheet add, on a value with no formula', () => {
        expect(accepts(added({ cells: [[0, 0, { v: 1, spill: 1 }]] }))).toBe(true);
        expect(accepts(added({ cells: [[0, 0, { f: '=1', v: 1, spill: 1 }]] }))).toBe(false);
        expect(accepts(added({ cells: [[0, 0, { v: 1, spill: true }]] }))).toBe(false);
        expect(accepts(added({ cells: [[0, 0, { spill: 1 }]] }))).toBe(false);
        expect(accepts(added({ cells: [[0, 0, { s: [{ v: 'a' }], spill: 1 }]] }))).toBe(false);
        expect(accepts(added({ cells: [[0, 0, { link: { type: 'sheet', sheet: 's1' }, spill: 1 }]] }))).toBe(false);
        expect(accepts(cell({ v: 1, spill: 1 }))).toBe(false);
    });

    test('no op sends a result, since every reader computes a clock cell', () => {
        expect(accepts({ kind: 'result', sheet: 's1', cells: [[0, 0, { f: '=RAND()', v: 0.5 }]] })).toBe(false);
    });
});

describe('5. input', () => {
    test('has at least one entry in runs or cells', () => {
        expect(accepts(input({}))).toBe(false);
        expect(accepts(input({ runs: [], cells: [] }))).toBe(false);
        expect(accepts(input({ runs: [[[0, 0, 0, 0], { v: 1 }]] }))).toBe(true);
        expect(accepts(input({ cells: [[0, 0, null]] }))).toBe(true);
    });

    test('empties a cell with null, so a cell that names no key or no rich run is refused', () => {
        expect(accepts(cell({}))).toBe(false);
        expect(accepts(cell({ s: [] }))).toBe(false);
        expect(accepts(input({ runs: [[[0, 0, 1, 1], {}]] }))).toBe(false);
        expect(accepts(added({ cells: [[0, 0, {}]] }))).toBe(false);
        expect(accepts(added({ cells: [[0, 0, { s: [] }]] }))).toBe(false);
        expect(accepts(cell({ qp: 1 }))).toBe(true);
    });
});

describe('6. format', () => {
    test('the rectangles of one cell format share no cell: its author subtracts', () => {
        const over = (ranges: number[][]) => accepts({ kind: 'format', sheet: 's1', ranges, set: { bl: 1 } });
        expect(
            over([
                [0, 0, 4, 4],
                [5, 0, 9, 4],
                [0, 5, 9, 5],
            ]),
        ).toBe(true);
        expect(
            over([
                [0, 0, 4, 4],
                [4, 4, 9, 9],
            ]),
        ).toBe(false);
        expect(
            over([
                [2, 2, 2, 2],
                [2, 2, 2, 2],
            ]),
        ).toBe(false);
        expect(
            over([
                [0, 3, LAST_ROW, 3],
                [7, 0, 7, LAST_COLUMN],
            ]),
        ).toBe(false);
        // The spans of a line format share no line either, and stand in the one form a lines op lists them in.
        const hide = (spans: unknown) => ({ kind: 'format', sheet: 's1', lines: 'rows', spans, set: { hidden: 1 } });
        expect(
            accepts(
                hide([
                    [0, 4],
                    [2, 6],
                ]),
            ),
        ).toBe(false);
        expect(
            accepts(
                hide([
                    [0, 4],
                    [5, 6],
                ]),
            ),
        ).toBe(false);
        expect(
            accepts(
                hide([
                    [6, 8],
                    [0, 4],
                ]),
            ),
        ).toBe(false);
        expect(
            accepts(
                hide([
                    [0, 4],
                    [6, 8],
                ]),
            ),
        ).toBe(true);
    });

    test('has exactly one of ranges or lines with spans', () => {
        const both = {
            kind: 'format',
            sheet: 's1',
            ranges: [[0, 0, 0, 0]],
            lines: 'rows',
            spans: [[0, 0]],
            set: { bl: 1 },
        };
        expect(accepts(both)).toBe(false);
        expect(accepts({ kind: 'format', sheet: 's1', set: { bl: 1 } })).toBe(false);
        expect(accepts({ kind: 'format', sheet: 's1', lines: 'rows', set: { hidden: 1 } })).toBe(false);
        expect(accepts({ kind: 'format', sheet: 's1', spans: [[0, 0]], set: { hidden: 1 } })).toBe(false);
        expect(accepts({ kind: 'format', sheet: 's1', lines: 'cols', spans: [[0, 0]], set: { hidden: 1 } })).toBe(
            false,
        );
    });

    test('names at least one range or span', () => {
        expect(accepts({ kind: 'format', sheet: 's1', ranges: [], set: { bl: 1 } })).toBe(false);
        expect(accepts({ kind: 'format', sheet: 's1', lines: 'rows', spans: [], set: { hidden: 1 } })).toBe(false);
    });

    test('never sets and clears one key', () => {
        const range = { kind: 'format', sheet: 's1', ranges: [[0, 0, 0, 0]] };
        expect(accepts({ ...range, set: { bl: 1 }, clear: ['bl'] })).toBe(false);
        expect(accepts({ ...range, set: { link: { type: 'sheet', sheet: 's2' } }, clear: ['link'] })).toBe(false);
        expect(accepts({ ...range, set: { bl: 1 }, clear: ['it'] })).toBe(true);
        const spans = { kind: 'format', sheet: 's1', lines: 'rows', spans: [[0, 0]] };
        expect(accepts({ ...spans, set: { hidden: 1 }, clear: ['hidden'] })).toBe(false);
        expect(accepts({ ...spans, set: { hidden: 1 }, clear: ['size'] })).toBe(true);
    });

    test('names at least one key', () => {
        const cells = { kind: 'format', sheet: 's1', ranges: [[0, 0, 0, 0]] };
        expect(accepts(cells)).toBe(false);
        expect(accepts({ ...cells, set: {} })).toBe(false);
        expect(accepts({ ...cells, clear: [] })).toBe(false);
        expect(accepts({ ...cells, set: {}, clear: ['bl'] })).toBe(true);
        expect(accepts({ ...cells, clear: ['link'] })).toBe(true);
        expect(accepts({ ...cells, clear: ['size'] })).toBe(false);
        expect(accepts({ ...cells, set: { link: { type: 'range', ref: { sheet: 's1', rect: [0, 0, 0, 0] } } } })).toBe(
            true,
        );
        const spans = { kind: 'format', sheet: 's1', lines: 'rows', spans: [[0, 0]] };
        expect(accepts({ ...spans, set: {} })).toBe(false);
        expect(accepts({ ...spans, clear: ['custom', 'hidden'] })).toBe(true);
        expect(accepts({ ...spans, clear: ['bl'] })).toBe(false);
        expect(accepts({ ...spans, set: { size: -1 } })).toBe(false);
        expect(accepts({ ...spans, set: { hidden: 0 } })).toBe(false);
    });

    test('sets look keys of their own types', () => {
        const set = (look: unknown) => ({ kind: 'format', sheet: 's1', ranges: [[0, 0, 0, 0]], set: look });
        const every = {
            ...{ bl: 1, it: 1, ff: 2, fs: 10, fc: '#123456', cl: 1, un: 1, fa: '0.00', ht: 1, vt: 2, tb: '2' },
            ...{ bg: 'rgb(1, 2, 3)', rt: 'vertical', bdt: { style: 13, color: '#fff' } },
        };
        expect(accepts(set(every))).toBe(true);
        expect(accepts(set({ rt: -90 }))).toBe(true);
        expect(accepts(set({ ff: 'Arial' }))).toBe(true);
        for (const bad of [
            { bl: 0 },
            { bl: true },
            { fs: '10' },
            { rt: 91 },
            { rt: 'up' },
            { fa: 'x'.repeat(MAX_SHORT_TEXT + 1) },
        ]) {
            expect(accepts(set(bad))).toBe(false);
        }
    });

    test('a border side is a known style ordinal and a color', () => {
        const side = (bdd: unknown) => ({ kind: 'format', sheet: 's1', ranges: [[0, 0, 0, 0]], set: { bdd } });
        expect(accepts(side({ style: 1, color: '#000' }))).toBe(true);
        expect(accepts(side({ style: 7, color: 'rgba(0, 0, 0, 0.5)' }))).toBe(true);
        for (const bad of [
            { style: 0, color: '#000' },
            { style: 14, color: '#000' },
            { style: 'thin', color: '#000' },
            { style: 1.5, color: '#000' },
            { style: 1, color: 'black' },
            { style: 1, color: '#00' },
            { style: 1 },
            { color: '#000' },
        ]) {
            expect(accepts(side(bad))).toBe(false);
        }
    });
});

describe('7. sheet', () => {
    test('has exactly one of add and delete', () => {
        expect(accepts({ ...sheetsAdded(SHEET), delete: ['s1'] })).toBe(false);
        expect(accepts({ kind: 'sheet' })).toBe(false);
        expect(accepts({ kind: 'sheet', delete: ['s1'] })).toBe(true);
        expect(accepts(sheetsAdded(SHEET))).toBe(true);
        // Texts belong to an add alone: with no sheet to name them, or on a delete, they are refused.
        expect(accepts({ kind: 'sheet', texts: ['=1'] })).toBe(false);
        expect(accepts({ kind: 'sheet', delete: ['s1'], texts: ['=1'] })).toBe(false);
    });

    test('lists its sheets: at least one, none twice, and never one sheet bare', () => {
        const other = { ...SHEET, id: 's3' };
        expect(accepts(sheetsAdded(SHEET, other))).toBe(true);
        expect(accepts(sheetsAdded(SHEET, SHEET))).toBe(false);
        expect(accepts(sheetsAdded())).toBe(false);
        expect(accepts({ kind: 'sheet', add: SHEET })).toBe(false);
        expect(accepts(sheetsAdded(SHEET, { ...other, cells: [[0, 0, {}]] }))).toBe(false);
        expect(accepts({ kind: 'sheet', delete: ['s1', 's2'] })).toBe(true);
        expect(accepts({ kind: 'sheet', delete: ['s1', 's1'] })).toBe(false);
        expect(accepts({ kind: 'sheet', delete: [] })).toBe(false);
        expect(accepts({ kind: 'sheet', delete: 's1' })).toBe(false);
        expect(accepts({ kind: 'sheet', delete: ['s1', 'a[1'] })).toBe(false);
    });
});

describe('8. record', () => {
    test('whole needs set with every required field of its type, none null', () => {
        expect(accepts(record('merge', { whole: 1, set: { rect: [0, 0, 1, 1] } }))).toBe(true);
        expect(accepts(record('merge', { whole: 1, set: {} }))).toBe(false);
        expect(accepts(record('merge', { whole: 1 }))).toBe(false);
        expect(accepts(record('merge', { whole: 1, set: { rect: null } }))).toBe(false);
        expect(accepts(record('merge', { whole: 2, set: { rect: [0, 0, 1, 1] } }))).toBe(false);
        expect(accepts(record('image', { whole: 1, set: { ...BOX, mediaName: 'a.png', angle: null } }))).toBe(false);
        expect(accepts(record('chart', { whole: 1, set: { ...BOX, ...SPEC } }))).toBe(true);
        expect(accepts(record('chart', { whole: 1, set: { ...BOX, specData: '{}' } }))).toBe(false);
    });

    test('set without whole names at least one field, and null clears only an optional one', () => {
        expect(accepts(record('merge', { set: {} }))).toBe(false);
        expect(accepts(record('merge', { set: { rect: [0, 0, 1, 1] } }))).toBe(true);
        expect(accepts(record('merge', { set: { rect: null } }))).toBe(false);
        expect(accepts(record('image', { set: { angle: null } }))).toBe(true);
        expect(accepts(record('image', { set: { mediaName: null } }))).toBe(false);
        expect(accepts(record('chart', { set: { fill: null, x: 10 } }))).toBe(true);
        expect(accepts(record('filterColumn', { set: { condition: null } }))).toBe(true);
        expect(accepts(record('merge', {}))).toBe(true);
    });

    test('of type sheet names its own sheet, always with a set and never whole', () => {
        const sheet = { kind: 'record', sheet: 's1', type: 'sheet', id: 's1' };
        expect(accepts({ ...sheet, set: { name: 'Sales' } })).toBe(true);
        expect(accepts({ ...sheet, id: 's2', set: { name: 'Sales' } })).toBe(false);
        expect(accepts({ ...sheet, whole: 1, set: { name: 'Sales', order: 'a0' } })).toBe(false);
        expect(accepts(sheet)).toBe(false);
        expect(accepts({ ...sheet, set: { order: null } })).toBe(false);
        expect(accepts({ ...sheet, set: { color: null, hide: 1 } })).toBe(true);
        expect(accepts({ ...sheet, set: { frozenRows: GRID_ROWS + 1 } })).toBe(false);
    });

    test('a filter column names a well-formed filter, over sorted disjoint rows', () => {
        const column = (fields: object) =>
            record('filterColumn', { whole: 1, set: { filter: 'f1', column: 2, rows: [], ...fields } });
        expect(accepts(column({}))).toBe(true);
        expect(accepts(column({ filter: '' }))).toBe(false);
        expect(accepts(column({ filter: 'f'.repeat(MAX_ID_LENGTH + 1) }))).toBe(false);
        expect(accepts(column({ filter: 7 }))).toBe(false);
        expect(
            accepts(
                column({
                    rows: [
                        [3, 4],
                        [6, 6],
                    ],
                }),
            ),
        ).toBe(true);
        expect(
            accepts(
                column({
                    rows: [
                        [3, 4],
                        [4, 6],
                    ],
                }),
            ),
        ).toBe(false);
        expect(
            accepts(
                column({
                    rows: [
                        [6, 6],
                        [3, 4],
                    ],
                }),
            ),
        ).toBe(false);
        expect(accepts(column({ condition: { name: 'byValue', values: ['a', 1] } }))).toBe(false);
        expect(accepts(column({ condition: { name: 'byValue', values: ['a'], extra: 1 } }))).toBe(false);
        expect(accepts(column({ condition: { values: ['a'] } }))).toBe(false);
        expect(accepts(record('filterColumn', { set: { filter: '' } }))).toBe(false);
    });

    test('an order key is at most MAX_ORDER_KEY', () => {
        const order = (key: string) =>
            record('validation', { whole: 1, set: { ranges: [RANGE], order: key, rule: RULE } });
        expect(accepts(order('a0'))).toBe(true);
        expect(accepts(order('a'))).toBe(false);
        expect(accepts(order(`a${'V'.repeat(MAX_ORDER_KEY - 1)}`))).toBe(true);
        expect(accepts(order(`a${'V'.repeat(MAX_ORDER_KEY)}`))).toBe(false);
        expect(accepts(order(''))).toBe(false);
        expect(
            accepts({
                kind: 'record',
                sheet: 's1',
                type: 'sheet',
                id: 's1',
                set: { order: 'a'.repeat(MAX_ORDER_KEY + 1) },
            }),
        ).toBe(false);
    });

    test('a conditional format is one of its kinds whole, its formula a stored key', () => {
        const rule = (fields: object) =>
            record('conditionalFormat', { whole: 1, set: { ranges: [RANGE], order: 'a0', ...fields } });
        const formula = (conditionValue: unknown[]) =>
            rule({ type: 'default', look: {}, conditionName: 'formula', conditionValue });
        const stops = [
            { color: '#fff', at: 'min' },
            { color: 'rgb(0,0,0)', at: 'max' },
        ];
        expect(accepts(rule({ type: 'colorGradation', stops }))).toBe(true);
        expect(accepts(rule({ type: 'colorGradation', stops, ranges: [] }))).toBe(false);
        expect(accepts(rule({ type: 'dataBar', look: { bg: '#f00' } }))).toBe(false);
        expect(accepts(rule({ type: 'default', look: ['#f00'], conditionName: 'equal', conditionValue: [1] }))).toBe(
            false,
        );
        expect(accepts(rule({ type: 'default', look: {}, conditionName: 'nearly', conditionValue: [1] }))).toBe(false);
        expect(accepts(formula(['=A1>1']))).toBe(true);
        expect(accepts(formula(['A1>1']))).toBe(false);
        expect(accepts(formula([`=${'1'.repeat(8191)}`]))).toBe(true);
        expect(accepts(formula([`=${'1'.repeat(8192)}`]))).toBe(false);
    });

    test('a conditional format changes only whole, so a field edit never leaves a rule of no kind', () => {
        for (const set of [
            { look: { bg: '#0f0' } },
            { conditionValue: ['A1>1'] },
            { conditionName: 'formula' },
            { conditionValue: [6] },
            { type: 'dataBar' },
        ]) {
            expect(accepts(record('conditionalFormat', { set }))).toBe(false);
        }
        expect(accepts(record('conditionalFormat', {}))).toBe(true);
    });

    test('a validation rule is written whole, as one field of its record', () => {
        expect(accepts(record('validation', { set: { rule: RULE } }))).toBe(true);
        expect(accepts(record('validation', { set: { rule: { ...RULE, help: 'Pick one', reject: 1 } } }))).toBe(true);
        expect(accepts(record('validation', { set: { rule: { type: 'list' } } }))).toBe(false);
        expect(accepts(record('validation', { set: { rule: null } }))).toBe(false);
    });

    test.each(RULES)('a validation holds %s, made whole or set as its rule', (_, rule) => {
        expect(accepts(record('validation', { whole: 1, set: { ranges: [RANGE], order: 'a0', rule } }))).toBe(true);
        expect(accepts(record('validation', { set: { rule } }))).toBe(true);
    });

    test.each(REFUSED_RULES)('a validation refuses %s', (_, rule) => {
        expect(accepts(record('validation', { whole: 1, set: { ranges: [RANGE], order: 'a0', rule } }))).toBe(false);
        expect(accepts(record('validation', { set: { rule } }))).toBe(false);
    });

    test.each(FORMATS)('a conditional format holds %s', (_, fields) => {
        expect(
            accepts(record('conditionalFormat', { whole: 1, set: { ranges: [RANGE], order: 'a0', ...fields } })),
        ).toBe(true);
    });

    test.each(REFUSED_FORMATS)('a conditional format refuses %s', (_, fields) => {
        expect(
            accepts(record('conditionalFormat', { whole: 1, set: { ranges: [RANGE], order: 'a0', ...fields } })),
        ).toBe(false);
    });

    test('an image names a media file and never a path', () => {
        expect(accepts(record('image', { set: { mediaName: 'a.png' } }))).toBe(true);
        expect(accepts(record('image', { set: { mediaName: 'x'.repeat(MAX_SHORT_TEXT) } }))).toBe(true);
        for (const mediaName of [
            '',
            '.',
            '..',
            '../a.png',
            'a/b.png',
            'a\\b',
            'a\nb',
            'x'.repeat(MAX_SHORT_TEXT + 1),
        ]) {
            expect(accepts(record('image', { set: { mediaName } }))).toBe(false);
        }
    });

    test('an image holds a crop as the one text the writer writes and a flip as 1, and null clears each', () => {
        const picture = { ...BOX, mediaName: 'a.png' };
        const changed = (set: object) => accepts(record('image', { set }));
        expect(
            accepts(record('image', { whole: 1, set: { ...picture, crop: '0.21189 0 0 -0.5', flipH: 1, flipV: 1 } })),
        ).toBe(true);
        for (const set of [{ crop: '0 0.1 0 0' }, { flipH: 1 }, { crop: null }, { flipH: null, flipV: null }]) {
            expect(changed(set)).toBe(true);
        }
        for (const crop of ['', '0 0 0 0', '0.5 0 0.5 0', '1e-1 0 0 0', '0.1 0 0', ' 0.1 0 0 0', 0.1, [0.1, 0, 0, 0]]) {
            expect(changed({ crop })).toBe(false);
        }
        for (const flip of [0, true, false, '1', 2]) {
            expect([changed({ flipH: flip }), changed({ flipV: flip })]).toEqual([false, false]);
        }
        expect(accepts(record('image', { whole: 1, set: { ...picture, crop: null } }))).toBe(false);
        expect(accepts(record('chart', { set: { crop: '0.1 0 0 0' } }))).toBe(false);
    });

    test('a floating box is finite', () => {
        expect(acceptsText('{"kind":"record","sheet":"s1","type":"image","id":"i1","set":{"x":1e400}}')).toBe(false);
        expect(accepts(record('chart', { set: { strokeStyle: 'wavy' } }))).toBe(false);
        expect(accepts(record('chart', { set: { index: '' } }))).toBe(false);
    });

    test('a chart takes every look field, each of its own type', () => {
        expect(accepts(record('chart', { set: FLAT_CHART_LOOK }))).toBe(true);
        expect(accepts(record('chart', { set: { ...FLAT_CHART_LOOK, seriesFillStyle: 'none' } }))).toBe(true);
        for (const set of [
            { corners: 'square' },
            { axisColor: 7 },
            { axisWidth: '2' },
            { axisStyle: 'wavy' },
            { seriesFillStyle: 'dots' },
            { seriesStrokeWidth: 'wide' },
        ]) {
            expect([set, accepts(record('chart', { set }))]).toEqual([set, false]);
        }
    });

    test('a chart spec holds at most MAX_CHART_SPEC_BYTES over all its parts, made or changed', () => {
        const half = 'x'.repeat(MAX_CHART_SPEC_BYTES / 2);
        const whole = (set: object) => record('chart', { whole: 1, set: { ...BOX, ...SPEC, ...set } });
        expect(accepts(whole({ specData: half, specPlots: half.slice(4 * 8) }))).toBe(true);
        expect(accepts(whole({ specData: half, specPlots: half }))).toBe(false);
        expect(accepts(record('chart', { set: { specData: half, specPlots: half } }))).toBe(true);
        expect(accepts(record('chart', { set: { specData: half, specPlots: `${half}x` } }))).toBe(false);
        expect(
            isSheetContent({ ...SHEET, records: { chart: { c1: { ...BOX, ...SPEC, specData: `${half}${half}` } } } }),
        ).toBe(false);
    });

    test('a rule holds at most MAX_RULE_RANGES ranges', () => {
        const ranges = (count: number) => Array.from({ length: count }, () => RANGE);
        const validation = (count: number) =>
            record('validation', { whole: 1, set: { ranges: ranges(count), order: 'a0', rule: RULE } });
        expect(accepts(validation(MAX_RULE_RANGES))).toBe(true);
        expect(accepts(validation(MAX_RULE_RANGES + 1))).toBe(false);
        const rule = record('conditionalFormat', {
            whole: 1,
            set: {
                ...{ ranges: ranges(MAX_RULE_RANGES + 1), order: 'a0', type: 'default', look: {} },
                ...{ conditionName: 'equal', conditionValue: [1] },
            },
        });
        expect(accepts(rule)).toBe(false);
    });

    test('a rule range is a rectangle, and a conditional format holds no condition range', () => {
        const rect = [0, 0, 5, 0];
        const old = { row: [0, 5], column: [0, 0] };
        const validation = (ranges: unknown[]) => ({ ranges, order: 'a0', rule: RULE });
        const rule = { ranges: [rect], order: 'a0', type: 'default', look: {}, conditionName: 'equal' };
        const format = { ...rule, conditionValue: [1] };
        const stored = (records: object) => isSheetContent({ ...SHEET, records });
        expect(accepts(record('validation', { whole: 1, set: validation([rect]) }))).toBe(true);
        expect(accepts(record('validation', { set: { ranges: [rect] } }))).toBe(true);
        expect(accepts(record('conditionalFormat', { whole: 1, set: format }))).toBe(true);
        expect(stored({ validation: { v1: validation([rect]) }, conditionalFormat: { cf1: format } })).toBe(true);
        for (const range of [old, [5, 0, 0, 0], [0, 0, GRID_ROWS, 0], [0, 0, 5]]) {
            expect(accepts(record('validation', { whole: 1, set: validation([range]) }))).toBe(false);
            expect(accepts(record('validation', { set: { ranges: [range] } }))).toBe(false);
            expect(accepts(record('conditionalFormat', { whole: 1, set: { ...format, ranges: [range] } }))).toBe(false);
            expect(stored({ validation: { v1: validation([range]) } })).toBe(false);
            expect(stored({ conditionalFormat: { cf1: { ...format, ranges: [range] } } })).toBe(false);
        }
        for (const conditionRange of [[], [rect], [old]]) {
            expect(accepts(record('conditionalFormat', { whole: 1, set: { ...format, conditionRange } }))).toBe(false);
            expect(stored({ conditionalFormat: { cf1: { ...format, conditionRange } } })).toBe(false);
        }
    });

    test('a rule value is text of at most MAX_TEXT_LENGTH', () => {
        const long = 'x'.repeat(MAX_TEXT_LENGTH);
        const rule = (conditionValue: unknown[]) =>
            record('conditionalFormat', {
                whole: 1,
                set: {
                    ranges: [RANGE],
                    order: 'a0',
                    type: 'default',
                    look: {},
                    conditionName: 'equal',
                    conditionValue,
                },
            });
        expect(accepts(rule([long, 1]))).toBe(true);
        expect(accepts(rule([`${long}x`]))).toBe(false);
    });
});

describe('9. a sheet name', () => {
    test('follows Excel rule', () => {
        const rename = (name: unknown) => ({ kind: 'record', sheet: 's1', type: 'sheet', id: 's1', set: { name } });
        expect(accepts(rename('Q1 sales'))).toBe(true);
        expect(accepts(rename('x'.repeat(31)))).toBe(true);
        for (const name of ['', ' ', '\n', 'x'.repeat(32), 'a:b', 'a[1]', "'a", "a'", 'a/b', 'a?', 'a*', 'a\\b', 3]) {
            expect(accepts(rename(name))).toBe(false);
            expect(accepts(added({ fields: { name, order: 'a0' } }))).toBe(false);
        }
    });
});

describe('10. lines', () => {
    test('the spans end on the grid of their axis', () => {
        expect(accepts(lines({ spans: [[GRID_ROWS - 3, GRID_ROWS - 1]] }))).toBe(true);
        expect(accepts(lines({ spans: [[GRID_ROWS - 3, GRID_ROWS]] }))).toBe(false);
        expect(accepts(lines({ rows: false, spans: [[GRID_COLUMNS - 1, GRID_COLUMNS - 1]] }))).toBe(true);
        expect(accepts(lines({ rows: false, spans: [[GRID_COLUMNS, GRID_COLUMNS]] }))).toBe(false);
        expect(
            accepts(
                lines({
                    rows: false,
                    spans: [
                        [0, 0],
                        [GRID_COLUMNS - 1, GRID_COLUMNS],
                    ],
                }),
            ),
        ).toBe(false);
        expect(accepts(lines({ spans: [[-1, 0]] }))).toBe(false);
        expect(accepts(lines({ spans: [[0.5, 1]] }))).toBe(false);
        expect(accepts(lines({ rows: 1 }))).toBe(false);
        expect(accepts(lines({ insert: 'yes' }))).toBe(false);
    });

    test('the spans stand in one form: at least one, each in order, ascending, no two sharing a line or touching', () => {
        expect(
            accepts(
                lines({
                    spans: [
                        [3, 5],
                        [9, 9],
                    ],
                }),
            ),
        ).toBe(true);
        expect(
            accepts(
                lines({
                    spans: [
                        [0, 0],
                        [2, 2],
                        [4, 4],
                    ],
                }),
            ),
        ).toBe(true);
        expect(accepts(lines({ spans: [] }))).toBe(false);
        expect(accepts(lines({ spans: [[5, 3]] }))).toBe(false);
        expect(
            accepts(
                lines({
                    spans: [
                        [9, 9],
                        [3, 5],
                    ],
                }),
            ),
        ).toBe(false);
        expect(
            accepts(
                lines({
                    spans: [
                        [3, 5],
                        [5, 9],
                    ],
                }),
            ),
        ).toBe(false);
        expect(
            accepts(
                lines({
                    spans: [
                        [3, 5],
                        [4, 4],
                    ],
                }),
            ),
        ).toBe(false);
        expect(
            accepts(
                lines({
                    spans: [
                        [3, 5],
                        [6, 9],
                    ],
                }),
            ),
        ).toBe(false);
        expect(
            accepts(
                lines({
                    spans: [
                        [3, 5],
                        [3, 5],
                    ],
                }),
            ),
        ).toBe(false);
        expect(accepts(lines({ spans: [[3, 5, 7]] }))).toBe(false);
        expect(accepts(lines({ spans: [3, 5] }))).toBe(false);
        expect(accepts(lines({ spans: [[3, 5], null] }))).toBe(false);
    });

    test('an op in the single-span form the list form replaced is no op', () => {
        const old = { kind: 'lines', sheet: 's1', rows: true, insert: true, index: 5, count: 1 };
        expect(accepts(old)).toBe(false);
        expect(accepts({ ...old, spans: [[5, 5]] })).toBe(false);
        expect(accepts(lines({ like: 4 }))).toBe(false);
    });

    test('the most spans an axis can list is every other line of it', () => {
        const everyOther = (lines: number) => Array.from({ length: lines / 2 }, (_, at) => [2 * at, 2 * at]);
        expect(accepts(lines({ insert: false, spans: everyOther(GRID_ROWS) }))).toBe(true);
        expect(accepts(lines({ insert: false, rows: false, spans: everyOther(GRID_COLUMNS) }))).toBe(true);
        expect(accepts(lines({ insert: false, rows: false, spans: everyOther(GRID_COLUMNS + 2) }))).toBe(false);
    });

    test('like stands only on an insert, as the line before or the line after', () => {
        expect(accepts(lines({ like: 'before' }))).toBe(true);
        expect(accepts(lines({ like: 'after' }))).toBe(true);
        expect(accepts(lines({ like: 'beside' }))).toBe(false);
        expect(accepts(lines({ insert: false, like: 'before' }))).toBe(false);
        expect(accepts(lines({ spans: [[0, 0]], like: 'before' }))).toBe(true);
    });
});

describe('11. the batch budget', () => {
    const text = 'x'.repeat(100_000);
    const cells = Array.from({ length: Math.ceil(MAX_BATCH_JSON / text.length) }, (_, row) => [row, 0, { v: text }]);
    // A batch of one sheet op whose text is `length` code units long, padded where the parse drops it.
    const padded = (length: number) => {
        const batch = JSON.stringify(batchOf({ kind: 'sheet', delete: ['s1'] }));
        return `${batch}${' '.repeat(length - batch.length)}`;
    };

    test('refuses a text past MAX_BATCH_JSON as it is written, to the code unit', () => {
        expect(read(batchOf(input({ cells })))).toBeNull();
        const sized = (length: number) => {
            const last = (v: string) => batchOf(input({ cells: [...cells.slice(0, -1), [cells.length, 0, { v }]] }));
            return read(last('x'.repeat(length - JSON.stringify(last('')).length)));
        };
        expect(sized(MAX_BATCH_JSON)).not.toBeNull();
        expect(sized(MAX_BATCH_JSON + 1)).toBeNull();
        expect(readBatch(padded(MAX_BATCH_JSON))).not.toBeNull();
        expect(readBatch(padded(MAX_BATCH_JSON + 1))).toBeNull();
    });

    test('counts code units, not bytes: a text at the cap with a wide character in it reads', () => {
        const batch = JSON.stringify(batchOf(input({ cells: [[0, 0, { v: '漢' }]] })));
        const text = `${batch}${' '.repeat(MAX_BATCH_JSON - batch.length)}`;
        expect(new TextEncoder().encode(text).length).toBeGreaterThan(MAX_BATCH_JSON);
        expect(readBatch(text)).not.toBeNull();
    });

    test('counts a sheet add like any op, its content too', () => {
        expect(read(batchOf(added({ cells })))).toBeNull();
        expect(read(batchOf(added({ cells: cells.slice(0, -1) })))).not.toBeNull();
    });

    test('weighs the text, not what the parse makes of it, such as a short number, padding or a repeated key', () => {
        const big = Array.from({ length: 500_000 }, (_, row) => [row, 0, { v: 1e20 }]);
        const exponents = JSON.stringify(batchOf(input({ cells: big })));
        expect(exponents.length).toBeGreaterThan(MAX_BATCH_JSON);
        expect(readBatch(exponents.replaceAll('100000000000000000000', '1e20'))).not.toBeNull();
        const batch = JSON.stringify(batchOf());
        expect(readBatch(batch.replace('"ops":', `"ops":${' '.repeat(MAX_BATCH_JSON)}`))).toBeNull();
        const repeated = (count: number) =>
            `{"g":0,"now":1,"seed":0,"ops":[{"kind":"sheet"${',"delete":["s1"]'.repeat(count)}}]}`;
        expect(readBatch(repeated(1_000_000))).not.toBeNull();
        expect(readBatch(repeated(1_200_000))).toBeNull();
    });

    test('refuses a text past the budget unparsed, so a forged 60 MB entry costs nothing', async () => {
        const forged = [
            `[${'{},'.repeat(20_000_000)}{}]`,
            `{"g":0,"now":1,"seed":0,"ops":[${'{},'.repeat(20_000_000)}{}]}`,
        ];
        const parse = spyOn(JSON, 'parse');
        try {
            for (const text of forged) expect(readBatch(text)).toBeNull();
            expect(parse).not.toHaveBeenCalled();
        } finally {
            parse.mockRestore();
        }
        // Nor is it read: a walk of its text costs about what reading an honest batch of a sixth of its size does.
        const cells = Array.from({ length: 500_000 }, (_, row) => [row, 0, { v: 1 }]);
        const honest = JSON.stringify(batchOf(input({ cells })));
        expect(readBatch(honest)).not.toBeNull();
        for (const text of forged) {
            const ratio = await costRatio({ run: () => readBatch(text) }, { run: () => readBatch(honest) });
            expect(ratio).toBeLessThan(0.01);
        }
    });

    test('leaves how many sheets a batch adds to the book, which weighs them', () => {
        const adds = Array.from({ length: MAX_SHEETS + 1 }, (_, index) =>
            added({ id: `s${index}`, fields: { name: `n${index}`, order: 'a0' } }),
        );
        expect(read(batchOf(...adds))).not.toBeNull();
    });
});

describe('12. a reorder and a copy', () => {
    const reorder = (fields: object) => ({
        kind: 'reorder',
        sheet: 's1',
        rect: [0, 0, 2, 5],
        rows: true,
        order: [1, 2, 0],
        ...fields,
    });
    const copy = (fields: object) => ({ kind: 'sheet', copy: 's1', id: 's2', order: 'a1', ...fields });

    test('a reorder lists every line of its rectangle once, along its axis', () => {
        expect(accepts(reorder({}))).toBe(true);
        expect(accepts(reorder({ rows: false, order: [5, 4, 3, 2, 1, 0] }))).toBe(true);
        expect(accepts(reorder({ order: [1, 0] }))).toBe(false);
        expect(accepts(reorder({ order: [1, 2, 0, 3] }))).toBe(false);
        expect(accepts(reorder({ rows: false }))).toBe(false);
        expect(accepts(reorder({ order: [1, 1, 0] }))).toBe(false);
        expect(accepts(reorder({ order: [1, 2, 3] }))).toBe(false);
        expect(accepts(reorder({ order: [1, 2, -1] }))).toBe(false);
        expect(accepts(reorder({ order: [1, 2, 0.5] }))).toBe(false);
        expect(accepts(reorder({ order: [1, 2, '0'] }))).toBe(false);
        expect(accepts(reorder({ order: {} }))).toBe(false);
    });

    test('a reorder that leaves every line where it stands is no op: an op has one form', () => {
        expect(accepts(reorder({ order: [0, 1, 2] }))).toBe(false);
        expect(accepts(reorder({ rect: [4, 4, 4, 9], order: [0] }))).toBe(false);
    });

    test('a reorder keeps the closed shape: its rectangle on the grid and no key past its own', () => {
        expect(accepts(reorder({ rect: [0, 0, GRID_ROWS, 0], order: [1, 0] }))).toBe(false);
        expect(accepts(reorder({ rows: 1 }))).toBe(false);
        expect(accepts(reorder({ like: 'before' }))).toBe(false);
        expect(accepts(reorder({ sheet: 'a[b' }))).toBe(false);
    });

    test('a copy names a sheet and a new id, short enough for every id it mints, and an order key', () => {
        expect(accepts(copy({}))).toBe(true);
        expect(accepts(copy({ id: 'x'.repeat(MAX_ID_LENGTH - 9) }))).toBe(true);
        expect(accepts(copy({ id: 'x'.repeat(MAX_ID_LENGTH - 8) }))).toBe(false);
        expect(accepts(copy({ id: 's1' }))).toBe(false);
        expect(accepts(copy({ id: 'a]' }))).toBe(false);
        expect(accepts(copy({ order: 'not a key' }))).toBe(false);
        expect(accepts(copy({ name: 'Copy' }))).toBe(false);
        expect(accepts(copy({ add: [] }))).toBe(false);
        expect(accepts({ kind: 'sheet', copy: 's1', order: 'a1' })).toBe(false);
    });

    test('a copy is the one op of its batch: every reader builds it whole, so pairs of copies and deletes cannot pile up', () => {
        const remove = { kind: 'sheet', delete: ['s2'] };
        expect(read(batchOf(copy({})))).not.toBeNull();
        expect(read(batchOf(copy({}), remove))).toBeNull();
        expect(read(batchOf(reorder({}), copy({})))).toBeNull();
        expect(read(batchOf(copy({}), copy({ id: 's3' })))).toBeNull();
    });

    test(`a forged reorder at the budget reads: a whole column of ${GRID_ROWS} rows, and a 16 MB batch of them`, () => {
        const reversed = Array.from({ length: GRID_ROWS }, (_, at) => GRID_ROWS - 1 - at);
        const whole = JSON.stringify(batchOf(reorder({ rect: [0, 0, GRID_ROWS - 1, LAST_COLUMN], order: reversed })));
        // Two of them are past the bound; as many smaller ones as fit are read whole.
        const quarter = Array.from({ length: GRID_ROWS / 4 }, (_, at) => GRID_ROWS / 4 - 1 - at);
        const op = reorder({ rect: [0, 0, GRID_ROWS / 4 - 1, LAST_COLUMN], order: quarter });
        const many = Array.from({ length: Math.floor(MAX_BATCH_JSON / JSON.stringify(op).length) }, () => op);
        const sixteen = JSON.stringify(batchOf(...many));
        expect(whole.length).toBeLessThan(MAX_BATCH_JSON);
        expect(sixteen.length).toBeLessThanOrEqual(MAX_BATCH_JSON);
        expect(sixteen.length).toBeGreaterThan(MAX_BATCH_JSON * 0.9);
        expect(readBatch(whole)).not.toBeNull();
        expect(readBatch(sixteen)).not.toBeNull();
    });
});

describe('the sheet content', () => {
    test('has its cells in runs down the columns, ascending, inside the grid, no cell twice', () => {
        const runs = (cells: unknown[], texts?: string[]) =>
            accepts({ kind: 'sheet', ...(texts && { texts }), add: [{ ...SHEET, records: {}, cells }] });
        expect(
            runs([
                [0, 0, 1, 'a', true],
                [0, 5, 2],
                [3, LAST_ROW, 3],
            ]),
        ).toBe(true);
        // Two runs that touch are one run, so an op has one form.
        expect(
            runs([
                [0, 0, 1],
                [0, 1, 2],
            ]),
        ).toBe(false);
        expect(
            runs([
                [0, 0, 1],
                [0, 2, 2],
                [1, 3, 3],
            ]),
        ).toBe(true);
        expect(
            runs([
                [0, 0, 1, 2],
                [0, 1, 3],
            ]),
        ).toBe(false);
        expect(
            runs([
                [0, 5, 1],
                [0, 0, 2],
            ]),
        ).toBe(false);
        expect(
            runs([
                [1, 0, 1],
                [0, 0, 2],
            ]),
        ).toBe(false);
        expect(runs([[0, LAST_ROW, 1, 2]])).toBe(false);
        expect(runs([[LAST_COLUMN + 1, 0, 1]])).toBe(false);
        for (const run of [[0, 0], [0], [], [0, 0.5, 1], [-1, 0, 1], [0, '0', 1], 7, { 0: 0, 1: 0, 2: 1 }]) {
            expect(runs([run])).toBe(false);
        }
    });

    test('has each cell of a run a value, a formula by index with its value, or a record', () => {
        const cell = (held: unknown, texts = ['=1']) =>
            accepts({
                kind: 'sheet',
                texts,
                add: [
                    {
                        ...SHEET,
                        records: {},
                        cells: [
                            [0, 0, held],
                            [1, 0, [0]],
                        ],
                    },
                ],
            });
        expect(cell(0)).toBe(true);
        expect(cell([0, 2])).toBe(true);
        expect(cell([0, '#N/A', 1])).toBe(true);
        expect(cell({ v: 1, link: { type: 'sheet', sheet: 's1' } })).toBe(true);
        expect(cell({ f: 0, v: 2, qp: 1 })).toBe(true);
        for (const held of [null, [], [1], [0.5], [0, null], [0, 2, 1], [0, '#N/A', 2], [0, '#N/A', 1, 1], [0, {}]]) {
            expect(cell(held)).toBe(false);
        }
        expect(cell('x'.repeat(MAX_TEXT_LENGTH))).toBe(true);
        expect(cell('x'.repeat(MAX_TEXT_LENGTH + 1))).toBe(false);
        expect(cell({ f: 1, v: 2 })).toBe(false);
        expect(cell({ f: '=1', v: 2 })).toBe(false);
        expect(cell({ v: 1, x: 1 })).toBe(false);
    });

    test('has each cell in the one form a workbook writes: a record only for what no shorter form says', () => {
        const cell = (held: unknown) =>
            accepts({ kind: 'sheet', texts: ['=1'], add: [{ ...SHEET, records: {}, cells: [[0, 0, [0], held]] }] });
        for (const held of [{ v: 1 }, { v: 'a' }, { f: 0 }, { f: 0, v: 2 }, { f: 0, v: '#N/A', e: 1 }]) {
            expect(cell(held)).toBe(false);
        }
        const link = { type: 'sheet', sheet: 's1' };
        for (const held of [
            { v: '#N/A', e: 1 },
            { v: 1, spill: 1 },
            { v: 'a', qp: 1 },
            { f: 0, v: 2, link },
            { s: [{ v: 'a' }] },
        ]) {
            expect(cell(held)).toBe(true);
        }
    });

    test('refuses the old per-cell form, which would read as runs across the rows', () => {
        const old = (cells: unknown[], texts?: string[]) =>
            accepts({ kind: 'sheet', ...(texts && { texts }), add: [{ ...SHEET, records: {}, cells }] });
        expect(
            old([
                [0, 0, { v: 'A1' }],
                [1, 0, { v: 'A2' }],
            ]),
        ).toBe(false);
        expect(old([[3, 2, { f: 0, v: 2 }]], ['=1+1'])).toBe(false);
    });

    test('is valid whole', () => {
        expect(isSheetContent(SHEET)).toBe(true);
        expect(isSheetContent(JSON.parse(JSON.stringify(SHEET)))).toBe(true);
        expect(isSheetContent({ ...SHEET, records: {} })).toBe(true);
        expect(isSheetContent({ ...SHEET, looks: [], bands: [] })).toBe(true);
    });

    test('needs every one of its fields', () => {
        for (const key of Object.keys(SHEET)) {
            expect(isSheetContent(Object.fromEntries(Object.entries(SHEET).filter(([field]) => field !== key)))).toBe(
                false,
            );
        }
    });

    test('has well-formed bands: ascending, look indexes in range', () => {
        const bands = (list: number[]) => isSheetContent({ ...SHEET, bands: list });
        expect(bands([0, 0])).toBe(true);
        expect(bands([0, 1, 0, 2])).toBe(true);
        expect(bands([0, 1, 0, 3])).toBe(false);
        expect(bands([0, 1, 0, -1])).toBe(false);
        expect(bands([0, 2, 5, 1, 5, 2])).toBe(false);
        expect(bands([0, 2, 5, 1, 4, 2])).toBe(false);
        expect(bands([0, 1, GRID_ROWS, 1])).toBe(false);
        expect(bands([3, 0, 3, 0])).toBe(false);
        expect(bands([3, 0, 2, 0])).toBe(false);
        expect(bands([GRID_COLUMNS, 0])).toBe(false);
        expect(bands([0, 2, 0, 1])).toBe(false);
        expect(bands([0, 1, 0, 1, 7])).toBe(false);
        expect(bands([0, 1.5, 0, 1])).toBe(false);
        expect(bands([0, -1])).toBe(false);
    });

    test('has looks of the look keys only', () => {
        expect(isSheetContent({ ...SHEET, looks: [{ bl: 1 }, { v: 1 }] })).toBe(false);
        expect(isSheetContent({ ...SHEET, looks: [{ link: { type: 'sheet', sheet: 's1' } }] })).toBe(false);
    });

    test('has line runs ascending and disjoint', () => {
        const rows = (list: unknown) => isSheetContent({ ...SHEET, rows: list });
        expect(
            rows([
                [[0, 3], { size: 3 }],
                [[4, 4], { hidden: 1 }],
            ]),
        ).toBe(true);
        expect(
            rows([
                [[0, 3], { size: 3 }],
                [[3, 4], { hidden: 1 }],
            ]),
        ).toBe(false);
        expect(
            rows([
                [[4, 4], { size: 3 }],
                [[0, 3], { hidden: 1 }],
            ]),
        ).toBe(false);
        expect(rows([[[0, 3], { bl: 1 }]])).toBe(false);
        expect(isSheetContent({ ...SHEET, columns: [[[0, GRID_COLUMNS], { size: 3 }]] })).toBe(false);
    });

    test('has at most MAX_STYLE_RUNS looks', () => {
        expect(isSheetContent({ ...SHEET, looks: new Array(MAX_STYLE_RUNS).fill({}), bands: [] })).toBe(true);
        expect(isSheetContent({ ...SHEET, looks: new Array(MAX_STYLE_RUNS + 1).fill({}), bands: [] })).toBe(false);
    });

    test('has at most MAX_RECORDS_PER_TYPE records of each type', () => {
        const comments = (count: number) =>
            Object.fromEntries(Array.from({ length: count }, (_, index) => [`c${index}`, { row: 0, column: 0 }]));
        const merges = { m1: { rect: [0, 0, 1, 1] } };
        expect(accepts(added({ records: { comment: comments(MAX_RECORDS_PER_TYPE), merge: merges } }))).toBe(true);
        expect(accepts(added({ records: { comment: comments(MAX_RECORDS_PER_TYPE + 1), merge: merges } }))).toBe(false);
    });

    test('has merges that share no cell', () => {
        const merges = (...rects: number[][]) =>
            isSheetContent({
                ...SHEET,
                records: { merge: Object.fromEntries(rects.map((rect, index) => [`m${index}`, { rect }])) },
            });
        expect(merges([0, 0, 3, 3], [1, 1, 5, 5])).toBe(false);
        expect(merges([0, 0, 3, 3], [3, 3, 5, 5])).toBe(false);
        expect(merges([0, 0, 3, 3], [0, 0, 3, 3])).toBe(false);
        expect(merges([0, 2, LAST_ROW, 2], [7, 0, 7, LAST_COLUMN])).toBe(false);
        expect(merges([0, 0, 3, 3], [4, 0, 5, 3], [0, 4, 3, 5], [4, 4, 4, 4])).toBe(true);
        expect(merges([0, 2, LAST_ROW, 2], [0, 3, LAST_ROW, 3], [0, 0, LAST_ROW, 1])).toBe(true);
        expect(accepts(added({ records: { merge: { m1: { rect: [0, 0, 3, 3] }, m2: { rect: [1, 1, 5, 5] } } } }))).toBe(
            false,
        );
    });

    test('has at most one filter, and every filter column names it', () => {
        const records = (list: ListedSheet['records']) => isSheetContent({ ...SHEET, records: list });
        const filter = { rect: [0, 0, 20, 4] satisfies Rect };
        const column = (name: string) => ({ filter: name, column: 2, rows: [] });
        expect(records({ filter: { f1: filter }, filterColumn: { c1: column('f1'), c2: column('f1') } })).toBe(true);
        expect(records({ filter: { f1: filter }, filterColumn: { c1: column('f2') } })).toBe(false);
        expect(records({ filterColumn: { c1: column('f1') } })).toBe(false);
        expect(records({ filter: { f1: filter, f2: filter } })).toBe(false);
        expect(accepts(added({ records: { filterColumn: { c1: column('f1') } } }))).toBe(false);
    });

    test('has records by type, each whole', () => {
        const records = (list: unknown) => isSheetContent({ ...SHEET, records: list });
        expect(records({ sheet: { s2: { name: 'a', order: 'a0' } } })).toBe(false);
        expect(records({ table: {} })).toBe(false);
        expect(records({ merge: [] })).toBe(false);
        expect(records({ merge: { m1: { rect: [0, 0, 1] } } })).toBe(false);
        expect(records({ merge: { '': { rect: [0, 0, 1, 1] } } })).toBe(false);
        expect(records({ image: { i1: { ...BOX } } })).toBe(false);
    });
});

// A seeded random number generator, so a failing case can be run again.
function random(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
        mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
    };
}

// JSON texts of values no op holds, such as a number past a double or a prototype key.
const ODD: string[] = [
    ...['null', 'true', '0', '-0', '-1', '1.5', '1e400', '-1e400', String(2 ** 53)],
    ...['""', '"0"', '"="', '"#N/A"', '"__proto__"', '"constructor"', JSON.stringify('x'.repeat(300))],
    ...['[]', '{}', '[null,1]', '{"__proto__":{"kind":"input"}}'],
];

function randomJson(next: () => number, depth: number): string {
    const pick = Math.floor(next() * (depth > 3 ? 1 : 3));
    if (pick === 0) return ODD[Math.floor(next() * ODD.length)];
    const items = Array.from({ length: Math.floor(next() * 5) }, () => randomJson(next, depth + 1));
    if (pick === 1) return `[${items.join(',')}]`;
    const keys = ['kind', 'sheet', 'cells', 'runs', 'v', 'f', 'g', 'ops', 'set', 'id', 'type', 'add', 'x'];
    return `{${items.map((item) => `"${keys[Math.floor(next() * keys.length)]}":${item}`).join(',')}}`;
}

type Node = Record<string, unknown> | unknown[];

// Every object and array inside a value, so a mutation can pick one at random.
function nodesOf(value: unknown, into: Node[] = []): Node[] {
    if (Array.isArray(value) || isRecord(value)) into.push(value);
    if (Array.isArray(value)) for (const item of value) nodesOf(item, into);
    else if (isRecord(value)) for (const item of Object.values(value)) nodesOf(item, into);
    return into;
}

const VALID_OPS: Op[] = EXAMPLES.flatMap((batch) => batch.ops);
const batchText = (ops: string) => `{"g":0,"now":1,"seed":0,"ops":[${ops}]}`;
// A string a mutation writes, which the text then carries as a number no double holds.
const INFINITE = '<infinite>';

describe('never throws', () => {
    test('on odd values anywhere', () => {
        for (const value of ODD) {
            for (const text of [
                value,
                batchText(value),
                `{"g":${value},"now":1,"seed":0,"ops":[]}`,
                batchText(`{"kind":"input","sheet":"s1","cells":[[0,0,${value}]]}`),
                batchText(JSON.stringify(added({ cells: [[0, 0, INFINITE]] })).replace(`"${INFINITE}"`, value)),
            ]) {
                expect(() => readBatch(text)).not.toThrow();
            }
            expect(() => isSheetContent(JSON.parse(value))).not.toThrow();
        }
    });

    test('on deep nesting and huge arrays', () => {
        const deep = `${'['.repeat(200_000)}1${']'.repeat(200_000)}`;
        expect(readBatch(batchText(deep))).toBeNull();
        expect(readBatch(batchText(`{"kind":"input","sheet":"s1","cells":[[0,0,{"s":${deep}}]]}`))).toBeNull();
        const object = `${'{"v":'.repeat(200_000)}1${'}'.repeat(200_000)}`;
        expect(readBatch(batchText(`{"kind":"input","sheet":"s1","cells":[[0,0,${object}]]}`))).toBeNull();
        expect(read({ g: 0, ...CLOCK, ops: new Array(1_000_000).fill(7) })).toBeNull();
        expect(read(batchOf(input({ cells: new Array(1_000_000).fill([0, 0, null]) })))).toBeNull();
    });

    test('on thousands of random JSON texts, as a batch and as an op', () => {
        const next = random(1);
        for (let round = 0; round < 5_000; round += 1) {
            const text = randomJson(next, 0);
            expect(() => readBatch(text)).not.toThrow();
            expect(() => readBatch(batchText(text))).not.toThrow();
        }
    });

    test('on texts that do not parse, which are refused', () => {
        const next = random(3);
        const texts = VALID_OPS.map((op) => JSON.stringify(batchOf(op)));
        const alphabet = '{}[]":,.-+eE0123456789 abtrufnlsx\\';
        for (let round = 0; round < 5_000; round += 1) {
            const text = texts[Math.floor(next() * texts.length)];
            expect(readBatch(text.slice(0, Math.floor(next() * text.length)))).toBeNull();
            const noise = Array.from({ length: Math.floor(next() * 40) }, () =>
                alphabet.charAt(Math.floor(next() * alphabet.length)),
            ).join('');
            expect(() => readBatch(noise)).not.toThrow();
        }
    });

    test('on texts of valid ops with one random mutation, which are refused or read as they parse', () => {
        const next = random(2);
        let refused = 0;
        for (let round = 0; round < 20_000; round += 1) {
            const op: unknown = structuredClone(VALID_OPS[Math.floor(next() * VALID_OPS.length)]);
            const nodes = nodesOf(op);
            const node = nodes[Math.floor(next() * nodes.length)];
            const keys = Array.isArray(node) ? node.map((_, index) => index) : Object.keys(node);
            const key = keys[Math.floor(next() * keys.length)];
            const mutation = Math.floor(next() * 4);
            const write = (value: unknown) => {
                if (Array.isArray(node)) node[Number(key ?? 0)] = value;
                else node[String(key ?? 'x')] = value;
            };
            if (mutation === 0 && !Array.isArray(node)) node['zz'] = 1;
            else if (mutation === 1) write(JSON.parse(randomJson(next, 2)));
            else if (mutation === 2) write(INFINITE);
            else if (Array.isArray(node)) node.splice(Number(key ?? 0), 1);
            else delete node[String(key)];
            const text = JSON.stringify(batchOf(op)).replace(`"${INFINITE}"`, '1e400');
            const batch = readBatch(text);
            // A key no type lists, or a number no double holds, is never valid.
            if ((mutation === 0 && !Array.isArray(node)) || mutation === 2) expect(batch).toBeNull();
            if (batch === null) {
                refused += 1;
                continue;
            }
            expect(batch).toEqual(JSON.parse(text));
        }
        expect(refused).toBeGreaterThan(5_000);
    });
});
