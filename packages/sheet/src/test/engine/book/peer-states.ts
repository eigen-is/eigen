// Random old states a peer can leave: a small workbook and batches of ops that pass the log's check, each op writing
// a field the bridge reads with a value no writer of ours stores, or with one a writer does. The replay keeps what its
// own checks let through, so the state is one a reader of the stored log really meets.

import type { Cell, Op, Sheet } from '@workspace/lib/sheets';
import { isOpBatch } from '@workspace/lib/sheets';
import type { Random } from '../../state/factories/workbook-fuzz';
import { random } from '../../state/factories/workbook-fuzz';

// Values a peer can store where a number, a text, a map or a rect goes.
const JUNK: readonly unknown[] = [
    null,
    0,
    1,
    -1,
    0.5,
    2.5,
    1e300,
    -1e300,
    2_000_000,
    16_384,
    1_048_575,
    '0',
    '3',
    '30',
    'abc',
    '',
    true,
    {},
    [],
    [1],
    { a: 1 },
];
const LINE_KEYS = ['0', '1', '2', '4', '-1', '1.5', 'abc', '01', '1e3', '16384', '2000000', '1048575'];
const FIELDS = ['rowlen', 'columnlen', 'rowhidden', 'colhidden', 'customHeight', 'customWidth'];
const FROZEN_TYPES = ['row', 'column', 'both', 'rangeRow', 'rangeColumn', 'rangeBoth', 'cancel'];
const COLORS = ['#ff0000', 'rgb(0, 128, 0)'];
const SIDE = { style: 1, color: '#000000' };

// A good value half the time, else one from the junk.
function either(rnd: Random, good: () => unknown): unknown {
    return rnd.chance(0.5) ? good() : rnd.pick(JUNK);
}

function lineMap(rnd: Random, value: () => unknown): Record<string, unknown> {
    const map: Record<string, unknown> = {};
    for (let i = rnd.int(4); i > 0; i -= 1) map[rnd.pick(LINE_KEYS)] = value();
    return map;
}

function merge(rnd: Random): unknown {
    if (rnd.chance(0.15)) return rnd.pick(JUNK);
    const entry: Record<string, unknown> = {};
    for (const field of ['r', 'c', 'rs', 'cs']) {
        if (rnd.chance(0.1)) continue;
        entry[field] = either(rnd, () => (field.length === 1 ? rnd.int(4) : 1 + rnd.int(3)));
    }
    return entry;
}

function span(rnd: Random): unknown {
    return either(rnd, () => {
        const first = rnd.int(5);
        return [either(rnd, () => first), either(rnd, () => first + rnd.int(4))];
    });
}

function filterEntry(rnd: Random): unknown {
    if (rnd.chance(0.2)) return rnd.pick(JUNK);
    return {
        cindex: either(rnd, () => rnd.int(3)),
        rowhidden: either(rnd, () => lineMap(rnd, () => 0)),
        byCondition: either(rnd, () => ({ conditionName: 'textContains', values: ['a'] })),
    };
}

function run(rnd: Random): unknown {
    if (rnd.chance(0.1)) return rnd.pick(JUNK);
    return { v: either(rnd, () => 'run'), ff: either(rnd, () => 'Arial'), fs: either(rnd, () => 14), bl: 1 };
}

function cell(rnd: Random): unknown {
    if (rnd.chance(0.1)) return rnd.pick(JUNK);
    const value: Record<string, unknown> = {};
    const fields: [string, () => unknown][] = [
        ['v', () => rnd.pick([1, 'text', true, '#N/A'])],
        ['m', () => 'shown'],
        ['f', () => rnd.pick(['=A1+1', '=SUM(A1:B2)', '=1/0'])],
        [
            'ct',
            () => ({
                fa: either(rnd, () => rnd.pick(['General', '0.00', '@'])),
                t: either(rnd, () => rnd.pick(['n', 's', 'e', 'inlineStr'])),
                s: either(rnd, () => [run(rnd), run(rnd)]),
            }),
        ],
        ['ht', () => rnd.int(3)],
        ['vt', () => rnd.int(3)],
        ['tb', () => rnd.pick(['0', '1', '2'])],
        ['rt', () => 45],
        ['bg', () => rnd.pick(COLORS)],
        ['fc', () => rnd.pick(COLORS)],
        ['ff', () => 'Arial'],
        ['fs', () => 12],
        ['bl', () => 1],
        ['it', () => 1],
        ['un', () => 1],
        ['cl', () => 1],
        ['qp', () => 1],
        ['commentCardIds', () => [`card${rnd.int(3)}`]],
        ['link', () => ({ type: 'webpage', address: 'https://eigen.is' })],
    ];
    for (const [field, good] of fields) if (rnd.chance(0.25)) value[field] = either(rnd, good);
    return value;
}

function frozen(rnd: Random): unknown {
    return either(rnd, () => ({
        type: either(rnd, () => rnd.pick(FROZEN_TYPES)),
        range: either(rnd, () => ({
            row_focus: either(rnd, () => rnd.int(4)),
            column_focus: either(rnd, () => rnd.int(4)),
        })),
    }));
}

function config(rnd: Random): Record<string, unknown> {
    const value: Record<string, unknown> = {};
    if (rnd.chance(0.5)) value['merge'] = either(rnd, () => ({ a: merge(rnd), b: merge(rnd) }));
    if (rnd.chance(0.3)) value['borderInfo'] = { [rnd.pick(['0_0', '1_1', '-1_0', 'abc'])]: { t: SIDE } };
    for (const field of FIELDS) if (rnd.chance(0.3)) value[field] = either(rnd, () => lineMap(rnd, () => 30));
    return value;
}

function newSheet(rnd: Random, at: number): Record<string, unknown> {
    const sheet: Record<string, unknown> = {
        id: `added${at}`,
        name: rnd.pick(['Added', 'ONE', 'two', 'Two', '']),
        data: [[cell(rnd), cell(rnd)], rnd.chance(0.2) ? null : [cell(rnd)]],
    };
    if (rnd.chance(0.5)) sheet['config'] = config(rnd);
    if (rnd.chance(0.4)) sheet['frozen'] = frozen(rnd);
    if (rnd.chance(0.4)) sheet['filterRange'] = either(rnd, () => ({ row: span(rnd), column: span(rnd) }));
    if (rnd.chance(0.4)) sheet['filter'] = { 0: filterEntry(rnd) };
    for (const field of ['hide', 'color', 'showGridLines', 'defaultRowHeight', 'defaultColWidth', 'order']) {
        if (rnd.chance(0.2)) sheet[field] = rnd.pick(JUNK);
    }
    return sheet;
}

// One op on sheet `id` of the base, a sheet op, or a row or column op. A whole matrix's rows may be any value.
function peerOp(rnd: Random, id: string, at: number): Op {
    const write = (path: (string | number)[], value: unknown): Op => ({ op: 'replace', id, path, value });
    switch (rnd.int(19)) {
        case 0:
            return write(['config', 'merge', rnd.pick(['0_0', '1_1', 'x', '2_0'])], merge(rnd));
        case 1:
            return write(
                ['config', rnd.pick(FIELDS), rnd.pick(LINE_KEYS)],
                either(rnd, () => 20 + rnd.int(40)),
            );
        case 2:
            return write(
                ['config', rnd.pick([...FIELDS, 'merge', 'borderInfo'])],
                either(rnd, () => ({})),
            );
        case 3:
            return write(['config'], config(rnd));
        case 4:
            return write(
                ['filterRange'],
                either(rnd, () => ({ row: span(rnd), column: span(rnd) })),
            );
        case 5:
            return rnd.chance(0.5)
                ? write(['filter', rnd.pick(['0', '1'])], filterEntry(rnd))
                : write(
                      ['filter'],
                      either(rnd, () => ({ 0: filterEntry(rnd) })),
                  );
        case 6:
            return write(['frozen'], frozen(rnd));
        case 7:
            return write(
                [rnd.pick(['defaultRowHeight', 'defaultColWidth'])],
                either(rnd, () => 10 + rnd.int(90)),
            );
        case 8:
            return write([rnd.pick(['hide', 'color', 'showGridLines', 'order'])], rnd.pick(JUNK));
        case 9:
            return write(['config', 'borderInfo', rnd.pick(['0_0', '1_2', '-1_0', 'abc', '1.5_0'])], {
                [rnd.pick(['l', 't', 'r', 'b'])]: either(rnd, () => SIDE),
            });
        case 10:
        case 11:
            return write(['data', rnd.int(3), rnd.int(3)], cell(rnd));
        case 12:
            return write(
                [rnd.pick(['images', 'charts']), `o${rnd.int(2)}`],
                either(rnd, () => ({ x: 0, y: 0 })),
            );
        case 13:
            return { op: 'addSheet', path: [], value: newSheet(rnd, at) };
        case 14:
            return { op: 'renameSheet', id, path: [], value: { name: rnd.pick(['ONE', 'Three', 'two', '']) } };
        case 15:
            return { op: 'insertRowCol', id, path: [], value: rowColOf(rnd, 'index', 'count') };
        case 16:
            return { op: 'deleteRowCol', id, path: [], value: rowColOf(rnd, 'start', 'end') };
        case 17:
            return write(['data'], [[cell(rnd), cell(rnd)], rnd.pick(JUNK), [cell(rnd)]]);
        default:
            return write(
                [rnd.pick(['row', 'column'])],
                either(rnd, () => 3 + rnd.int(4)),
            );
    }
}

// A row or column op's value: `first` a line, sometimes junk, and `second` one or two lines on from it.
function rowColOf(rnd: Random, first: string, second: string): Record<string, unknown> {
    const at = rnd.int(4);
    return {
        type: rnd.pick(['row', 'column']),
        [first]: either(rnd, () => at),
        [second]: at + 1 + rnd.int(2),
        direction: rnd.pick(['lefttop', 'rightbottom']),
    };
}

function baseCell(row: number, column: number): Cell {
    return { v: row * 3 + column, m: `${row * 3 + column}`, ct: { fa: 'General', t: 'n' } };
}

// Two sheets of three by three cells with a merge, a filter, a frozen row and sized lines, for the ops to break.
function baseSheets(): Sheet[] {
    return ['One', 'Two'].map((name, order) => ({
        id: `s${order}`,
        name,
        order,
        row: 3,
        column: 3,
        data: [0, 1, 2].map((row) => [0, 1, 2].map((column) => baseCell(row, column))),
        config: { merge: { '0_0': { r: 0, c: 0, rs: 1, cs: 2 } }, rowlen: { 1: 30 }, columnlen: { 2: 90 } },
        filterRange: { row: [0, 2], column: [0, 1] },
        filter: { 0: { cindex: 0, rowhidden: { 2: 0 } } },
        frozen: { type: 'row' },
    }));
}

type MergeEntry = { r: number; c: number; rs: number; cs: number };

// `n` spread one-cell merges, then `n` whole-grid ones over them, as one peer op can store them.
export function overlappingMerges(n: number): Record<string, MergeEntry> {
    const merge: Record<string, MergeEntry> = {};
    for (let i = 0; i < n; i += 1) merge[`a${i}`] = { r: (i * 37) % 1_000_000, c: (i * 7) % 16000, rs: 1, cs: 1 };
    for (let i = 0; i < n; i += 1) merge[`b${i}`] = { r: 0, c: 0, rs: 1_000_000, cs: 16000 };
    return merge;
}

// A matrix of one row as wide as the grid over `rows` null rows, a few hundred bytes that span the whole grid.
export function wideMatrix(rows: number): Sheet['data'] {
    return [Array(16384).fill(null), ...Array(rows).fill(null)];
}

export type PeerState = { sheets: Sheet[]; batches: Op[][] };

// The state for `seed`: its base and one to four batches of one to four ops, each batch passing the log's check, and
// on one seed in 200 a batch at size.
export function peerState(seed: number): PeerState {
    const rnd = random(seed);
    const batches: Op[][] = [];
    for (let b = 1 + rnd.int(4); b > 0; b -= 1) {
        const batch: Op[] = [];
        for (let o = 1 + rnd.int(4); o > 0; o -= 1)
            batch.push(peerOp(rnd, rnd.pick(['s0', 's1']), seed * 16 + b * 4 + o));
        // A JSON round trip, as the log stores it: what it cannot carry, such as -0 or an undefined field, never lands.
        const stored: unknown = JSON.parse(JSON.stringify(batch));
        if (isOpBatch(stored)) batches.push(stored);
    }
    // On a few seeds, a last batch at size, which a reader whose cost grows past its input takes seconds over.
    const sized: Op[] =
        seed % 400 === 0
            ? [{ op: 'replace', id: 's0', path: ['config', 'merge'], value: overlappingMerges(8000) }]
            : seed % 400 === 200
              ? [{ op: 'replace', id: 's1', path: ['data'], value: wideMatrix(4000) }]
              : [];
    if (sized.length > 0 && isOpBatch(sized)) batches.push(sized);
    // A row op after the merges at size, which walks each of them.
    const value = { type: rnd.pick(['row', 'column']), index: 0, count: 1, direction: 'lefttop' };
    if (seed % 400 === 0) batches.push([{ op: 'insertRowCol', id: 's0', path: [], value }]);
    return { sheets: baseSheets(), batches };
}
