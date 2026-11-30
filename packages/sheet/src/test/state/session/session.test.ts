// The Session's load in the editor's terms: the stored text and the log in, and a Context whose book reads what the
// book of that document holds once the worker has loaded and computed it, a version a frame, with the view laid out on
// its first shown sheet. A document the book refuses, or a text that is no book, gives the blank book with the reason,
// and a worker that fails is replaced once.

import { describe, expect, spyOn, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_CHART_SERIES_STYLE, newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { Batch, CellRecord, ConditionalFormatRecord, Op, Placed } from '@workspace/lib/sheets/ops';
import type { Book } from '../../../engine/book/handle';
import { cellsOf } from '../../../engine/book/handle';
import { loadBook } from '../../../engine/book/load-book';
import type { Context } from '../../../state/context';
import { sheetChartSvg } from '../../../state/modules/chart';
import { conditionalStyles } from '../../../state/modules/condition-format';
import { Session, warmBookWorker } from '../../../state/session';
import * as view from '../../../state/view';
import { workbookOf } from '../../book';
import { batchOf, randomAnyOp, randomBookContent } from '../../engine/book/batches';
import { randomOf } from '../../engine/book/book-fixtures';
import { modelOf } from '../../engine/book/model';
import { bookOf, sheetOf } from '../../engine/book/room-fixtures';
import { workers } from '../../workers';
import { blankView, installFrames } from './frames';

const frames = installFrames();
const none = { texts: [], shapes: [], kept: [], errors: [] };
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
        // A map lists its records in the order they came, which is the history's and no reader's contract.
        merges: [...sheet.records('merge')].sort(([a], [b]) => a.localeCompare(b)),
        rules: sheet.rules('conditionalFormat'),
        charts: [...sheet.records('chart')].sort(([a], [b]) => a.localeCompare(b)),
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
    book.engine.recalc(Number.POSITIVE_INFINITY);
    return cellsOf(book, book.engine);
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
        expect(ctx.computing).toBe(false);
    });

    test('shows the blank book until the load lands, the document at once, and the recalc in the next frame', () => {
        const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 1 } }).content());
        const typed: Batch = {
            g: 0,
            now: 45_001,
            seed: 1,
            ops: [
                {
                    kind: 'input',
                    sheet: 'S',
                    cells: [
                        [0, 1, { f: '=RC[-1]+1' }],
                        [1, 1, { f: '=R[-1]C+1' }],
                    ],
                },
            ],
        };
        const session = Session.load(blankView(), text, [typed]);
        const first = session.context();
        expect(first.book.sheets().map(({ id }) => id)).toEqual(['sheet-1']);
        expect(first.currentSheetId).toBe('sheet-1');
        expect(first.computing).toBe(true);
        let versions = 0;
        session.subscribe(() => {
            versions += 1;
        });
        const stop = session.run();
        // The load showed with no frame; the values the recalc changed wait for one.
        expect(versions).toBe(1);
        const loaded = session.context();
        expect(loaded.currentSheetId).toBe('S');
        expect(loaded.book.sheet('S')?.hasFormula(0, 1)).toBe(true);
        expect(frames.run()).toBe(1);
        stop();
        expect(versions).toBe(2);
        expect(session.context().book).not.toBe(loaded.book);
        expect(session.context().book.sheet('S')?.value(1, 1)).toBe(3);
    });

    test('the posts of one frame are one version', () => {
        const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 1 } }).content());
        const rule: ConditionalFormatRecord = {
            type: 'default',
            order: 'a0',
            format: { textColor: null, cellColor: '#ff0000' },
            conditionName: 'formula',
            conditionValue: ['=TRUE'],
            ranges: [
                [0, 0, 1, 0],
                [0, 2, 1, 2],
            ],
        };
        const ruled = encodeBook(workbookOf({ id: 'S', records: { conditionalFormat: { rule } } }).content());
        expect(ruled).not.toBe(text);
        const session = Session.load(blankView(), ruled, []);
        const stop = session.run();
        let versions = 0;
        session.subscribe(() => {
            versions += 1;
        });
        // Two asks, two answers, one frame.
        conditionalStyles(session.context(), [[0, 0, 5, 5]]);
        expect(versions).toBe(0);
        expect(frames.run()).toBe(1);
        stop();
        expect(versions).toBe(1);
    });

    test('is computing from the load until the recalc has posted its values', () => {
        const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 1, B1: '=A1+1' } }).content());
        const uncomputed = text.replace('"computed":true', '"computed":false');
        expect(uncomputed).not.toBe(text);
        workers.hold(true);
        const session = Session.load(blankView(), uncomputed, []);
        const stop = session.run();
        try {
            frames.run();
            expect(session.context().book.sheet('S')?.hasFormula(0, 1)).toBe(true);
            expect(session.context().computing).toBe(true);
            workers.started.at(-1)?.recalc();
            frames.run();
            expect(session.context().book.sheet('S')?.value(0, 1)).toBe(2);
            expect(session.context().computing).toBe(false);
        } finally {
            workers.hold(false);
            stop();
        }
    });

    test('a computed document is not computing once it has loaded', () => {
        const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 1, B1: '=A1+1' } }).content());
        workers.hold(true);
        const session = Session.load(blankView(), text, []);
        const stop = session.run();
        frames.run();
        workers.hold(false);
        stop();
        expect(session.context().book.sheet('S')?.value(0, 1)).toBe(2);
        expect(session.context().computing).toBe(false);
    });

    test('a stopped session ends its worker, takes no post from it and runs no frame it asked for', () => {
        const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 1 } }).content());
        const formula: Batch = {
            g: 0,
            now: 45_001,
            seed: 1,
            ops: [{ kind: 'input', sheet: 'S', cells: [[0, 1, { f: '=RC[-1]+1' }]] }],
        };
        workers.hold(true);
        const session = Session.load(blankView(), text, [formula]);
        const stop = session.run();
        workers.hold(false);
        stop();
        const worker = workers.started.at(-1);
        expect(worker?.terminated).toBe(true);
        worker?.recalc();
        expect(frames.run()).toBe(0);
        expect(session.context().book.sheet('S')?.value(0, 1)).toBeNull();
    });

    test('a session stopped while a frame is asked for cancels it', () => {
        const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 1, B1: '=A1+1' } }).content());
        workers.hold(true);
        const session = Session.load(blankView(), text.replace('"computed":true', '"computed":false'), []);
        const stop = session.run();
        workers.hold(false);
        workers.started.at(-1)?.recalc();
        const loaded = session.context();
        stop();
        expect(frames.run()).toBe(0);
        expect(session.context()).toBe(loaded);
    });

    test('a session run again, as a remount does, loads the document in a new worker', () => {
        const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 7 } }).content());
        const session = Session.load(blankView(), text, []);
        session.run()();
        const stop = session.run();
        frames.run();
        stop();
        expect(session.context().book.sheet('S')?.value(0, 0)).toBe(7);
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

    test('a version names the runs of cells the recalc changed, after the load that changed all', () => {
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
        workers.hold(true);
        const session = Session.load(blankView(), encodeBook(workbookOf({ id: 'S' }).content()), [formulas]);
        const named: view.Changed[] = [];
        const settles = spyOn(view, 'settleView').mockImplementation((_ctx, changed) => {
            named.push(changed);
        });
        const stop = session.run();
        try {
            frames.run();
            workers.started.at(-1)?.recalc();
            frames.run();
        } finally {
            workers.hold(false);
            stop();
            settles.mockRestore();
        }
        expect(named).toEqual([
            'all',
            [
                ['S', [0, 1, 9, 1]],
                ['S', [10, 2, 19, 2]],
            ],
        ]);
    });

    test('a format alone renews the book, and a row height lays the view out anew', () => {
        const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 1 } }).content());
        const session = Session.load(blankView(), text, []);
        const stop = session.run();
        frames.run();
        const loaded = session.context().book;
        const worker = workers.started.at(-1);
        const batch = (op: Op) => worker?.take({ t: 'batch', batch: { g: 0, now: 45_000, seed: 1, ops: [op] } });
        batch({ kind: 'format', sheet: 'S', ranges: [[0, 0, 0, 0]], set: { bl: 1 } });
        frames.run();
        // A new handle, so the readers that hold the last one read again.
        expect(session.context().book).not.toBe(loaded);
        expect(session.context().book.sheet('S')?.look(0, 0).bl).toBe(1);
        const before = session.context().visibledatarow[1];
        batch({ kind: 'format', sheet: 'S', lines: 'rows', spans: [[0, 0]], set: { size: 60, custom: 1 } });
        frames.run();
        stop();
        expect(session.context().visibledatarow[1] - before).toBe(60 - session.context().defaultrowlen);
    });

    describe('a batch of records or formats alone lays the view out anew', () => {
        const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 1, A2: 2, A3: 3, A4: 4 } }).content());
        const filter: Op[] = [
            { kind: 'record', sheet: 'S', type: 'filter', id: 'f', set: { rect: [0, 0, 3, 0] }, whole: 1 },
            {
                kind: 'record',
                sheet: 'S',
                type: 'filterColumn',
                id: 'fc',
                set: { filter: 'f', column: 0, rows: [[1, 2]] },
                whole: 1,
            },
        ];
        // The view once the batch has landed live, beside the one a load of the document with it lays out.
        const liveAndLoaded = (ops: Op[]) => {
            const session = Session.load(blankView(), text, []);
            const stop = session.run();
            frames.run();
            workers.started.at(-1)?.take({ t: 'batch', batch: { g: 0, now: 45_000, seed: 1, ops } });
            frames.run();
            stop();
            return { live: session.context(), loaded: settled(text, [{ g: 0, now: 45_000, seed: 1, ops }]) };
        };

        test('a filter hides its rows', () => {
            const { live, loaded } = liveAndLoaded(filter);
            expect(live.visibledatarow.slice(0, 5)).toEqual(loaded.visibledatarow.slice(0, 5));
            expect(live.visibledatarow[2]).toBe(live.visibledatarow[0]);
        });

        test('the filter buttons follow a filter', () => {
            const { live, loaded } = liveAndLoaded(filter);
            expect(live.filterOptions).toMatchObject({ startRow: 0, endRow: 3, startCol: 0, endCol: 0 });
            expect(live.filterOptions).toEqual(loaded.filterOptions);
        });

        test('a merge past the grid extends it', () => {
            const merge: Op = {
                kind: 'record',
                sheet: 'S',
                type: 'merge',
                id: 'm',
                set: { rect: [4000, 0, 4001, 1] },
                whole: 1,
            };
            const { live, loaded } = liveAndLoaded([merge]);
            expect(live.visibledatarow).toHaveLength(4002);
            expect(live.visibledatarow).toEqual(loaded.visibledatarow);
        });

        test('a format past the grid extends it', () => {
            const { live } = liveAndLoaded([
                { kind: 'format', sheet: 'S', ranges: [[5000, 0, 5000, 0]], set: { bl: 1 } },
            ]);
            expect(live.visibledatarow).toHaveLength(5001);
        });
    });

    test('opens on the first sheet that is shown', () => {
        const text = encodeBook(
            workbookOf({ id: 'a', fields: { hide: 1 } }, { id: 'b', cells: { A1: 1 } }, { id: 'c' }).content(),
        );
        expect(settled(text).currentSheetId).toBe('b');
    });
});

describe('a worker that fails', () => {
    const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 3, B1: '=A1+1' } }).content());

    test('is replaced by a new one, which loads the document again', () => {
        const session = Session.load(blankView(), text, []);
        const stop = session.run();
        frames.run();
        const count = workers.started.length;
        workers.started.at(-1)?.fail();
        expect(workers.started).toHaveLength(count + 1);
        expect(workers.started[count - 1].terminated).toBe(true);
        expect(workers.started[count].taken.map(({ t }) => t)).toEqual(['load']);
        frames.run();
        stop();
        expect(session.context().refusal).toBeUndefined();
        expect(session.context().book.sheet('S')?.value(0, 1)).toBe(4);
        expect(session.context().computing).toBe(false);
    });

    test('a loaded document whose worker fails twice shows the blank book on its one sheet', () => {
        const session = Session.load(blankView(), text, []);
        const stop = session.run();
        frames.run();
        workers.breakAt(({ t }) => t === 'load');
        try {
            workers.started.at(-1)?.fail();
            frames.run();
            expect(session.context().refusal).toBe('unreadable');
            expect(session.context().currentSheetId).toBe('sheet-1');
        } finally {
            workers.breakAt(null);
            stop();
        }
    });

    test('a document that fails a second worker too is shown blank and read-only, and is no longer computing', () => {
        workers.breakAt(({ t }) => t === 'load');
        const session = Session.load(blankView(), text, []);
        const count = workers.started.length;
        const stop = session.run();
        try {
            expect(workers.started).toHaveLength(count + 2);
            frames.run();
            const ctx = session.context();
            expect(ctx.refusal).toBe('unreadable');
            expect(ctx.allowEdit).toBe(false);
            expect(ctx.computing).toBe(false);
            expect(ctx.book.sheets().map(({ id }) => id)).toEqual(['sheet-1']);
        } finally {
            workers.breakAt(null);
            stop();
        }
    });

    test('a session replaces one failed worker, even when its new one settled first', () => {
        const session = Session.load(blankView(), text, []);
        const stop = session.run();
        frames.run();
        workers.started.at(-1)?.fail();
        frames.run();
        expect(session.context().book.sheet('S')?.value(0, 1)).toBe(4);
        const count = workers.started.length;
        workers.started.at(-1)?.fail();
        frames.run();
        stop();
        expect(workers.started).toHaveLength(count);
        expect(session.context().refusal).toBe('unreadable');
    });

    test('a worker it replaced or stopped no longer reaches the session', () => {
        const session = Session.load(blankView(), text, []);
        const stop = session.run();
        frames.run();
        const first = workers.started.at(-1);
        first?.fail();
        const second = workers.started.at(-1);
        frames.run();
        // The failed worker's late error and late post leave the new one running and its book shown.
        first?.fail();
        first?.post({ t: 'book', fresh: true, refusal: 'unreadable', values: { runs: [], news: none }, settled: true });
        frames.run();
        expect(second?.terminated).toBe(false);
        expect(session.context().refusal).toBeUndefined();
        expect(session.context().book.sheet('S')?.value(0, 1)).toBe(4);
        const count = workers.started.length;
        stop();
        second?.fail();
        expect(workers.started).toHaveLength(count);
    });
});

describe('the worker started ahead', () => {
    const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 5 } }).content());

    test('is the one the next session loads in, and only that one', () => {
        warmBookWorker();
        const count = workers.started.length;
        const spare = workers.started.at(-1);
        const one = Session.load(blankView(), text, []);
        const stopOne = one.run();
        expect(workers.started).toHaveLength(count);
        expect(spare?.taken.map(({ t }) => t)).toEqual(['load']);
        const two = Session.load(blankView(), text, []);
        const stopTwo = two.run();
        expect(workers.started).toHaveLength(count + 1);
        frames.run();
        stopOne();
        stopTwo();
        expect(two.context().book.sheet('S')?.value(0, 0)).toBe(5);
    });

    test('is dropped when it fails before a session takes it', () => {
        warmBookWorker();
        const spare = workers.started.at(-1);
        spare?.fail();
        const session = Session.load(blankView(), text, []);
        const stop = session.run();
        frames.run();
        stop();
        expect(workers.started.at(-1)).not.toBe(spare);
        expect(spare?.taken).toEqual([]);
        expect(session.context().book.sheet('S')?.value(0, 0)).toBe(5);
    });

    test('is ended when no session takes it, and a later session starts its own', () => {
        const end = warmBookWorker();
        const spare = workers.started.at(-1);
        end();
        expect(spare?.terminated).toBe(true);
        const session = Session.load(blankView(), text, []);
        const stop = session.run();
        stop();
        expect(workers.started.at(-1)).not.toBe(spare);
        expect(spare?.taken).toEqual([]);
    });

    test('is left running by its starter once a session took it', () => {
        const end = warmBookWorker();
        const spare = workers.started.at(-1);
        const session = Session.load(blankView(), text, []);
        const stop = session.run();
        end();
        expect(spare?.terminated).toBe(false);
        stop();
    });
});

describe('a formula rule', () => {
    const rule: ConditionalFormatRecord = {
        type: 'default',
        order: 'a0',
        format: { textColor: null, cellColor: '#ff0000' },
        conditionName: 'formula',
        conditionValue: ['=RC>2'],
        ranges: [[0, 0, 4, 0]],
    };
    const text = encodeBook(
        workbookOf({
            id: 'S',
            cells: { A1: 1, A2: 2, A3: 3, A4: 4, A5: '=A1+10' },
            records: { conditionalFormat: { rule } },
        }).content(),
    );
    const styled = (session: Session) => Object.keys(conditionalStyles(session.context(), [[0, 0, 9, 3]])).sort();

    test('paints without its colors until the worker has answered, then with them', () => {
        const session = Session.load(blankView(), text, []);
        const stop = session.run();
        frames.run();
        const before = session.context();
        const read = { late: false };
        workers.keep(true);
        expect(Object.keys(conditionalStyles(before, [[0, 0, 9, 3]], read))).toEqual([]);
        expect(read.late).toBe(true);
        expect(workers.started.at(-1)?.taken.at(-1)).toMatchObject({
            t: 'ask',
            sheet: 'S',
            formula: '=RC>2',
            row: 0,
            column: 0,
            rect: [0, 0, 4, 0],
        });
        // A second paint before the answer asks nothing more, and the answer's frame is a new version.
        const asked = workers.started.at(-1)?.taken.length;
        expect(styled(session)).toEqual([]);
        expect(workers.started.at(-1)?.taken.length).toBe(asked);
        expect(frames.run()).toBe(0);
        workers.keep(false);
        workers.deliver();
        expect(frames.run()).toBe(1);
        expect(session.context()).not.toBe(before);
        // No cell changed, so whoever holds the book keeps it.
        expect(session.context().book).toBe(before.book);
        const after = { late: false };
        expect(Object.keys(conditionalStyles(session.context(), [[0, 0, 9, 3]], after)).sort()).toEqual([
            '2_0',
            '3_0',
            '4_0',
        ]);
        expect(after.late).toBe(false);
        expect(workers.started.at(-1)?.taken.length).toBe(asked);
        stop();
    });

    test('keeps every answer it holds through a batch of values, and through a format, until the new ones land', () => {
        const session = Session.load(blankView(), text, []);
        const stop = session.run();
        frames.run();
        styled(session);
        frames.run();
        expect(styled(session)).toEqual(['2_0', '3_0', '4_0']);
        const worker = workers.started.at(-1);
        workers.keep(true);
        try {
            worker?.take({
                t: 'batch',
                batch: { g: 0, now: 45_000, seed: 1, ops: [{ kind: 'input', sheet: 'S', cells: [[0, 3, { v: 99 }]] }] },
            });
            worker?.take({
                t: 'batch',
                batch: {
                    g: 0,
                    now: 45_000,
                    seed: 1,
                    ops: [{ kind: 'format', sheet: 'S', ranges: [[0, 3, 0, 3]], set: { bl: 1 } }],
                },
            });
            workers.deliver();
            frames.run();
            const ctx = session.context();
            expect(ctx.book.sheet('S')?.value(0, 3)).toBe(99);
            expect(ctx.book.sheet('S')?.look(0, 3).bl).toBe(1);
            // The asks of the new values wait, and the colors of the last answers stay.
            expect(styled(session)).toEqual(['2_0', '3_0', '4_0']);
        } finally {
            workers.keep(false);
            workers.deliver();
            stop();
        }
    });
});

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

    test('a top-N rule on the second sheet counts again once the recalc changed the cells it reads', () => {
        workers.hold(true);
        const session = Session.load(blankView(), text, [formulas]);
        const stop = session.run();
        try {
            frames.run();
            session.step((ctx) => view.changeSheet(ctx, 'T'));
            const styled = () => Object.keys(conditionalStyles(session.context(), [[0, 0, 9, 3]]));
            // The formulas are pending, so the first paint counts nothing.
            expect(styled()).toEqual([]);
            workers.started.at(-1)?.recalc();
            frames.run();
            expect(styled()).toEqual(['4_1']);
        } finally {
            workers.hold(false);
            stop();
        }
    });

    test('a chart over formulas on the second sheet draws again once the recalc changed them', () => {
        workers.hold(true);
        const session = Session.load(blankView(), text, [formulas]);
        const stop = session.run();
        try {
            frames.run();
            const drawn = () => {
                const ctx = session.context();
                const record = ctx.book.sheet('T')?.records('chart').get('c');
                if (!record) throw new Error('no chart');
                return sheetChartSvg(ctx, 'c', record);
            };
            const before = drawn();
            workers.started.at(-1)?.recalc();
            frames.run();
            expect(drawn()).not.toBe(before);
        } finally {
            workers.hold(false);
            stop();
        }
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
