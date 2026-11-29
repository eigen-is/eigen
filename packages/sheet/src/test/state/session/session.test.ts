// The Session's load in the editor's terms: the stored text and the log in, and a Context whose book reads what the
// book of that document holds, computed a capped pass a frame, with the view laid out on its first shown sheet. A
// document the book refuses, or a text that is no book, gives the blank book with the reason, and never a throw.

import { describe, expect, spyOn, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_CHART_SERIES_STYLE, newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { Batch, CellRecord, ConditionalFormatRecord, Placed } from '@workspace/lib/sheets/ops';
import type { Book } from '../../../engine/book/handle';
import { cellsOf } from '../../../engine/book/handle';
import { loadBook } from '../../../engine/book/load-book';
import type { Context } from '../../../state/context';
import { sheetChartSvg } from '../../../state/modules/chart';
import { conditionalStyles, FRAME_WORK_MS } from '../../../state/modules/condition-format';
import { Session } from '../../../state/session';
import * as view from '../../../state/view';
import { workbookOf } from '../../book';
import { batchOf, randomAnyOp, randomBookContent } from '../../engine/book/batches';
import { randomOf } from '../../engine/book/book-fixtures';
import { modelOf } from '../../engine/book/model';
import { bookOf, sheetOf } from '../../engine/book/room-fixtures';
import { blankView, installFrames } from './frames';

const frames = installFrames();
const SEEDS = Number(process.env['SESSION_LAW_SEEDS'] ?? 60);
// The folder of real workbooks as eigensheets/3 texts, which only a machine with the program's scratch holds.
const FIXTURES = process.env['V3_FIXTURES'];

function settled(snapshot: string | undefined, batches: readonly (Batch | null)[] = []): Context {
    const session = Session.load(blankView(), snapshot, batches);
    const stop = session.run();
    frames.run();
    stop();
    return session.context();
}

// Everything a reader can ask a book, sheet by sheet: its fields, lines and records, and each held cell's content,
// value, text and look.
function read(book: Book) {
    return book.sheets().map((sheet) => ({
        id: sheet.id,
        fields: sheet.fields,
        rows: sheet.lines('rows'),
        columns: sheet.lines('columns'),
        extent: sheet.extent(),
        merges: [...sheet.records('merge')],
        rules: sheet.rules('conditionalFormat'),
        charts: [...sheet.records('chart')],
        cells: [...sheet.values()].map(({ r, c }) => [
            r,
            c,
            sheet.content(r, c),
            sheet.value(r, c),
            sheet.display(r, c),
            sheet.formula(r, c),
            sheet.look(r, c),
        ]),
    }));
}

// The book of a document computed whole, with no session: what the load must show once it settled.
function computed(snapshot: string | undefined, batches: readonly (Batch | null)[] = []): Book {
    const book = loadBook(snapshot, batches);
    if (typeof book === 'string') throw new Error(`refused: ${book}`);
    while (book.engine.recalc(Number.MAX_SAFE_INTEGER).stopped);
    return cellsOf(book);
}

function expectViewOf(ctx: Context) {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    expect(sheet).toBe(ctx.book.sheets().find(({ fields }) => fields.hide === undefined));
    if (!sheet) return;
    const { lastRow, lastColumn } = sheet.extent();
    expect(ctx.visibledatarow.length).toBeGreaterThanOrEqual(Math.max(100, lastRow + 1));
    expect(ctx.visibledatacolumn.length).toBeGreaterThanOrEqual(Math.max(26, lastColumn + 1));
    expect(ctx.selections).toHaveLength(1);
}

describe('Session.load', () => {
    test('a document with no snapshot opens as the blank book, on its one sheet', () => {
        const ctx = settled(undefined);
        expect(ctx.refusal).toBeUndefined();
        expect(ctx.allowEdit).toBe(true);
        expect(ctx.book.sheets().map(({ id, fields }) => [id, fields.name])).toEqual([['sheet-1', 'Sheet1']]);
        expect(ctx.currentSheetId).toBe('sheet-1');
        expect(ctx.visibledatarow).toHaveLength(100);
        expect(ctx.visibledatacolumn).toHaveLength(26);
        expect(ctx.selections?.[0]).toMatchObject({ row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 });
    });

    test('lands the log on the snapshot and computes what it left', () => {
        const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 1, B1: '=A1*2' } }).content());
        const typed: Batch = {
            g: 0,
            now: 45_001,
            seed: 1,
            ops: [{ kind: 'input', sheet: 'S', cells: [[0, 0, { v: 5 }]] }],
        };
        const ctx = settled(text, [typed, null]);
        expect(ctx.book.sheet('S')?.value(0, 0)).toBe(5);
        expect(ctx.book.sheet('S')?.value(0, 1)).toBe(10);
        expect(ctx.book.sheet('S')?.formula(0, 1)).toBe('=A1*2');
    });

    test('paints before it computed, and each pass that changed a value hands the readers a new book', () => {
        const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 1 } }).content());
        const typed: Batch = {
            g: 0,
            now: 45_001,
            seed: 1,
            ops: [{ kind: 'input', sheet: 'S', cells: [[0, 1, { f: '=RC[-1]+1' }]] }],
        };
        const session = Session.load(blankView(), text, [typed]);
        const first = session.context();
        expect(first.book.sheet('S')?.hasFormula(0, 1)).toBe(true);
        expect(first.book.sheet('S')?.value(0, 1)).not.toBe(2);
        let versions = 0;
        session.subscribe(() => {
            versions += 1;
        });
        const stop = session.run();
        expect(frames.run()).toBe(1);
        stop();
        expect(versions).toBe(1);
        expect(session.context().book).not.toBe(first.book);
        expect(session.context().book.sheet('S')?.value(0, 1)).toBe(2);
    });

    test('a load that changes no value keeps its book, and a hidden tab computes on its return', () => {
        const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 1, B1: '=A1+1' } }).content());
        const session = Session.load(blankView(), text, []);
        const { book } = session.context();
        frames.setHidden(true);
        const stop = session.run();
        expect(frames.run()).toBe(0);
        frames.setHidden(false);
        expect(frames.run()).toBe(1);
        stop();
        expect(session.context().book).toBe(book);
    });

    test('a stopped session runs no frame it asked for', () => {
        const text = encodeBook(workbookOf({ id: 'S', cells: { A1: '=1+1' } }).content());
        const session = Session.load(blankView(), text, []);
        session.run()();
        expect(frames.run()).toBe(0);
        frames.setHidden(false);
        expect(frames.run()).toBe(0);
    });

    test('a step changes the view alone and tells the readers', () => {
        const session = Session.load(blankView(), undefined, []);
        const before = session.context();
        let told = 0;
        session.subscribe(() => {
            told += 1;
        });
        session.step((ctx) => {
            ctx.scrollTop = 40;
        });
        expect(told).toBe(1);
        expect(session.context().scrollTop).toBe(40);
        expect(session.context().book).toBe(before.book);
        expect(before.scrollTop).toBe(0);
        session.step(() => {});
        expect(told).toBe(1);
    });

    test('a frame passes until its work time is used, and the next frame goes on where it stopped', () => {
        const formulas: Batch = {
            g: 0,
            now: 45_001,
            seed: 1,
            ops: [{ kind: 'input', sheet: 'S', runs: [[[0, 1, 999, 1], { f: '=RC[-1]+1' }]] }],
        };
        const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 1 } }).content());
        const session = Session.load(blankView(), text, [formulas]);
        let versions = 0;
        session.subscribe(() => {
            versions += 1;
        });
        const computed = () => {
            const sheet = session.context().book.sheet('S');
            return Array.from({ length: 1000 }, (_, row) => sheet?.value(row, 1)).filter((v) => v !== null).length;
        };
        // Every read of the clock takes 1 ms, so a frame of 8 ms runs 8 passes of 16 formulas; one that takes the
        // whole time still runs one.
        const counts: number[] = [];
        const settles = spyOn(view, 'settleView');
        const named: view.Changed[] = [];
        settles.mockImplementation((_ctx, changed) => {
            named.push(changed);
        });
        const stop = session.run();
        try {
            for (const cost of [1, 1, FRAME_WORK_MS, 1, 1, 1, 1, 1, 1]) {
                frames.setReadCost(cost);
                expect(frames.frame()).toBe(1);
                counts.push(computed());
            }
            frames.setReadCost(0);
            expect(frames.frame()).toBe(0);
        } finally {
            stop();
            settles.mockRestore();
        }
        expect(counts).toEqual([128, 256, 272, 400, 528, 656, 784, 912, 1000]);
        // The runs of a frame's passes down one column reach the readers as one.
        expect(named.slice(0, 2)).toEqual([[['S', [0, 1, 127, 1]]], [['S', [128, 1, 255, 1]]]]);
        expect(versions).toBe(9);
        const sheet = session.context().book.sheet('S');
        expect([sheet?.value(0, 1), sheet?.value(999, 1)]).toEqual([2, 1]);
    });

    test("a run in the next column, right below the last one's rows, is a run of its own", () => {
        const formulas: Batch = {
            g: 0,
            now: 45_001,
            seed: 1,
            ops: [
                {
                    kind: 'input',
                    sheet: 'S',
                    runs: [
                        [[0, 1, 9, 1], { f: '=ROW()' }],
                        [[10, 2, 19, 2], { f: '=ROW()' }],
                    ],
                },
            ],
        };
        const session = Session.load(blankView(), encodeBook(workbookOf({ id: 'S' }).content()), [formulas]);
        const named: view.Changed[] = [];
        const settles = spyOn(view, 'settleView').mockImplementation((_ctx, changed) => {
            named.push(changed);
        });
        const stop = session.run();
        try {
            frames.run();
        } finally {
            stop();
            settles.mockRestore();
        }
        expect(named).toEqual([
            [
                ['S', [0, 1, 9, 1]],
                ['S', [10, 2, 19, 2]],
            ],
        ]);
    });

    test('opens on the first sheet that is shown', () => {
        const text = encodeBook(
            workbookOf({ id: 'a', fields: { hide: 1 } }, { id: 'b', cells: { A1: 1 } }, { id: 'c' }).content(),
        );
        expect(settled(text).currentSheetId).toBe('b');
    });
});

// A pass names the runs of cells it changed by sheet; the counts a rule keeps and the drawings a chart keeps on another
// sheet than the first, below the first row of the run, must be dropped by it.
describe('what a pass computed reaches the kept counts and drawings', () => {
    const chart = {
        index: 'a0',
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        ...newChartSpecParts({
            ...sampleChartSpec('column'),
            series: { one: { ...DEFAULT_CHART_SERIES_STYLE, color: '#2a78d6' } },
            data: {
                source: 'range',
                categories: { sheetId: 'T', row: [2, 4], column: [0, 0] },
                series: [
                    {
                        id: 'one',
                        name: { sheetId: 'T', row: [0, 0], column: [3, 3] },
                        values: { sheetId: 'T', row: [2, 4], column: [1, 1] },
                    },
                ],
            },
        }),
    };
    const top: ConditionalFormatRecord = {
        type: 'default',
        order: 'a0',
        format: { textColor: null, cellColor: '#ff0000' },
        conditionName: 'top10',
        conditionValue: ['1'],
        ranges: [[2, 1, 4, 1]],
    };
    // Column B of the second sheet becomes formulas the load leaves to compute: one run of five rows.
    const formulas: Batch = {
        g: 0,
        now: 45_001,
        seed: 1,
        ops: [{ kind: 'input', sheet: 'T', runs: [[[0, 1, 4, 1], { f: '=RC[-1]*10' }]] }],
    };
    const text = encodeBook(
        workbookOf(
            { id: 'S', cells: { A1: 1 } },
            {
                id: 'T',
                cells: { A1: 1, A2: 2, A3: 3, A4: 4, A5: 5, D1: 'Points' },
                records: { conditionalFormat: { top }, chart: { c: chart } },
            },
        ).content(),
    );

    test('a top-N rule on the second sheet counts again once the pass changed the cells it reads', () => {
        const session = Session.load(blankView(), text, [formulas]);
        session.step((ctx) => view.changeSheet(ctx, 'T'));
        const styled = () => Object.keys(conditionalStyles(session.context(), [[0, 0, 9, 3]]));
        // The formulas are pending, so the first paint counts nothing.
        expect(styled()).toEqual([]);
        const stop = session.run();
        frames.run();
        stop();
        expect(styled()).toEqual(['4_1']);
    });

    test('a chart over formulas on the second sheet draws again once the pass changed them', () => {
        const session = Session.load(blankView(), text, [formulas]);
        const drawn = () => {
            const ctx = session.context();
            const record = ctx.book.sheet('T')?.records('chart').get('c');
            if (!record) throw new Error('no chart');
            return sheetChartSvg(ctx, 'c', record);
        };
        const before = drawn();
        const stop = session.run();
        frames.run();
        stop();
        expect(drawn()).not.toBe(before);
    });
});

describe('a refused load', () => {
    // Five values on row 900,001 hold more slots than the limit, as each column then holds every row above.
    const pastSlots = [0, 1, 2, 3, 4].map((column): Placed<CellRecord> => [900_000, column, { v: 1 }]);
    const cases: [name: string, text: string, key: Context['refusal']][] = [
        ['five values on row 900,001', encodeBook(bookOf(sheetOf('S', { cells: pastSlots }))), 'too-many-cells'],
        ['a text that is no JSON', '{"f":"eigensheets/3"', 'unreadable'],
        [
            'a snapshot of the format before',
            '{"v":2,"sheets":[{"name":"Sheet1","id":"s","celldata":[]}]}',
            'unreadable',
        ],
        ['an empty text', '', 'unreadable'],
    ];
    for (const [name, text, key] of cases) {
        test(`${name} shows the blank book with the reason, and never throws`, () => {
            const ctx = settled(text, [{ g: 0, now: 1, seed: 1, ops: [] }]);
            expect(ctx.refusal).toBe(key);
            expect(ctx.allowEdit).toBe(false);
            expect(ctx.book.sheets().map(({ id }) => id)).toEqual(['sheet-1']);
            expect([...(ctx.book.sheet('sheet-1')?.values() ?? [])]).toEqual([]);
            expectViewOf(ctx);
        });
    }
});

describe('the load law', () => {
    test(`a random book with a random log reads as its computed book (${SEEDS} seeds)`, () => {
        for (let seed = 1; seed <= SEEDS; seed += 1) {
            const random = randomOf(seed);
            const content = randomBookContent(random);
            const model = modelOf(content);
            const batches = Array.from({ length: seed % 4 }, () => ({
                ...batchOf(random, model, randomAnyOp),
                g: content.g,
            }));
            const text = encodeBook(content);
            const ctx = settled(text, batches);
            expect(ctx.refusal).toBeUndefined();
            expect(read(ctx.book)).toEqual(read(computed(text, batches)));
            expectViewOf(ctx);
        }
    }, 300_000);

    const texts =
        FIXTURES && existsSync(FIXTURES) ? readdirSync(FIXTURES).filter((name) => name.endsWith('.v3.txt')) : [];
    test.skipIf(texts.length === 0)(
        `every fixture text loads and reads as its computed book (${texts.length})`,
        () => {
            for (const name of texts) {
                const text = readFileSync(join(FIXTURES ?? '', name), 'utf8');
                const ctx = settled(text);
                expect(ctx.refusal).toBeUndefined();
                const whole = computed(text);
                // The big files are compared sheet by sheet on what a screen reads, not cell by cell.
                for (const sheet of ctx.book.sheets()) {
                    const other = whole.sheet(sheet.id);
                    if (!other) throw new Error(`no sheet ${sheet.id}`);
                    expect(sheet.fields).toEqual(other.fields);
                    expect(sheet.extent()).toEqual(other.extent());
                    for (let r = 0; r < 60; r += 1) {
                        for (let c = 0; c < 30; c += 1) {
                            expect([sheet.display(r, c), sheet.formula(r, c)]).toEqual([
                                other.display(r, c),
                                other.formula(r, c),
                            ]);
                        }
                    }
                }
                expectViewOf(ctx);
            }
        },
        600_000,
    );
});
