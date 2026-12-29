import { afterEach, describe, expect, mock, setSystemTime, spyOn, test } from 'bun:test';
import { GRID_ROWS, toA1 } from '@workspace/formula/text';
import { DEFAULT_CHART_SERIES_STYLE, newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import { MAX_SHEETS } from '@workspace/lib/sheets/limits';
import type { Batch, ConditionalFormatRecord, Op, Placed, Rect } from '@workspace/lib/sheets/ops';
import { WHOLE_GRID } from '@workspace/lib/sheets/rect';
import type { CellLink } from '@workspace/lib/sheets/types';
import { readEntry } from '@workspace/lib/sheets/yjs-state';
import type { ListedCell } from '@workspace/lib/test/sheet-runs';
import { sheetAdd } from '@workspace/lib/test/sheet-runs';
import { generateKeyBetween } from '@workspace/lib/vector';
import { applyOps } from '../../../engine/book/apply-ops';
import type { ToWorker } from '../../../engine/book/book-worker';
import type { Intent } from '../../../engine/book/derive';
import type { Book } from '../../../engine/book/handle';
import { cellsOf } from '../../../engine/book/handle';
import { loadBook } from '../../../engine/book/load-book';
import { Workbook } from '../../../engine/book/workbook';
import * as ahead from '../../../state/ahead';
import type { Context } from '../../../state/context';
import { handleCopy, handleCut } from '../../../state/events/copy';
import { closeCellEditor } from '../../../state/modules/cell-editor';
import { sheetChartSvg } from '../../../state/modules/chart';
import { conditionalStyles } from '../../../state/modules/condition-format';
import { createFilterOptions } from '../../../state/modules/filter';
import { showLinkCard } from '../../../state/modules/hyperlink';
import { calcSelectionInfo, extendWholeLines, selectAll } from '../../../state/modules/selection';
import { handleFormatPainter } from '../../../state/modules/toolbar';
import { CELL_GONE } from '../../../state/notices';
import type { Recipe } from '../../../state/session';
import { mayEdit, Session, warmBookWorker } from '../../../state/session';
import type { Axis } from '../../../state/types';
import * as view from '../../../state/view';
import { reachView } from '../../../state/view';
import { fill } from '../../../state/writers/blocks';
import { clearCells, toggleTickBox } from '../../../state/writers/cells';
import { sortRange, sortSelection } from '../../../state/writers/data';
import { addSheet, deleteSheet, duplicateSheet, placeSheet } from '../../../state/writers/layout';
import { deleteLines, insertLines } from '../../../state/writers/lines';
import { removeLink } from '../../../state/writers/links';
import { formatCells, paintFormat } from '../../../state/writers/looks';
import { pasteCells } from '../../../state/writers/paste/paste';
import { insertTickBox } from '../../../state/writers/rules';
import { typeCell, typedCells } from '../../../state/writers/typing';
import type { SheetSpec } from '../../book';
import { inputOp, workbookOf } from '../../book';
import { byCell } from '../../cell-styles';
import { documentOf } from '../../document';
import { batchOf, randomAnyOp, randomBookContent } from '../../engine/book/batches';
import { linesOp, randomOf } from '../../engine/book/book-fixtures';
import { decoded } from '../../engine/book/bytes';
import { modelAfter, modelOf } from '../../engine/book/model';
import { bookOf, refusalOf, sheetOf } from '../../engine/book/room-fixtures';
import { DrawnCases, seedChunks } from '../../seeds';
import { workers } from '../../workers';
import { blankView, installFrames } from './frames';

const stylesIn = (...args: Parameters<typeof conditionalStyles>) => byCell(conditionalStyles(...args));

const frames = installFrames();
// A grid that keeps the Session it runs: one handed in its place is never run.
const kept = (_next: Session) => {};
const none = { texts: [], shapes: [], kept: [], errors: [] };

// The host's word that the grid may edit, as the Workbook's effect gives it once the document has loaded.
function allow(session: Session): void {
    session.step((ctx) => {
        ctx.allowEdit = mayEdit(ctx, true);
        createFilterOptions(ctx);
    });
}

// The tab's own edit through the door, on a grid that may edit.
function edit(session: Session, ops: Op[]): void {
    allow(session);
    session.step((_, apply) => apply(ops));
}

function settled(snapshot: string | undefined, batches: readonly (Batch | null)[] = []): Context {
    const session = Session.load(blankView(), documentOf(snapshot, batches).stored);
    const stop = session.run(kept);
    frames.run();
    allow(session);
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
    book.engine.recalc();
    return cellsOf(book, book.engine);
}

// The cases a law's log drew: each batch the book lands or refuses, and the kinds of the ops that landed.
function countLog(drawn: DrawnCases, snapshot: string, batches: readonly (Batch | null)[]): void {
    const book = new Workbook(decoded(snapshot));
    for (const batch of batches) {
        if (!batch) continue;
        const key = refusalOf(() => applyOps(book, batch.ops));
        drawn.count(key ? `refused ${key}` : 'landed');
        if (key) continue;
        book.setClock(batch.now, batch.seed);
        for (const { kind } of batch.ops) drawn.count(kind);
    }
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

    test("the grid may edit once the document has loaded as itself, and never past the host's word", () => {
        const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 1 } }).content());
        workers.keep(true);
        const session = Session.load(blankView(), documentOf(text).stored);
        const stop = session.run(kept);
        try {
            expect(mayEdit(session.context(), true)).toBe(false);
            workers.deliver();
            frames.run();
            expect(mayEdit(session.context(), true)).toBe(true);
            expect(mayEdit(session.context(), false)).toBe(false);
        } finally {
            workers.keep(false);
            stop();
        }
        expect(mayEdit(settled('{'), true)).toBe(false);
    });

    test('lands the log on the snapshot and computes what it left', () => {
        const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 1, B1: '=A1*2' } }).content());
        const typed: Batch = {
            g: 0,
            now: 45_001,
            seed: 1,
            ops: [inputOp('S', { cells: [[0, 0, { v: 5 }]] })],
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
                inputOp('S', {
                    cells: [
                        [0, 1, { f: '=RC[-1]+1' }],
                        [1, 1, { f: '=R[-1]C+1' }],
                    ],
                }),
            ],
        };
        const session = Session.load(blankView(), documentOf(text, [typed]).stored);
        const first = session.context();
        expect(first.book.sheets().map(({ id }) => id)).toEqual(['loading']);
        expect(first.currentSheetId).toBe('loading');
        expect(first.computing).toBe(true);
        let versions = 0;
        session.subscribe(() => {
            versions += 1;
        });
        const stop = session.run(kept);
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
            look: { bg: '#ff0000' },
            conditionName: 'formula',
            conditionValue: ['=TRUE'],
            ranges: [
                [0, 0, 1, 0],
                [0, 2, 1, 2],
            ],
        };
        const ruled = encodeBook(workbookOf({ id: 'S', records: { conditionalFormat: { rule } } }).content());
        expect(ruled).not.toBe(text);
        const session = Session.load(blankView(), documentOf(ruled, []).stored);
        const stop = session.run(kept);
        let versions = 0;
        session.subscribe(() => {
            versions += 1;
        });
        // Two asks, two answers, one frame.
        stylesIn(session.context(), [[0, 0, 5, 5]]);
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
        const session = Session.load(blankView(), documentOf(uncomputed, []).stored);
        const stop = session.run(kept);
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
        const session = Session.load(blankView(), documentOf(text, []).stored);
        const stop = session.run(kept);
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
            ops: [inputOp('S', { cells: [[0, 1, { f: '=RC[-1]+1' }]] })],
        };
        workers.hold(true);
        const session = Session.load(blankView(), documentOf(text, [formula]).stored);
        const stop = session.run(kept);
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
        const session = Session.load(
            blankView(),
            documentOf(text.replace('"computed":true', '"computed":false')).stored,
        );
        const stop = session.run(kept);
        workers.hold(false);
        workers.started.at(-1)?.recalc();
        const loaded = session.context();
        stop();
        expect(frames.run()).toBe(0);
        expect(session.context()).toBe(loaded);
    });

    test('a session run again, as a remount does, loads the document in a new worker', () => {
        const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 7 } }).content());
        const session = Session.load(blankView(), documentOf(text, []).stored);
        session.run(kept)();
        const stop = session.run(kept);
        frames.run();
        stop();
        expect(session.context().book.sheet('S')?.value(0, 0)).toBe(7);
    });

    test('a step changes the view alone and tells the readers', () => {
        const session = Session.load(blankView(), documentOf(undefined, []).stored);
        const before = session.context();
        let told = 0;
        session.subscribe(() => {
            told += 1;
        });
        session.step((ctx) => {
            ctx.warning = 'told';
        });
        expect(told).toBe(1);
        expect(session.context().warning).toBe('told');
        expect(session.context().book).toBe(before.book);
        expect(before.warning).toBeUndefined();
        session.step(() => {});
        expect(told).toBe(1);
    });

    test("every step and version lays the view out on the cell area's scroll, which no scroll tick steps for", () => {
        const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 1 } }).content());
        const document = documentOf(text);
        const session = Session.load(blankView(), document.stored);
        const stop = session.run(kept);
        frames.run();
        const scroll = session.context().getRefs().globalCache;
        session.step((ctx) => Object.assign(ctx, { cellmainHeight: 400, cellmainWidth: 800 }));
        // Scrolled to the end, where the grid grows a screen past it.
        scroll.scrollTop = (session.context().visibledatarow.at(-1) ?? 0) - 200;
        session.step((ctx) => reachView(ctx));
        expect(session.context().scrollTop).toBe(scroll.scrollTop);
        // On to the end of the room it grew, with no step, then a peer's row height lays the view out a screen past it.
        scroll.scrollTop = (session.context().visibledatarow.at(-1) ?? 0) - 400;
        const format: Op = { kind: 'format', sheet: 'S', lines: 'rows', spans: [[0, 0]], set: { size: 30, custom: 1 } };
        document.peers(0, { g: 0, now: 45_000, seed: 1, ops: [format] });
        frames.run();
        stop();
        expect(session.context().visibledatarow.at(-1) ?? 0).toBeGreaterThanOrEqual(scroll.scrollTop + 800);
    });

    test('a version names the runs of cells the recalc changed, after the load that changed all', () => {
        const formulas: Batch = {
            g: 0,
            now: 45_001,
            seed: 1,
            ops: [
                inputOp('S', {
                    runs: [
                        [[0, 1, 9, 1], { f: '=ROW()' }],
                        [[10, 2, 19, 2], { f: '=ROW()' }],
                    ],
                }),
            ],
        };
        workers.hold(true);
        const session = Session.load(
            blankView(),
            documentOf(encodeBook(workbookOf({ id: 'S' }).content()), [formulas]).stored,
        );
        const named: view.Changed[] = [];
        const settles = spyOn(view, 'settleView').mockImplementation((_ctx, changed) => {
            named.push(changed);
        });
        const stop = session.run(kept);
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
        const session = Session.load(blankView(), documentOf(text, []).stored);
        const stop = session.run(kept);
        frames.run();
        const loaded = session.context().book;
        const worker = workers.started.at(-1);
        const batch = (at: number, op: Op) =>
            worker?.take({
                t: 'log',
                at,
                entries: [JSON.stringify({ g: 0, now: 45_000, seed: 1, ops: [op] })],
                own: false,
            });
        batch(0, { kind: 'format', sheet: 'S', ranges: [[0, 0, 0, 0]], set: { bl: 1 } });
        frames.run();
        // A new handle, so the readers that hold the last one read again.
        expect(session.context().book).not.toBe(loaded);
        expect(session.context().book.sheet('S')?.look(0, 0).bl).toBe(1);
        const before = session.context().visibledatarow[1];
        batch(1, { kind: 'format', sheet: 'S', lines: 'rows', spans: [[0, 0]], set: { size: 60, custom: 1 } });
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
            const document = documentOf(text);
            const session = Session.load(blankView(), document.stored);
            const stop = session.run(kept);
            frames.run();
            allow(session);
            document.peers(0, { g: 0, now: 45_000, seed: 1, ops });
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

    test("opens on the first sheet when another has the blank book's sheet id, as an import's second sheet does", () => {
        const text = encodeBook(workbookOf({ id: 'sheet-0' }, { id: 'sheet-1' }).content());
        expect(settled(text).currentSheetId).toBe('sheet-0');
    });
});

describe('a worker that fails', () => {
    const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 3, B1: '=A1+1' } }).content());
    // A Session running on the document, and the Sessions it handed the grid in its place.
    const running = (document = documentOf(text)) => {
        const session = Session.load(blankView(), document.stored);
        const next: Session[] = [];
        const stop = session.run((again) => next.push(again));
        return { document, session, next, stop };
    };

    test('ends, and hands the grid a Session that loads the document again', () => {
        const { session, next, stop } = running();
        frames.run();
        const count = workers.started.length;
        const shown = session.context();
        workers.started.at(-1)?.fail();
        expect(next).toHaveLength(1);
        // The Session starts no worker itself, and keeps showing what it showed.
        expect(workers.started).toHaveLength(count);
        expect(workers.started[count - 1].terminated).toBe(true);
        frames.run();
        stop();
        expect(session.context()).toBe(shown);
    });

    test('the Session that loads the document again shows what the last one showed until its load lands', () => {
        const { document, session: first, next, stop } = running();
        frames.run();
        first.context().getRefs().globalCache.scrollTop = 40;
        first.step(() => {});
        workers.started.at(-1)?.fail();
        stop();
        document.log.push(
            JSON.stringify({ g: 0, now: 45_001, seed: 1, ops: [inputOp('S', { cells: [[0, 0, { v: 10 }]] })] }),
        );
        workers.keep(true);
        const [second] = next;
        const stopSecond = second.run(kept);
        try {
            expect(second.context().book).toBe(first.context().book);
            expect(second.context().currentSheetId).toBe('S');
            expect(second.context().book.sheet('S')?.value(0, 0)).toBe(3);
            workers.keep(false);
            workers.deliver();
            frames.run();
            expect(second.context().book.sheet('S')?.value(0, 1)).toBe(11);
            expect(second.context().scrollTop).toBe(40);
        } finally {
            workers.keep(false);
            stopSecond();
        }
    });

    test('a document that fails the worker after a failure too, before it settled, is shown blank and read-only', () => {
        const { next, stop } = running();
        frames.run();
        workers.started.at(-1)?.fail();
        stop();
        const [second] = next;
        const more: Session[] = [];
        workers.breakAt(({ t }) => t === 'load');
        const count = workers.started.length;
        const stopSecond = second.run((again) => more.push(again));
        try {
            expect(workers.started).toHaveLength(count + 1);
            expect(more).toEqual([]);
            frames.run();
            const ctx = second.context();
            expect(ctx.refusal).toBe('unreadable');
            expect(ctx.allowEdit).toBe(false);
            expect(ctx.computing).toBe(false);
            expect(ctx.currentSheetId).toBe('sheet-1');
            expect(ctx.book.sheets().map(({ id }) => id)).toEqual(['sheet-1']);
        } finally {
            workers.breakAt(null);
            stopSecond();
        }
    });

    test('a worker that settled after a failure and fails later is one more load, not the end', () => {
        const { next, stop } = running();
        frames.run();
        workers.started.at(-1)?.fail();
        stop();
        const [second] = next;
        const more: Session[] = [];
        const stopSecond = second.run((again) => more.push(again));
        frames.run();
        expect(second.context().computing).toBe(false);
        workers.started.at(-1)?.fail();
        stopSecond();
        expect(more).toHaveLength(1);
        expect(second.context().refusal).toBeUndefined();
    });

    test('a worker that loaded but never settled after a failure ends the tries', () => {
        const { next, stop } = running(documentOf(text.replace('"computed":true', '"computed":false')));
        frames.run();
        workers.started.at(-1)?.fail();
        stop();
        const [second] = next;
        const more: Session[] = [];
        workers.hold(true);
        const stopSecond = second.run((again) => more.push(again));
        try {
            frames.run();
            expect(second.context().computing).toBe(true);
            workers.started.at(-1)?.fail();
            frames.run();
            expect(more).toEqual([]);
            expect(second.context().refusal).toBe('unreadable');
        } finally {
            workers.hold(false);
            stopSecond();
        }
    });

    test('a worker that settles after a failure and fails within the same frame loads once more', () => {
        const { next, stop } = running(documentOf(text.replace('"computed":true', '"computed":false')));
        frames.run();
        workers.started.at(-1)?.fail();
        stop();
        const [second] = next;
        const more: Session[] = [];
        workers.hold(true);
        const stopSecond = second.run((again) => more.push(again));
        try {
            frames.run();
            expect(second.context().computing).toBe(true);
            workers.started.at(-1)?.recalc();
            workers.started.at(-1)?.fail();
            frames.run();
            expect(more).toHaveLength(1);
            expect(second.context().refusal).toBeUndefined();
        } finally {
            workers.hold(false);
            stopSecond();
        }
    });

    test('a worker it ended no longer reaches the session', () => {
        const { session, next, stop } = running();
        frames.run();
        const first = workers.started.at(-1);
        first?.fail();
        // The failed worker's late error and late post change nothing, and ask for nothing more.
        first?.fail();
        first?.post({
            t: 'book',
            taken: 0,
            fresh: true,
            g: 0,
            steps: [0, 0],
            refusal: 'unreadable',
            values: { runs: [], news: none, text: 0 },
            settled: true,
        });
        frames.run();
        stop();
        expect(next).toHaveLength(1);
        expect(session.context().refusal).toBeUndefined();
        expect(session.context().book.sheet('S')?.value(0, 1)).toBe(4);
    });
    test("a stopped worker's late error after a failure shows nothing", () => {
        const { next, stop } = running(documentOf(text.replace('"computed":true', '"computed":false')));
        frames.run();
        workers.started.at(-1)?.fail();
        stop();
        const [second] = next;
        workers.hold(true);
        const stopSecond = second.run(kept);
        try {
            frames.run();
            stopSecond();
            workers.started.at(-1)?.fail();
            frames.run();
            expect(second.context().refusal).toBeUndefined();
        } finally {
            workers.hold(false);
        }
    });
});

describe('the document changed under the grid', () => {
    const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 3, B1: '=A1+1' } }).content());

    test("the host's word ends the Session and hands the grid one that loads the document again, once", () => {
        const document = documentOf(text);
        const session = Session.load(blankView(), document.stored);
        const next: Session[] = [];
        const stop = session.run((again) => next.push(again));
        frames.run();
        const worker = workers.started.at(-1);
        document.again();
        document.again();
        expect(next).toHaveLength(1);
        expect(worker?.terminated).toBe(true);
        expect(next[0].context().book).toBe(session.context().book);
        stop();
    });

    test('the Session handed over starts as a fresh one: no scroll asked again, no steps to undo, and computing', () => {
        const document = documentOf(text);
        const session = Session.load(blankView(), document.stored);
        const next: Session[] = [];
        const stop = session.run((again) => next.push(again));
        frames.run();
        allow(session);
        session.step((ctx, apply) => {
            ctx.scrollRequest = { top: 9440 };
            apply([cell(0, 0, { v: 4 })]);
        });
        frames.run();
        expect(session.context()).toMatchObject({ computing: false, steps: [1, 0], scrollRequest: { top: 9440 } });
        document.again();
        expect(next[0].context()).toMatchObject({ computing: true, steps: [0, 0] });
        expect(next[0].context().scrollRequest).toBeUndefined();
        stop();
    });

    test('a Session the grid stopped takes no word of the host', () => {
        const document = documentOf(text);
        const session = Session.load(blankView(), document.stored);
        const next: Session[] = [];
        const stop = session.run((again) => next.push(again));
        frames.run();
        stop();
        document.again();
        expect(next).toEqual([]);
    });

    test("a document shown as unreadable loads again at the host's word, as a new snapshot may be readable", () => {
        const document = documentOf(text);
        const session = Session.load(blankView(), document.stored);
        const next: Session[] = [];
        const stop = session.run((again) => next.push(again));
        frames.run();
        workers.started.at(-1)?.fail();
        const [second] = next;
        stop();
        workers.breakAt(({ t }) => t === 'load');
        const more: Session[] = [];
        const stopSecond = second.run((again) => more.push(again));
        workers.breakAt(null);
        frames.run();
        expect(second.context().refusal).toBe('unreadable');
        document.again();
        expect(more).toHaveLength(1);
        stopSecond();
    });

    test('a Session made after a book fell behind its log loads once more when its worker fails before it settled', () => {
        const document = documentOf(text);
        const session = Session.load(blankView(), document.stored);
        const next: Session[] = [];
        const stop = session.run((again) => next.push(again));
        frames.run();
        workers.started.at(-1)?.take({ t: 'log', at: 7, entries: [null], own: false });
        stop();
        const [second] = next;
        const more: Session[] = [];
        workers.breakAt(({ t }) => t === 'load');
        const stopSecond = second.run((again) => more.push(again));
        workers.breakAt(null);
        expect(more).toHaveLength(1);
        stopSecond();
    });

    test('a Session made after a reload, not a failure, loads once more when its worker fails before it settled', () => {
        const document = documentOf(text);
        const session = Session.load(blankView(), document.stored);
        const next: Session[] = [];
        const stop = session.run((again) => next.push(again));
        frames.run();
        document.again();
        stop();
        const [second] = next;
        const more: Session[] = [];
        workers.breakAt(({ t }) => t === 'load');
        const stopSecond = second.run((again) => more.push(again));
        workers.breakAt(null);
        expect(more).toHaveLength(1);
        stopSecond();
    });
});

describe('the log', () => {
    const box = { index: 'a0', x: 0, y: 0, width: 100, height: 50, mediaName: 'a.png' };
    const text = encodeBook(
        workbookOf({ id: 'S', cells: { A1: 'old', B1: '=A1&"!"' }, records: { image: { i1: box } } }).content(),
    );
    const typed = (row: number, v: string): Op => inputOp('S', { cells: [[row, 0, { v }]] });
    // A change of the image's place, as a field of the object panel writes it.
    const moved = (x: number): Op => ({ kind: 'record', sheet: 'S', type: 'image', id: 'i1', set: { x } });
    const batch = (row: number, v: string): Batch => ({ g: 0, now: 45_001, seed: 1, ops: [typed(row, v)] });
    const open = (entries: Batch[] = []) => {
        const document = documentOf(text, entries);
        const session = Session.load(blankView(), document.stored);
        const stop = session.run(kept);
        frames.run();
        const worker = workers.started.at(-1);
        if (!worker) throw new Error('no worker');
        const value = (row: number, column = 0) => session.context().book.sheet('S')?.value(row, column);
        // The entries of the log as batches of ops.
        const logged = () => document.log.map((entry) => (entry === null ? null : JSON.parse(entry).ops));
        return { document, session, stop, worker, value, logged };
    };

    test('an own edit enters the log at its end, stamped with the generation and the clock, and reaches the worker', () => {
        const { document, session, stop, worker, value } = open([batch(5, 'first')]);
        setSystemTime(new Date(2026, 0, 5, 9));
        edit(session, [typed(0, 'mine')]);
        frames.run();
        stop();
        expect(document.log).toHaveLength(2);
        const entry: Batch = JSON.parse(document.log[1] ?? '');
        expect(entry.g).toBe(0);
        expect(entry.ops).toEqual([typed(0, 'mine')]);
        expect(Number.isInteger(entry.seed)).toBe(true);
        // The serial of the local time, 9:00 on 5 January 2026.
        expect(entry.now).toBe(46_027.375);
        expect(worker.taken.at(-1)).toEqual({ t: 'log', at: 1, entries: [document.log[1]], own: true });
        expect([value(0), value(0, 1)]).toEqual(['mine', 'mine!']);
    });

    test("a peer's entries reach the worker with the index they took, and show", () => {
        const { document, stop, worker, value } = open([batch(5, 'first')]);
        document.peers(1, batch(0, 'theirs'), batch(1, 'theirs too'));
        frames.run();
        stop();
        expect(worker.taken.at(-1)).toEqual({ t: 'log', at: 1, entries: document.log.slice(1), own: false });
        expect([value(0), value(1), value(5)]).toEqual(['theirs', 'theirs too', 'first']);
    });

    test('an edit before the load has landed, and one on a refused document, enters no log', () => {
        workers.keep(true);
        const early = documentOf(text);
        const session = Session.load(blankView(), early.stored);
        const stop = session.run(kept);
        edit(session, [typed(0, 'early')]);
        session.undo(false);
        workers.keep(false);
        workers.deliver();
        stop();
        expect(early.log).toEqual([]);
        expect(workers.started.at(-1)?.taken.map(({ t }) => t)).toEqual(['load']);
        const refused = documentOf('{');
        const blank = Session.load(blankView(), refused.stored);
        const stopBlank = blank.run(kept);
        frames.run();
        edit(blank, [inputOp('sheet-1', { cells: [[0, 0, { v: 1 }]] })]);
        stopBlank();
        expect(refused.log).toEqual([]);
    });

    test('a stopped session writes nothing more into the log', () => {
        const { document, session, stop } = open();
        stop();
        edit(session, [typed(0, 'late')]);
        session.undo(false);
        expect(document.log).toEqual([]);
    });

    test('an edit whose text is past the batch bound enters no log, and says so', () => {
        const { document, session, stop } = open();
        const long = 'x'.repeat(131_000);
        const cells = Array.from({ length: 130 }, (_, row): [number, number, { v: string }] => [row, 0, { v: long }]);
        edit(session, [{ kind: 'input', sheet: 'S', cells }]);
        frames.run();
        stop();
        expect(document.log).toEqual([]);
        expect(session.context().warning).toBe('This edit is too large.');
    });

    test('an edit no reader of the log would read enters no log, and says so', () => {
        const { document, session, stop } = open();
        edit(session, [typed(1_048_576, 'past the last row')]);
        frames.run();
        stop();
        expect(document.log).toEqual([]);
        expect(session.context().warning).toBe('This edit could not be made.');
    });

    test('a press of undo appends the batch the worker made, and redo the edit again', () => {
        const { session, stop, value, logged } = open();
        edit(session, [typed(0, 'typo')]);
        session.undo(false);
        frames.run();
        expect(value(0)).toBe('old');
        expect(logged()).toEqual([[typed(0, 'typo')], [typed(0, 'old')]]);
        session.undo(true);
        frames.run();
        stop();
        expect(value(0)).toBe('typo');
        expect(logged()).toHaveLength(3);
    });

    test('undo of a paste shows a new book, in an empty column and where a longer one shrinks', () => {
        const session = Session.load(
            blankView(),
            documentOf(encodeBook(workbookOf({ id: 'S', cells: { A1: 1, B1: 5 } }).content())).stored,
        );
        const stop = session.run(kept);
        frames.run();
        for (const column of [1, 9]) {
            edit(session, [inputOp('S', { cells: [2, 3].map((row) => [row, column, { v: 7 }]) })]);
            frames.run();
            const { book } = session.context();
            session.undo(false);
            frames.run();
            expect(session.context().book).not.toBe(book);
            expect(session.context().book.sheet('S')?.value(3, column)).toBeNull();
        }
        stop();
    });

    test('the edits made while a gesture is held reach the worker with its mark, undo as one step, and one after its release stands alone', () => {
        const { session, stop, worker } = open();
        const x = () => session.context().book.sheet('S')?.records('image').get('i1')?.x;
        edit(session, [typed(0, 'before')]);
        const release = session.beginGesture();
        for (const at of [10, 20, 30]) edit(session, [moved(at)]);
        release();
        edit(session, [typed(1, 'after')]);
        frames.run();
        const joins = worker.taken.flatMap((message) => (message.t === 'log' ? [message.join] : []));
        expect(joins[0]).toBeUndefined();
        expect(joins[1]).toBeNumber();
        expect(joins.slice(1, 4)).toEqual([joins[1], joins[1], joins[1]]);
        expect(joins[4]).toBeUndefined();
        expect(session.context().steps).toEqual([3, 0]);
        session.undo(false);
        frames.run();
        session.undo(false);
        frames.run();
        expect([x(), session.context().steps]).toEqual([0, [1, 2]]);
        // A release after the next gesture began leaves that one held.
        const next = session.beginGesture();
        release();
        edit(session, [moved(40)]);
        edit(session, [moved(50)]);
        next();
        frames.run();
        stop();
        expect(session.context().steps).toEqual([2, 0]);
    });

    test('a gesture begun while one is held leaves the outer one in charge: its release ends no join', () => {
        const { session, stop, worker } = open();
        const outer = session.beginGesture();
        edit(session, [moved(10)]);
        const inner = session.beginGesture();
        edit(session, [moved(20)]);
        inner();
        edit(session, [moved(30)]);
        outer();
        frames.run();
        stop();
        const joins = worker.taken.flatMap((message) => (message.t === 'log' ? [message.join] : []));
        expect(joins[0]).toBeNumber();
        expect(joins).toEqual([joins[0], joins[0], joins[0]]);
        expect(session.context().steps).toEqual([1, 0]);
    });

    test('typo, undo, retype while the worker is busy: the retype is refused with a notice, and the editor keeps it', () => {
        const { session, stop, value, logged, worker } = open();
        edit(session, [typed(0, 'typo')]);
        workers.keep(true);
        try {
            session.undo(false);
            let took: boolean | undefined;
            session.step((ctx, apply) => {
                took = typeCell(ctx, apply, 0, 0, 'right');
            });
            expect(took).toBe(false);
            expect(session.context().warning).toBe('Undoing, one moment.');
            expect(logged()).toEqual([[typed(0, 'typo')]]);
            expect(worker.taken.map(({ t }) => t)).toEqual(['load', 'log', 'undo']);
            workers.keep(false);
            workers.deliver();
            frames.run();
            expect(value(0)).toBe('old');
            // Once the press's post landed, the retype enters the log after the press.
            edit(session, [typed(0, 'right')]);
            frames.run();
            expect(logged()).toEqual([[typed(0, 'typo')], [typed(0, 'old')], [typed(0, 'right')]]);
            expect(value(0)).toBe('right');
        } finally {
            workers.keep(false);
            stop();
        }
    });

    test('a redo waits as an undo does, and an edit of a held gesture is refused meanwhile', () => {
        const { session, stop, value, logged } = open();
        edit(session, [typed(0, 'typo')]);
        session.undo(false);
        frames.run();
        const release = session.beginGesture();
        workers.keep(true);
        try {
            session.undo(true);
            edit(session, [moved(20)]);
            expect(session.context().warning).toBe('Undoing, one moment.');
            workers.keep(false);
            workers.deliver();
            frames.run();
            expect(value(0)).toBe('typo');
            expect(logged()).toHaveLength(3);
        } finally {
            release();
            workers.keep(false);
            stop();
        }
    });

    test('a press while one waits for its post is ignored', () => {
        const { session, stop, value, worker } = open();
        edit(session, [typed(0, 'a')]);
        edit(session, [typed(0, 'b')]);
        workers.keep(true);
        try {
            session.undo(false);
            session.undo(false);
            session.undo(true);
            expect(worker.taken.filter(({ t }) => t === 'undo')).toHaveLength(1);
            workers.keep(false);
            workers.deliver();
            frames.run();
            expect(value(0)).toBe('a');
            // The post of the press came: the next press is taken.
            session.undo(false);
            frames.run();
            expect(value(0)).toBe('old');
        } finally {
            workers.keep(false);
            stop();
        }
    });

    test('a press on an empty stack is answered, so the next edit is taken', () => {
        const { session, stop, logged } = open();
        session.undo(false);
        edit(session, [typed(0, 'after')]);
        frames.run();
        stop();
        expect(logged()).toEqual([[typed(0, 'after')]]);
        expect(session.context().warning).toBeUndefined();
    });

    test('a book that fell behind its log hands the grid a Session that loads again, and the old one writes no more', () => {
        const document = documentOf(text);
        const session = Session.load(blankView(), document.stored);
        const next: Session[] = [];
        const stop = session.run((again) => next.push(again));
        frames.run();
        const worker = workers.started.at(-1);
        if (!worker) throw new Error('no worker');
        // An entry before the ones the worker can take back.
        worker.take({ t: 'log', at: 7, entries: [null], own: false });
        expect(next).toHaveLength(1);
        expect(worker.terminated).toBe(true);
        session.undo(false);
        edit(session, [typed(0, 'late')]);
        stop();
        expect(document.log).toEqual([]);
    });

    test('a notice of the worker shows as the warning, in the next version', () => {
        const { session, stop, document } = open();
        edit(session, [{ kind: 'lines', sheet: 'S', rows: true, insert: true, spans: [[0, 0]] }]);
        document.peers(1, batch(9, 'peer'));
        session.undo(false);
        frames.run();
        stop();
        expect(session.context().warning).toBe(
            "This spreadsheet was replaced or edited by someone else, so this can't be undone anymore.",
        );
    });
});

describe('the worker started ahead', () => {
    const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 5 } }).content());

    test('is the one the next session loads in, and only that one', () => {
        warmBookWorker();
        const count = workers.started.length;
        const spare = workers.started.at(-1);
        const one = Session.load(blankView(), documentOf(text, []).stored);
        const stopOne = one.run(kept);
        expect(workers.started).toHaveLength(count);
        expect(spare?.taken.map(({ t }) => t)).toEqual(['load']);
        const two = Session.load(blankView(), documentOf(text, []).stored);
        const stopTwo = two.run(kept);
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
        const session = Session.load(blankView(), documentOf(text, []).stored);
        const stop = session.run(kept);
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
        const session = Session.load(blankView(), documentOf(text, []).stored);
        const stop = session.run(kept);
        stop();
        expect(workers.started.at(-1)).not.toBe(spare);
        expect(spare?.taken).toEqual([]);
    });

    test('is left running by its starter once a session took it', () => {
        const end = warmBookWorker();
        const spare = workers.started.at(-1);
        const session = Session.load(blankView(), documentOf(text, []).stored);
        const stop = session.run(kept);
        end();
        expect(spare?.terminated).toBe(false);
        stop();
    });
});

// The canvas repaints the cells a reader is told of and no others, so a cell left out here stays on the screen as it was.
describe('the cells a reader is told of', () => {
    const text = encodeBook(workbookOf({ id: 'S', cells: { A1: 1, B1: '=A1+1' } }).content());
    const input = (row: number, column: number, v: number): Op => inputOp('S', { cells: [[row, column, { v }]] });

    // What each version told since the document loaded, its worker's posts held back until the test delivers them.
    function telling() {
        const document = documentOf(text);
        const session = Session.load(blankView(), document.stored);
        const stop = session.run(kept);
        frames.run();
        allow(session);
        workers.keep(true);
        const told: view.Changed[] = [];
        session.subscribe((changed) => told.push(changed));
        const deliver = () => {
            workers.deliver();
            frames.run();
        };
        const end = () => {
            workers.keep(false);
            stop();
        };
        return { document, session, told, deliver, end };
    }

    test.each<[string, Op, Rect]>([
        ['a value', input(3, 2, 7), [3, 2, 3, 2]],
        ['a format', { kind: 'format', sheet: 'S', ranges: [[4, 0, 5, 1]], set: { bl: 1 } }, [4, 0, 5, 1]],
    ])('are those of an own edit of %s, and none when its post repeats it', (_name, op, rect) => {
        const { session, told, deliver, end } = telling();
        session.step((_, apply) => apply([op]));
        expect(told).toEqual([[['S', rect]]]);
        const { book, visibledatarow } = session.context();
        deliver();
        expect(told.flat()).toEqual([['S', rect]]);
        expect(session.context().computing).toBe(false);
        expect(session.context().book).toBe(book);
        expect(session.context().visibledatarow).toBe(visibledatarow);
        end();
    });

    test('are those a formula computed anew when the post of the value it reads lands', () => {
        const { session, told, deliver, end } = telling();
        session.step((_, apply) => apply([input(0, 0, 5)]));
        deliver();
        expect(told.flat()).toEqual([
            ['S', [0, 0, 0, 0]],
            ['S', [0, 1, 0, 1]],
        ]);
        expect(session.context().book.sheet('S')?.value(0, 1)).toBe(6);
        end();
    });

    test("are a peer's cells, and the own one a peer's edit of the same cell takes back", () => {
        const { document, session, told, deliver, end } = telling();
        document.peers(0, { g: 0, now: 45_000, seed: 1, ops: [input(8, 3, 2)] });
        deliver();
        expect(told.flat()).toEqual([['S', [8, 3, 8, 3]]]);
        told.length = 0;
        session.step((_, apply) => apply([input(8, 3, 3)]));
        document.peers(document.log.length, { g: 0, now: 45_000, seed: 1, ops: [input(8, 3, 4)] });
        deliver();
        expect(told.at(0)).toEqual([['S', [8, 3, 8, 3]]]);
        expect(told.slice(1).flat()).toContainEqual(['S', [8, 3, 8, 3]]);
        expect(session.context().book.sheet('S')?.value(8, 3)).toBe(4);
        end();
    });

    test('are none for a step that edits nothing and for an edit the grid refused', () => {
        const { session, told, end } = telling();
        session.step((ctx) => {
            ctx.showGridLines = false;
        });
        session.step((_, apply) => apply([input(0, GRID_ROWS, 1)]));
        expect(told.flat()).toEqual([]);
        end();
    });

    test('are the whole sheet for a row height, which moves the rows below, and none when its post repeats it', () => {
        const { session, told, deliver, end } = telling();
        const before = session.context().visibledatarow;
        session.step((_, apply) =>
            apply([{ kind: 'format', sheet: 'S', lines: 'rows', spans: [[0, 0]], set: { size: 60 } }]),
        );
        const { visibledatarow } = session.context();
        expect(visibledatarow[1]).toBeGreaterThan(before[1]);
        expect(told).toEqual([[['S', WHOLE_GRID]]]);
        deliver();
        expect(told.flat()).toEqual([['S', WHOLE_GRID]]);
        expect(session.context().visibledatarow).toBe(visibledatarow);
        end();
    });
});

describe('a formula rule', () => {
    const rule: ConditionalFormatRecord = {
        type: 'default',
        order: 'a0',
        look: { bg: '#ff0000' },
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
    const styled = (session: Session) => Object.keys(stylesIn(session.context(), [[0, 0, 9, 3]])).sort();

    test('paints without its colors until the worker has answered, then with them', () => {
        const session = Session.load(blankView(), documentOf(text, []).stored);
        const stop = session.run(kept);
        frames.run();
        const before = session.context();
        const read = { late: false };
        workers.keep(true);
        expect(Object.keys(stylesIn(before, [[0, 0, 9, 3]], read))).toEqual([]);
        expect(read.late).toBe(true);
        expect(workers.started.at(-1)?.taken.at(-1)).toMatchObject({
            t: 'ask',
            sheet: 'S',
            formula: '=RC>2',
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
        expect(Object.keys(stylesIn(session.context(), [[0, 0, 9, 3]], after)).sort()).toEqual(['2_0', '3_0', '4_0']);
        expect(after.late).toBe(false);
        expect(workers.started.at(-1)?.taken.length).toBe(asked);
        stop();
    });

    test('a landed answer tells the readers the cells it colors, and nothing when it says what the last one did', () => {
        const session = Session.load(blankView(), documentOf(text, []).stored);
        const stop = session.run(kept);
        frames.run();
        allow(session);
        const told: view.Changed[] = [];
        session.subscribe((changed) => told.push(changed));
        styled(session);
        frames.run();
        expect(told).toEqual([[['S', [0, 0, 4, 0]]]]);
        told.length = 0;
        // A value beside the rule asks its answers again, which come back the same.
        session.step((_, apply) => apply([cell(6, 1, { v: 'mine' })]));
        styled(session);
        frames.run();
        frames.run();
        expect(told.flat()).toEqual([['S', [6, 1, 6, 1]]]);
        stop();
    });

    test('an answer that lands while an own edit waits for its post writes nothing again, and keeps the book', () => {
        const session = Session.load(blankView(), documentOf(text, []).stored);
        const stop = session.run(kept);
        frames.run();
        allow(session);
        workers.keep(true);
        expect(styled(session)).toEqual([]);
        session.step((_, apply) => apply([cell(6, 1, { v: 'mine' })]));
        const before = session.context();
        const writes = spyOn(ahead, 'writeAhead');
        try {
            // The answer's post alone: the edit's is still on its way.
            workers.deliver(1);
            expect(frames.run()).toBe(1);
            expect(writes).not.toHaveBeenCalled();
            expect(session.context().book).toBe(before.book);
            expect(session.context().book.sheet('S')?.value(6, 1)).toBe('mine');
            expect(styled(session)).toEqual(['2_0', '3_0', '4_0']);
        } finally {
            writes.mockRestore();
            workers.deliver();
            workers.keep(false);
            stop();
        }
    });

    test("keeps its answers through a post of its sheet's records that repeats the rule, as a peer's comment and a far merge bring", () => {
        const document = documentOf(text);
        const session = Session.load(blankView(), document.stored);
        const stop = session.run(kept);
        frames.run();
        styled(session);
        frames.run();
        const held = () => session.context().book.sheet('S')?.rules('conditionalFormat')[0];
        const [id, rule] = held() ?? [];
        if (!id || !rule) throw new Error('no rule');
        workers.keep(true);
        try {
            document.peers(0, {
                g: 0,
                now: 45_000,
                seed: 1,
                ops: [
                    { kind: 'record', sheet: 'S', type: 'comment', id: 'c1', set: { row: 7, column: 3 }, whole: 1 },
                    { kind: 'record', sheet: 'S', type: 'merge', id: 'm1', set: { rect: [20, 5, 21, 6] }, whole: 1 },
                ],
            });
            workers.deliver();
            frames.run();
            const sheet = session.context().book.sheet('S');
            expect(sheet?.comments(7, 3)).toEqual(['c1']);
            expect(sheet?.merge(20, 5)).toEqual([20, 5, 21, 6]);
            // The rule is the record held before the post, so what readers keyed on it stays.
            expect(held()?.[1]).toBe(rule);
            expect(styled(session)).toEqual(['2_0', '3_0', '4_0']);
            // A post that changes the rule brings a new record.
            document.peers(1, {
                g: 0,
                now: 45_000,
                seed: 1,
                ops: [
                    {
                        kind: 'record',
                        sheet: 'S',
                        type: 'conditionalFormat',
                        id,
                        set: { ...rule, ranges: [[0, 0, 3, 0]] },
                        whole: 1,
                    },
                ],
            });
            workers.deliver();
            frames.run();
            expect(held()?.[1]).not.toBe(rule);
            expect(held()?.[1].ranges).toEqual([[0, 0, 3, 0]]);
        } finally {
            workers.keep(false);
            workers.deliver();
            frames.run();
            stop();
        }
    });

    test('keeps its colors from a draft of it to the edit that stores it and the post that takes that edit', () => {
        const session = Session.load(blankView(), documentOf(text).stored);
        const stop = session.run(kept);
        frames.run();
        allow(session);
        styled(session);
        frames.run();
        const recolored = { ...rule, look: { bg: '#00ff00' } };
        workers.keep(true);
        try {
            const draft = { sheetId: 'S', id: 'rule', rule: recolored };
            const previewed = stylesIn(session.context(), [[0, 0, 9, 3]], undefined, draft);
            expect(Object.keys(previewed).sort()).toEqual(['2_0', '3_0', '4_0']);
            session.step((_, apply) =>
                apply([
                    { kind: 'record', sheet: 'S', type: 'conditionalFormat', id: 'rule', set: recolored, whole: 1 },
                ]),
            );
            expect(stylesIn(session.context(), [[0, 0, 9, 3]])).toEqual(previewed);
            // The edit's post, with the answer asked anew still on its way.
            workers.deliver(1);
            frames.run();
            expect(stylesIn(session.context(), [[0, 0, 9, 3]])).toEqual(previewed);
        } finally {
            workers.keep(false);
            workers.deliver();
            stop();
        }
    });

    test('keeps every answer it holds through a batch of values, and through a format, until the new ones land', () => {
        const document = documentOf(text);
        const session = Session.load(blankView(), document.stored);
        const stop = session.run(kept);
        frames.run();
        styled(session);
        frames.run();
        expect(styled(session)).toEqual(['2_0', '3_0', '4_0']);
        workers.keep(true);
        try {
            document.peers(0, {
                g: 0,
                now: 45_000,
                seed: 1,
                ops: [inputOp('S', { cells: [[0, 3, { v: 99 }]] })],
            });
            document.peers(1, {
                g: 0,
                now: 45_000,
                seed: 1,
                ops: [{ kind: 'format', sheet: 'S', ranges: [[0, 3, 0, 3]], set: { bl: 1 } }],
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
        look: { bg: '#ff0000' },
        conditionName: 'top10',
        conditionValue: ['1'],
        ranges: [[2, 1, 4, 1]],
    };
    // Column B of the second sheet becomes formulas the load leaves to compute: one run of five rows.
    const formulas: Batch = {
        g: 0,
        now: 45_001,
        seed: 1,
        ops: [inputOp('T', { runs: [[[0, 1, 4, 1], { f: '=RC[-1]*10' }]] })],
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
        const session = Session.load(blankView(), documentOf(text, [formulas]).stored);
        const stop = session.run(kept);
        try {
            frames.run();
            session.step((ctx) => view.changeSheet(ctx, 'T'));
            const styled = () => Object.keys(stylesIn(session.context(), [[0, 0, 9, 3]]));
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
        const session = Session.load(blankView(), documentOf(text, [formulas]).stored);
        const stop = session.run(kept);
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
    const pastSlots = [0, 1, 2, 3, 4].map((column): Placed<ListedCell> => [900_000, column, { v: 1 }]);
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
    const drawn = new DrawnCases();

    test.each(seedChunks(30, 10))(
        'a random book with a random log reads as its computed book, seeds %i to %i',
        (first, last) => {
            for (let seed = first; seed <= last; seed += 1) {
                const random = randomOf(seed);
                const content = randomBookContent(random);
                const model = modelOf(content);
                const batches = Array.from({ length: seed % 7 }, () => ({
                    ...batchOf(random, model, randomAnyOp),
                    g: content.g,
                }));
                const text = encodeBook(content);
                const ctx = settled(text, batches);
                expect(ctx.refusal).toBeUndefined();
                expect(read(ctx.book)).toEqual(read(computed(text, batches)));
                expectViewOf(ctx);
                drawn.count(content.computed ? 'loaded computed' : 'loaded to compute');
                countLog(drawn, text, batches);
            }
        },
    );

    test('the seeds above drew every case', () => {
        const floors = {
            format: 9,
            input: 14,
            landed: 31,
            lines: 9,
            'loaded computed': 3,
            'loaded to compute': 11,
            move: 9,
            record: 19,
            'refused grid-end': 1,
            'refused id-in-use': 1,
            'refused last-sheet': 2,
            'refused merge-cut': 1,
            'refused merge-overlap': 5,
            reorder: 1,
            sheet: 6,
        };
        expect(drawn.short(floors)).toEqual([]);
    });
});

// The stop of the door a test opened, run after the test even when it threw, so its kept posts reach no later test.
let opened: (() => void) | undefined;
afterEach(() => {
    mock.restore();
    setSystemTime();
    workers.hold(false);
    opened?.();
    opened = undefined;
});

// A grid that may edit over a document of these sheets, loaded and settled, with the posts of its worker kept until
// the test delivers them, as a real post lands in a later task.
function door(specs: SheetSpec[], entries: Batch[] = []) {
    const text = encodeBook(workbookOf(...specs).content());
    const document = documentOf(text, entries);
    const session = Session.load(blankView(), document.stored);
    const stop = session.run(kept);
    opened = () => {
        workers.deliver();
        workers.keep(false);
        stop();
    };
    frames.run();
    allow(session);
    workers.keep(true);
    const sheet = (id = 'S') => {
        const found = session.context().book.sheet(id);
        if (!found) throw new Error(`no sheet ${id}`);
        return found;
    };
    return {
        text,
        document,
        session,
        sheet,
        apply: (...ops: Op[]) => session.step((_, apply) => apply(ops)),
        // The posts kept so far land, all or the oldest `count`, and the frame they asked for runs.
        land: (count?: number) => {
            workers.deliver(count);
            frames.run();
        },
        // Every post lands, those of the edits a landing post let into the log too, and the document as the log now
        // says it is computed whole, for the two to be compared.
        settle: () => {
            workers.deliver();
            workers.keep(false);
            workers.deliver();
            frames.run();
            const batches = document.log.map(readEntry);
            return { shown: read(session.context().book), whole: read(computed(text, batches)) };
        },
    };
}

const ids = (session: Session) =>
    session
        .context()
        .book.sheets()
        .map(({ id }) => id);

const cell = (row: number, column: number, content: ListedCell | null, sheet = 'S') =>
    inputOp(sheet, { cells: [[row, column, content]] });

const peersBatch = (...ops: Op[]): Batch => ({ g: 0, now: 45_000, seed: 1, ops });

// The paste of the tab's own copy, whose values paste brings the text alone.
const pasteCopied =
    (valuesOnly: boolean): Recipe =>
    (ctx, apply, derive) => {
        const { id, text = '' } = ctx.copyState ?? {};
        const html = valuesOnly ? '' : `<table data-copy-id="${id}"></table>`;
        const clipboard = { getData: (type: string) => (type === 'text/html' ? html : text), files: [] };
        pasteCells(ctx, apply, derive, clipboard, valuesOnly);
    };

describe('the door: a step', () => {
    test('writes its own copy of the Context: the version before stays as it was, and the readers are told once', () => {
        const { session } = door([{ id: 'S' }]);
        const before = session.context();
        let told = 0;
        const quiet = session.subscribe(() => {
            told += 1;
        });
        session.step((ctx) => {
            ctx.scrollTop = 40;
            ctx.selections = [{ row: [2, 2], column: [1, 1] }];
        });
        quiet();
        expect(told).toBe(1);
        expect(before.scrollTop).toBe(0);
        expect(session.context()).not.toBe(before);
        expect(session.context().scrollTop).toBe(40);
        expect(session.context().book).toBe(before.book);
    });

    test('that assigns no field a new value is no version, and tells no reader', () => {
        const { session } = door([{ id: 'S' }]);
        const before = session.context();
        let told = 0;
        const quiet = session.subscribe(() => {
            told += 1;
        });
        session.step((ctx) => {
            ctx.scrollTop = before.scrollTop;
            ctx.selections = before.selections;
        });
        quiet();
        expect(told).toBe(0);
        expect(session.context()).toBe(before);
    });

    test('applies once: a second apply throws, and the first is in the log', () => {
        const { session, document } = door([{ id: 'S' }]);
        expect(() =>
            session.step((_, apply) => {
                apply([cell(0, 0, { v: 1 })]);
                apply([cell(1, 0, { v: 2 })]);
            }),
        ).toThrow('A step applies once');
        expect(document.log).toHaveLength(1);
    });

    test("a viewer's apply returns: no log entry, no message, nothing shown", () => {
        const { session, document, sheet } = door([{ id: 'S' }]);
        const sent = workers.started.at(-1)?.taken.length;
        session.step((ctx, apply) => {
            ctx.allowEdit = false;
            apply([cell(0, 0, { v: 1 })]);
        });
        session.undo(false);
        expect(document.log).toEqual([]);
        expect(workers.started.at(-1)?.taken.length).toBe(sent);
        expect(sheet().value(0, 0)).toBeNull();
        expect(session.context().computing).toBe(false);
    });

    test('an apply of no ops is no edit', () => {
        const { apply, document, session } = door([{ id: 'S' }]);
        apply();
        expect(document.log).toEqual([]);
        expect(session.context().computing).toBe(false);
    });

    test('an edit past the batch bound enters no log and says so in the step', () => {
        const { document, session, sheet } = door([{ id: 'S' }]);
        const long = 'x'.repeat(131_000);
        const cells = Array.from({ length: 130 }, (_, row): [number, number, { v: string }] => [row, 0, { v: long }]);
        let took: boolean | undefined;
        session.step((_, apply) => {
            took = apply([{ kind: 'input', sheet: 'S', cells }]);
        });
        expect(took).toBe(false);
        expect(document.log).toEqual([]);
        expect(session.context().warning).toBe('This edit is too large.');
        expect(sheet().value(0, 0)).toBeNull();
    });
});

describe('the door: a batch past the limits', () => {
    // A batch that would leave the book past twice a limit, as no batch may be midway, is refused before the copy holds
    // it: a fill of whole columns would hold gigabytes on the painting thread before the worker refused it.
    const whole = (left: number, right: number, content: ListedCell): Op =>
        inputOp('S', { runs: [[[0, left, GRID_ROWS - 1, right], content]] });
    // A run of one long text: 700 of them are more text than a book may hold, and 1,400 more than twice that.
    const long = (top: number, cells: number): Op =>
        inputOp('S', { runs: [[[top, 0, top + cells - 1, 0], { v: 'x'.repeat(100_000) }]] });
    const logs = (taken: readonly ToWorker[]) => taken.filter(({ t }) => t === 'log').length;

    test('is refused at the author: no log entry, nothing written ahead, and the notice', () => {
        const { apply, document, session, sheet } = door([{ id: 'S', cells: { A1: 1 } }]);
        let took: boolean | undefined;
        session.step((_, refused) => {
            took = refused([whole(1, 8, { v: 7 })]);
        });
        expect(took).toBe(false);
        expect(document.log).toEqual([]);
        expect(logs(workers.started.at(-1)?.taken ?? [])).toBe(0);
        expect(session.context().warning).toBe('This edit would give the spreadsheet more cells than Eigen can hold.');
        expect([sheet().value(0, 1), sheet().value(9, 8)]).toEqual([null, null]);
        expect(sheet().extent().lastColumn).toBe(0);
        const link = { type: 'webpage', address: 'https://eigen.is' } as const;
        apply({ kind: 'format', sheet: 'S', ranges: [[0, 0, 329_999, 0]], set: { link } });
        expect(document.log).toEqual([]);
        expect(session.context().warning).toBe(
            'This edit would give the spreadsheet more cell formatting than Eigen can hold.',
        );
        expect(sheet().links([0, 0, 0, 0])).toEqual([]);
    });

    test('weighs the book as its last post says', () => {
        const { apply, document, session } = door([{ id: 'S', cells: { A1048576: 1, B1048576: 1, C1048576: 1 } }]);
        apply(whole(3, 7, { v: 7 }));
        expect(document.log).toEqual([]);
        expect(session.context().warning).toBe('This edit would give the spreadsheet more cells than Eigen can hold.');
    });

    test('counts the batches the worker has yet to take until a post takes them, and lets one in past a limit once', () => {
        const { apply, land, document, session } = door([{ id: 'S' }]);
        apply(inputOp('S', { cells: [[0, 1, { v: 1 }]] }));
        // Past one limit, not twice: the worker refuses it, after the copy wrote it.
        apply(long(0, 700));
        expect(document.log).toHaveLength(2);
        apply(long(2_000, 700));
        expect(document.log).toHaveLength(2);
        // The post of the first batch lands, the long one is written again and still counts.
        land(1);
        apply(long(1_000, 700));
        expect(document.log).toHaveLength(2);
        expect(session.context().warning).toBe('This edit would give the spreadsheet more text than Eigen can hold.');
        land();
        // Its post took the batch the worker refused, which no longer counts.
        apply(long(1_000, 700));
        expect(document.log).toHaveLength(3);
    });

    test('counts a batch the worker has yet to take once, through a post that took only the edit before it', () => {
        const { apply, land, document } = door([{ id: 'S' }]);
        apply(inputOp('S', { cells: [[0, 0, { v: 1 }]] }));
        // Seven whole columns: under twice the slots a book may hold, so the copy writes them and the worker refuses.
        apply(whole(1, 7, { v: 7 }));
        expect(document.log).toHaveLength(2);
        // The post of the small edit lands; the columns are written again and still count.
        land(1);
        apply(whole(8, 14, { v: 7 }));
        expect(document.log).toHaveLength(2);
    });

    test('counts a batch in full that is written again after the worker refused the one it repeated', () => {
        // A column holds the slots down to its last cell, so one cell on the last row weighs as the column filled whole.
        const last = (left: number): Op =>
            inputOp('S', { cells: Array.from({ length: 7 }, (_, at) => [GRID_ROWS - 1, left + at, { v: 7 }]) });
        const { apply, land, document, session, sheet } = door([{ id: 'S' }]);
        apply(last(1));
        // The same columns again add nothing to a copy that holds them.
        apply(last(1));
        expect(document.log).toHaveLength(2);
        // The worker refused the first, so its post emptied the columns and the second filled them again.
        land(1);
        expect(sheet().value(GRID_ROWS - 1, 7)).toBe(7);
        apply(last(8));
        expect(document.log).toHaveLength(2);
        expect(session.context().warning).toBe('This edit would give the spreadsheet more cells than Eigen can hold.');
        expect(sheet().value(GRID_ROWS - 1, 14)).toBeNull();
    });

    test("counts the formats a sheet's parts hold, once however many posts replace those parts", () => {
        const { apply, land, document, session } = door([{ id: 'S' }]);
        const link = { type: 'webpage', address: 'https://eigen.is' } as const;
        // Each post brings the sheet's bands and extras whole, in place of the ones held: just under a book's limit.
        for (let round = 0; round < 4; round += 1) {
            apply({ kind: 'format', sheet: 'S', ranges: [[0, 0, 149_999, 0]], set: { link, bl: 1 } });
            land();
        }
        expect(document.log).toHaveLength(4);
        expect(session.context().warning).toBeUndefined();
        // With what the copy holds, more links than the same again pass twice the limit.
        apply({ kind: 'format', sheet: 'S', ranges: [[0, 1, 199_999, 1]], set: { link } });
        expect(document.log).toHaveLength(4);
        expect(session.context().warning).toBe(
            'This edit would give the spreadsheet more cell formatting than Eigen can hold.',
        );
    });
});

describe('the door: the document that has yet to load', () => {
    test('is read-only and loading until the load lands, and an edit then enters no log', () => {
        const document = documentOf(encodeBook(workbookOf({ id: 'S' }).content()));
        workers.keep(true);
        const session = Session.load({ ...blankView(), allowEdit: true }, document.stored);
        const stop = session.run(kept);
        expect(session.context()).toMatchObject({ loading: true, allowEdit: false });
        session.step((_, apply) => apply([cell(0, 0, { v: 1 }, 'sheet-1')]));
        expect(document.log).toEqual([]);
        workers.deliver();
        workers.keep(false);
        expect(session.context()).toMatchObject({ loading: false, allowEdit: false });
        stop();
    });

    test('a Session that loads the document again is read-only and loading until its own load lands', () => {
        const { session, document } = door([{ id: 'S', cells: { A1: 'kept' } }]);
        let next: Session | undefined;
        const stop = session.run((made) => {
            next = made;
        });
        document.again();
        if (!next) throw new Error('no next session');
        expect(next.context()).toMatchObject({ loading: true, allowEdit: false });
        // It shows what the last one showed.
        expect(next.context().book.sheet('S')?.value(0, 0)).toBe('kept');
        const stopNext = next.run(kept);
        next.step((_, apply) => apply([cell(0, 0, { v: 'lost' })]));
        expect(document.log).toEqual([]);
        workers.deliver();
        expect(next.context().loading).toBe(false);
        stopNext();
        stop();
    });

    test('a refused document is not loading', () => {
        expect(settled('no book')).toMatchObject({ loading: false, allowEdit: false, refusal: 'unreadable' });
    });
});

describe('the door: an edit shows at once', () => {
    test('a typed value of each kind reads back before the worker has posted', () => {
        const { apply, sheet, session } = door([{ id: 'S', cells: { A1: 'old', B1: '=A1&"!"' } }]);
        const before = session.context().book;
        apply(
            inputOp('S', {
                cells: [
                    [0, 0, { v: 12.5 }],
                    [1, 0, { v: 'text' }],
                    [2, 0, { v: true }],
                    [3, 0, { v: '#N/A', e: 1 }],
                    [4, 0, { v: false }],
                    [0, 2, { v: 'later' }],
                ],
            }),
        );
        expect(sheet().value(4, 0)).toBe(false);
        expect(session.context().book).not.toBe(before);
        expect([0, 1, 2].map((row) => sheet().value(row, 0))).toEqual([12.5, 'text', true]);
        expect(sheet().value(3, 0)).toMatchObject({ text: '#N/A' });
        expect(sheet().content(3, 0)).toEqual({ v: '#N/A', e: 1 });
        expect(sheet().display(1, 0)).toBe('text');
        expect(sheet().value(0, 2)).toBe('later');
        // The formula beside it still shows what the worker last computed.
        expect(sheet().value(0, 1)).toBe('old!');
        expect(session.context().computing).toBe(true);
    });

    test("a typed formula's text reads back at once, its value blank until the worker has computed it", () => {
        const { apply, sheet, land, session } = door([{ id: 'S', cells: { A1: 2, A2: 'was' } }]);
        apply(inputOp('S', { cells: [[1, 0, { f: '=R[-1]C*3' }]] }));
        expect(sheet().formula(1, 0)).toBe('=A1*3');
        expect(sheet().hasFormula(1, 0)).toBe(true);
        expect(sheet().value(1, 0)).toBeNull();
        expect(sheet().content(1, 0)).toEqual({ f: '=R[-1]C*3' });
        land();
        expect(sheet().value(1, 0)).toBe(6);
        expect(sheet().formula(1, 0)).toBe('=A1*3');
        expect(session.context().computing).toBe(false);
    });

    test('a cleared cell reads empty at once, and a clear below the column is nothing', () => {
        const { apply, sheet } = door([{ id: 'S', cells: { A1: 1, A2: '=A1' } }]);
        apply(inputOp('S', { runs: [[[0, 0, 900, 0], null]] }));
        expect([sheet().content(0, 0), sheet().content(1, 0)]).toEqual([null, null]);
        expect(sheet().extent().lastRow).toBeLessThan(900);
    });

    test('a run fills its rectangle, and rich text, a link and the quote mark read back', () => {
        const { apply, sheet } = door([{ id: 'S' }]);
        const link = { type: 'webpage', address: 'https://eigen.is' } as const;
        apply(
            inputOp('S', {
                runs: [
                    [[0, 0, 2, 1], { v: 7 }],
                    [[5, 0, 6, 0], { v: '1', qp: 1 }],
                ],
                cells: [
                    [0, 3, { s: [{ v: 'rich', bl: 1 }, { v: ' text' }] }],
                    [1, 3, { v: 'go', link }],
                    [2, 3, { v: '007', qp: 1 }],
                ],
            }),
        );
        expect([sheet().value(0, 0), sheet().value(2, 1), sheet().value(3, 0)]).toEqual([7, 7, null]);
        expect(sheet().value(0, 3)).toBe('rich text');
        expect(sheet().content(0, 3)).toEqual({ s: [{ v: 'rich', bl: 1 }, { v: ' text' }] });
        expect(sheet().links([1, 3, 1, 3])).toEqual([{ row: 1, column: 3, link }]);
        expect(sheet().content(2, 3)).toEqual({ v: '007', qp: 1 });
        expect([sheet().content(5, 0), sheet().content(6, 0)]).toEqual([
            { v: '1', qp: 1 },
            { v: '1', qp: 1 },
        ]);
    });

    test('a format shows at once, and a row height lays the view out in the same step', () => {
        const { apply, sheet, session } = door([{ id: 'S', cells: { A1: 1 } }]);
        const before = session.context().visibledatarow[0];
        session.step((ctx, apply) => {
            apply([
                { kind: 'format', sheet: 'S', lines: 'rows', spans: [[0, 0]], set: { size: 77 } },
                { kind: 'format', sheet: 'S', ranges: [[0, 0, 0, 0]], set: { bl: 1 } },
            ]);
            // The step that applied reads its own edit.
            expect(ctx.book.sheet('S')?.look(0, 0).bl).toBe(1);
            expect(ctx.visibledatarow[0]).toBe(77);
        });
        expect(sheet().look(0, 0).bl).toBe(1);
        expect(session.context().visibledatarow[0]).not.toBe(before);
        apply();
    });

    test('a batch that renumbers places waits whole for the worker, with the chip', () => {
        const { apply, sheet, land, session } = door([{ id: 'S', cells: { A1: 1, A2: 2 } }]);
        apply({ kind: 'lines', sheet: 'S', rows: true, insert: true, spans: [[0, 0]] }, cell(5, 0, { v: 'with it' }));
        expect([sheet().value(0, 0), sheet().value(5, 0)]).toEqual([1, null]);
        expect(session.context().computing).toBe(true);
        land();
        expect([sheet().value(0, 0), sheet().value(1, 0), sheet().value(5, 0)]).toEqual([null, 1, 'with it']);
        expect(session.context().computing).toBe(false);
    });

    test('while an own row insert waits for its post, a typed value is refused with a notice, and lands beside its cell after', () => {
        const names = { A1: 'Ann', A2: 'Bob', A3: 'Cid', A4: 'Dee' };
        const { session, sheet, land, document, settle } = door([{ id: 'S', cells: names }]);
        session.step((ctx, apply) => {
            ctx.selections = [{ row: [1, 1], column: [0, 0] }];
            insertLines(ctx, apply, true, true);
        });
        // Dee still shows in row 4, where the person types beside it.
        expect(sheet().value(3, 0)).toBe('Dee');
        let took: boolean | undefined;
        session.step((ctx, apply) => {
            took = typeCell(ctx, apply, 3, 1, '42');
        });
        expect(took).toBe(false);
        expect(session.context().warning).toBe('Updating rows and columns, one moment.');
        expect(document.log).toHaveLength(1);
        // A press and an intent are ignored as while any other waits.
        session.undo(false);
        expect(workers.started.at(-1)?.taken.map(({ t }) => t)).toEqual(['load', 'log']);
        land();
        expect(sheet().value(4, 0)).toBe('Dee');
        session.step((ctx, apply) => {
            took = typeCell(ctx, apply, 4, 1, '42');
        });
        expect(took).toBe(true);
        const { shown, whole } = settle();
        expect(shown).toEqual(whole);
        expect([sheet().value(4, 0), sheet().value(4, 1), sheet().value(3, 1)]).toEqual(['Dee', 42, null]);
    });

    test("while an own row delete or a move of cells waits, the next edit is refused, and a peer's edit lands", () => {
        const names = { A1: 'Ann', A2: 'Bob', A3: 'Cid', A4: 'Dee', A5: 'Eve' };
        const { session, sheet, land, document, apply } = door([{ id: 'S', cells: names }]);
        session.step((ctx, step) => {
            ctx.selections = [{ row: [1, 1], column: [0, 0] }];
            deleteLines(ctx, step, true);
        });
        let took: boolean | undefined;
        session.step((ctx, step) => {
            took = typeCell(ctx, step, 3, 0, '');
        });
        expect(took).toBe(false);
        expect(session.context().warning).toBe('Updating rows and columns, one moment.');
        document.peers(1, { g: 0, now: 45_000, seed: 1, ops: [cell(9, 0, { v: 'peer' })] });
        land();
        expect([0, 1, 2, 3, 9].map((row) => sheet().value(row, 0))).toEqual(['Ann', 'Cid', 'Dee', 'Eve', 'peer']);
        apply({ kind: 'move', sheet: 'S', from: [0, 0, 3, 0], toSheet: 'S', toRow: 0, toColumn: 2 });
        // The same drag again would move the cells it emptied over the ones that landed.
        apply({ kind: 'move', sheet: 'S', from: [0, 0, 3, 0], toSheet: 'S', toRow: 0, toColumn: 2 });
        expect(document.log).toHaveLength(3);
        expect(session.context().warning).toBe('Updating rows and columns, one moment.');
        land();
        expect([sheet().value(0, 0), sheet().value(0, 2), sheet().value(3, 2)]).toEqual([null, 'Ann', 'Eve']);
        // A tab added, copied or deleted renumbers no row or column, so it holds no wait.
        session.step((ctx, step) => duplicateSheet(ctx, step, 'S'));
        apply(cell(0, 5, { v: 'free' }));
        expect(document.log).toHaveLength(5);
    });

    test('a record shows at once, with the cells of its batch, as a merge, a comment and a rename do', () => {
        const { apply, sheet, land, session } = door([{ id: 'S' }, { id: 'T' }]);
        apply(
            { kind: 'record', sheet: 'S', type: 'merge', id: 'm', set: { rect: [0, 0, 1, 1] }, whole: 1 },
            { kind: 'record', sheet: 'S', type: 'comment', id: 'c', set: { row: 3, column: 3 }, whole: 1 },
            cell(0, 0, { v: 'merged' }),
        );
        expect(sheet().merge(0, 0)).toEqual([0, 0, 1, 1]);
        expect(sheet().comments(3, 3)).toEqual(['c']);
        expect(sheet().value(0, 0)).toBe('merged');
        apply({ kind: 'record', sheet: 'S', type: 'sheet', id: 'S', set: { name: 'Renamed', frozenRows: 2 } });
        expect(sheet().fields).toMatchObject({ name: 'Renamed', frozenRows: 2 });
        land();
        expect(sheet().merge(0, 0)).toEqual([0, 0, 1, 1]);
        expect(sheet().fields).toMatchObject({ name: 'Renamed', frozenRows: 2 });
        expect(session.context().computing).toBe(false);
    });

    test("a sheet's new tab place shows at once, with the rest of its fields", () => {
        const { apply, sheet, land, session } = door([{ id: 'S' }, { id: 'T' }]);
        const order = sheet('T').fields.order;
        apply({ kind: 'record', sheet: 'S', type: 'sheet', id: 'S', set: { order: `${order}V`, color: '#ff0000' } });
        expect(sheet().fields.color).toBe('#ff0000');
        expect(
            session
                .context()
                .book.sheets()
                .map(({ id }) => id),
        ).toEqual(['T', 'S']);
        land();
        expect(sheet().fields.order).toBe(`${order}V`);
        expect(
            session
                .context()
                .book.sheets()
                .map(({ id }) => id),
        ).toEqual(['T', 'S']);
    });

    test('a record the book refuses is shown until the post takes it back whole', () => {
        const { apply, sheet, land, settle } = door([{ id: 'S', merges: ['A1:B2'] }]);
        apply({ kind: 'record', sheet: 'S', type: 'comment', id: 'c', set: { row: 9, column: 0 }, whole: 1 });
        apply({ kind: 'record', sheet: 'S', type: 'merge', id: 'over', set: { rect: [1, 1, 3, 3] }, whole: 1 });
        expect(sheet().comments(9, 0)).toEqual(['c']);
        land();
        expect(sheet().merge(3, 3)).toBeUndefined();
        expect(sheet().comments(9, 0)).toEqual(['c']);
        const { shown, whole } = settle();
        expect(shown).toEqual(whole);
    });

    test('a typed or pasted -0 shows as the 0 the log holds, before its post and after a post of an earlier edit', () => {
        const { session, sheet, land } = door([{ id: 'S' }]);
        const zeros = () => [sheet().value(0, 0), sheet().value(1, 0), sheet().value(1, 1)].map((v) => Object.is(v, 0));
        session.step((ctx, apply) => typeCell(ctx, apply, 9, 0, '1'));
        session.step((ctx, apply) => typeCell(ctx, apply, 0, 0, '-0'));
        expect(zeros()[0]).toBe(true);
        // The first post lands: the -0 the worker has yet to take is written again.
        land(1);
        expect(zeros()[0]).toBe(true);
        session.step((ctx, apply) => {
            const ops = typedCells(ctx.book, sheet(), [
                [1, 0, '-0.0'],
                [1, 1, '-0%'],
            ]);
            if (typeof ops !== 'string') apply(ops);
        });
        expect(zeros()).toEqual([true, true, true]);
        // The typed -0's post lands while the paste is still on its way.
        land(1);
        expect(zeros()).toEqual([true, true, true]);
    });
});

describe('the door: values written past the last line laid out', () => {
    const LINES = 400;
    const counted = Array.from({ length: LINES }, (_, at) => at + 1);
    // The first column or row counts from 1, pasted from another program or landing as a peer's batch.
    const own =
        (axis: Axis): Recipe =>
        (ctx, apply, derive) => {
            ctx.selections = [{ row: [0, 0], column: [0, 0] }];
            const text = counted.join(axis === 'column' ? '\n' : '\t');
            const clipboard = { getData: (type: string) => (type === 'text/plain' ? text : ''), files: [] };
            pasteCells(ctx, apply, derive, clipboard, false);
        };
    const peers = (axis: Axis) =>
        peersBatch(
            inputOp('S', {
                cells: counted.map((v, at) => (axis === 'column' ? [at, 0, { v }] : [0, at, { v }])),
            }),
        );
    const pressHeader =
        (axis: Axis): Recipe =>
        (ctx) => {
            ctx.selections = [{ row: [0, 0], column: [0, 0] }];
            extendWholeLines(ctx, axis, 0);
        };
    const summed = (session: Session) => calcSelectionInfo(session.context()).numberCount;

    test.each<[Axis]>([['column'], ['row']])('a whole %s pressed after an own paste holds all of it', (axis) => {
        const { session } = door([{ id: 'S' }]);
        session.step(own(axis));
        const [pasted] = session.context().selections ?? [];
        expect([pasted.width_move, pasted.height_move].every(Number.isFinite)).toBe(true);
        session.step(pressHeader(axis));
        expect(summed(session)).toBe(LINES);
        session.step(selectAll);
        expect(summed(session)).toBe(LINES);
    });

    test.each<[string, Recipe, Axis]>([
        ['column', pressHeader('column'), 'column'],
        ['row', pressHeader('row'), 'row'],
        ['sheet', selectAll, 'column'],
        ['sheet', selectAll, 'row'],
    ])("a whole %s selected before a peer's paste takes it in", (_, select, axis) => {
        const { session, land, document } = door([{ id: 'S' }]);
        session.step(select);
        document.peers(0, peers(axis));
        land();
        expect(summed(session)).toBe(LINES);
    });

    test.each<[Axis]>([['column'], ['row']])("a whole %s takes in a peer's value on the first line past it", (axis) => {
        const { session, land, document } = door([{ id: 'S' }]);
        session.step(pressHeader(axis));
        const { visibledatarow, visibledatacolumn } = session.context();
        const [row, column] = axis === 'column' ? [visibledatarow.length, 0] : [0, visibledatacolumn.length];
        document.peers(0, peersBatch(inputOp('S', { cells: [[row, column, { v: 1 }]] })));
        land();
        expect(summed(session)).toBe(1);
    });

    test.each<[string, Axis, (ctx: Context) => void, boolean]>([
        ['copied column', 'column', handleCopy, false],
        ['copied column, values only,', 'column', handleCopy, true],
        ['cut column', 'column', handleCut, false],
        ['cut row', 'row', handleCut, false],
    ])("a %s takes along what a peer's paste adds to it before it lands", (_, axis, take, valuesOnly) => {
        const { session, sheet, land, document } = door([{ id: 'S' }]);
        session.step((ctx, apply, derive) => {
            pressHeader(axis)(ctx, apply, derive);
            take(ctx);
        });
        document.peers(0, peers(axis));
        land();
        session.step((ctx, apply, derive) => {
            ctx.selections = [axis === 'column' ? { row: [0, 0], column: [2, 2] } : { row: [2, 2], column: [0, 0] }];
            pasteCopied(valuesOnly)(ctx, apply, derive);
        });
        land();
        const landed = counted.map((_, at) => (axis === 'column' ? sheet().value(at, 2) : sheet().value(2, at)));
        expect(landed).toEqual(counted);
    });

    test.each<[string, Axis, string, (ctx: Context) => void, boolean]>([
        ['copied', 'column', 'T', handleCopy, false],
        ['copied, values only,', 'column', 'T', handleCopy, true],
        ['cut', 'column', 'T', handleCut, false],
        ['copied', 'row', 'T', handleCopy, false],
        ['cut', 'row', 'T', handleCut, false],
        ['copied', 'column', 'S', handleCopy, false],
        ['cut', 'column', 'S', handleCut, false],
    ])('a %s whole %s empties a longer one on sheet %s past its own end', (_, axis, onto, take, valuesOnly) => {
        const place = (at: number): [row: number, column: number] => (axis === 'column' ? [at, 2] : [2, at]);
        const longer = Object.fromEntries(counted.map((v, at) => [toA1(...place(at)), v]));
        const { session, sheet, land } = door([
            { id: 'S', cells: { A1: 'one', ...(onto === 'S' && longer) } },
            { id: 'T', cells: longer },
        ]);
        session.step((ctx, apply, derive) => {
            pressHeader(axis)(ctx, apply, derive);
            take(ctx);
        });
        session.step((ctx, apply, derive) => {
            view.changeSheet(ctx, onto);
            ctx.selections = [{ row: [2, 2], column: [2, 2] }];
            extendWholeLines(ctx, axis, 2);
            pasteCopied(valuesOnly)(ctx, apply, derive);
        });
        land();
        const held = counted.map((_, at) => sheet(onto).value(...place(at)));
        expect(held.filter((value) => value !== null)).toEqual(['one']);
    });

    test("a sort of a column selected before a peer's paste sorts all of it", () => {
        const { session, sheet, land, document } = door([{ id: 'S' }]);
        session.step(pressHeader('column'));
        document.peers(0, peers('column'));
        land();
        session.step((ctx, _, derive) => sortSelection(ctx, derive, false));
        land();
        expect([0, 1, LINES - 1].map((row) => sheet().value(row, 0))).toEqual([LINES, LINES - 1, 1]);
    });
});

describe('the door: rows and columns that move under the addresses the grid holds', () => {
    test("a peer's row and column in one frame move the open cell and the selection in the version that shows them", () => {
        const { session, sheet, land, document } = door([{ id: 'S', cells: { B3: 'mine' } }]);
        session.step((ctx) => {
            ctx.selections = [{ row: [2, 2], column: [1, 1] }];
            ctx.editingCellPosition = [2, 1];
        });
        document.peers(0, peersBatch(linesOp(true, true, 0, 1)));
        document.peers(1, peersBatch(linesOp(false, true, 0, 1)));
        const seen: unknown[] = [];
        const quiet = session.subscribe(() => {
            const { editingCellPosition, selections, visibledatarow, visibledatacolumn } = session.context();
            const [{ row, column, top, left } = { row: [], column: [] }] = selections ?? [];
            seen.push([sheet().value(3, 2), editingCellPosition, row, column]);
            expect([top, left]).toEqual([visibledatarow[2], visibledatacolumn[1]]);
        });
        land();
        quiet();
        expect(seen[0]).toEqual(['mine', [3, 2], [3, 3], [2, 2]]);
    });

    test.each<[string, number, number]>([
        ['on the row an own insert made', 5, 0],
        ['below it, where the rows trade places', 0, 5],
    ])("a cell opened %s stays there when a peer's earlier insert lands", (_, own, peers) => {
        const { session, land, document } = door([{ id: 'S', cells: { A9: 'x' } }]);
        session.step((ctx, apply) => {
            ctx.selections = [{ row: [own, own], column: [0, 0] }];
            insertLines(ctx, apply, true, true);
        });
        land();
        session.step((ctx) => {
            ctx.selections = [{ row: [5, 5], column: [0, 0] }];
            ctx.editingCellPosition = [5, 0];
        });
        document.peers(0, peersBatch(linesOp(true, true, peers, 1)));
        land();
        const { editingCellPosition, editingCellGone, selections } = session.context();
        expect([editingCellPosition, editingCellGone, selections?.[0].row]).toEqual([[5, 0], undefined, [5, 5]]);
    });

    describe('while an own insert above row 3 or its undo waits', () => {
        const at = (row: number, open: boolean) => (ctx: Context) => {
            ctx.selections = [{ row: [row, row], column: [0, 0] }];
            ctx.editingCellPosition = open ? [row, 0] : [];
        };
        // Sent from A3, or from an open A6 for the undo, with the cell at `then` chosen or opened in the wait.
        function landed(undo: boolean, sentOpen: boolean, then: number, open: boolean) {
            const { session, land } = door([{ id: 'S', cells: { A9: 'x' } }]);
            session.step(at(2, false));
            session.step((ctx, apply) => insertLines(ctx, apply, true, true));
            if (undo) {
                land();
                if (sentOpen) session.step(at(5, true));
                session.undo(false);
            }
            session.step(at(then, open));
            land();
            const { editingCellPosition, editingCellGone, selections } = session.context();
            return [selections?.[0].row[0], editingCellPosition, editingCellGone];
        }

        test.each<[string, Parameters<typeof landed>, ReturnType<typeof landed>]>([
            ['a cell opened on the new row of the insert stays there', [false, false, 2, true], [2, [2, 0], undefined]],
            ['a cell opened below the insert moves with its row', [false, false, 5, true], [6, [6, 0], undefined]],
            ['a cell chosen below the insert moves with its row', [false, false, 5, false], [6, [], undefined]],
            [
                'a cell opened on the row an undo deletes says its row is gone',
                [true, false, 2, true],
                [2, [2, 0], true],
            ],
            ['a cell opened below the row an undo deletes moves', [true, false, 5, true], [4, [4, 0], undefined]],
            ['a cell chosen below the row an undo deletes moves', [true, false, 5, false], [4, [], undefined]],
            ['a cell that was open at the press moves', [true, true, 5, true], [4, [4, 0], undefined]],
        ])('%s', (_, act, after) => {
            expect(landed(...act)).toEqual(after);
        });
    });

    // The editor opened with the text of the row it stood on, or was typed in to replace it.
    test.each<[string, (session: Session, land: () => void) => void, number[], boolean | undefined]>([
        [
            'with its row after an undo of an insert above',
            (session, land) => {
                session.step((ctx, apply) => {
                    ctx.selections = [{ row: [2, 2], column: [0, 0] }];
                    insertLines(ctx, apply, true, true);
                });
                land();
                session.step((ctx) => {
                    ctx.selections = [{ row: [5, 5], column: [0, 0] }];
                });
                session.undo(false);
            },
            [4, 0],
            undefined,
        ],
        [
            'nowhere after a delete of its row',
            (session) => {
                session.step((ctx, apply) => {
                    ctx.selections = [{ row: [5, 5], column: [0, 0] }];
                    deleteLines(ctx, apply, true);
                });
            },
            [5, 0],
            true,
        ],
    ])('a cell opened where the person stands in the wait goes %s, over no other text', (_, act, to, gone) => {
        const cells = Object.fromEntries(Array.from({ length: 9 }, (_, row) => [`A${row + 1}`, `s${row + 1}`]));
        const { session, land } = door([{ id: 'S', cells }]);
        act(session, land);
        session.step((ctx) => {
            ctx.editingCellPosition = [5, 0];
        });
        land();
        const { editingCellPosition, editingCellGone, selections } = session.context();
        expect([editingCellPosition, editingCellGone, selections?.[0].row[0]]).toEqual([to, gone, to[0]]);
    });

    describe('while a text stands open whose row a peer deleted', () => {
        // A3 open and gone, a tick box in B1, and A1 copied and taken by the format painter.
        function gone() {
            const rule = { type: 'tickBox', checked: 'TRUE', unchecked: 'FALSE' } as const;
            const records: SheetSpec['records'] = {
                validation: { v: { ranges: [[0, 1, 0, 1]], order: 'a0', rule } },
            };
            const grid = door([{ id: 'S', cells: { A1: 'one', A2: 'two', A3: 'three', A4: 'four' }, records }]);
            grid.apply(cell(5, 5, { v: 'own' }));
            grid.session.step((ctx) => {
                ctx.selections = [{ row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 }];
                handleCopy(ctx);
                handleFormatPainter(ctx);
                ctx.selections = [{ row: [2, 2], column: [0, 0], row_focus: 2, column_focus: 0 }];
                ctx.editingCellPosition = [2, 0];
            });
            grid.document.peers(1, peersBatch(linesOp(true, false, 2, 1)));
            grid.land();
            return grid;
        }
        test.each<[string, Recipe]>([
            ['a paste', pasteCopied(false)],
            ['a paste of values', pasteCopied(true)],
            ['Delete', clearCells],
            ['a format', (ctx, apply) => formatCells(ctx, apply, { bg: '#ff0000' })],
            ['a tick box', (ctx, apply) => void toggleTickBox(ctx, apply, 0, 1)],
            ['a fill', (ctx, apply) => fill(ctx, apply, [0, 0, 0, 0], [0, 0, 3, 0], false)],
            ['the format painter', paintFormat],
            ['an insert of a row', (ctx, apply) => insertLines(ctx, apply, true, true)],
            ['a sort', (ctx, _, derive) => sortRange(ctx, derive, [0, 0, 1, 0], [{ column: 0, ascending: false }])],
        ])('%s writes nothing and says why', (_, write) => {
            const { session, land, document } = gone();
            const entries = [...document.log];
            session.step(write);
            expect(session.context().warning).toBe(CELL_GONE);
            land();
            expect(document.log).toEqual(entries);
            expect(session.context().editingCellGone).toBe(true);
        });

        test('undo and redo go on, and the text stays open', () => {
            const { session, sheet, land } = gone();
            session.undo(false);
            land();
            expect(sheet().value(4, 5)).toBeNull();
            session.undo(true);
            land();
            expect(sheet().value(4, 5)).toBe('own');
            expect([session.context().editingCellPosition, session.context().editingCellGone]).toEqual([[2, 0], true]);
        });

        test('the next edit lands once the text is closed', () => {
            const { session, sheet } = gone();
            session.step(closeCellEditor);
            session.step(clearCells);
            session.step((ctx, apply) => void typeCell(ctx, apply, 2, 0, 'next'));
            expect(sheet().value(2, 0)).toBe('next');
        });
    });

    // A1:A9 hold s1 to s9 and the person stands on A6, with a peer's insert above row 1 sent to the worker.
    describe("an own insert above row 6 sent before a peer's insert above row 1 shows", () => {
        const cells = Object.fromEntries(Array.from({ length: 9 }, (_, row) => [`A${row + 1}`, `s${row + 1}`]));
        const peers: Op = { kind: 'lines', sheet: 'S', rows: true, insert: true, spans: [[0, 0]] };
        function sent(before: boolean) {
            const made = door([{ id: 'S', cells }]);
            made.session.step((ctx) => {
                ctx.selections = [{ row: [5, 5], column: [0, 0] }];
            });
            made.document.peers(0, { g: 0, now: 45_000, seed: 1, ops: [peers] });
            made.session.step((ctx, apply) => insertLines(ctx, apply, true, before));
            return made;
        }
        const stands = ({ session, sheet }: ReturnType<typeof sent>) => {
            const { editingCellPosition, selections } = session.context();
            const row = selections?.[0].row[0] ?? -1;
            return [row, sheet().value(row, 0), editingCellPosition];
        };

        test('leaves the selection on the new empty row when both show in one frame', () => {
            const made = sent(true);
            made.land();
            expect(stands(made)).toEqual([5, null, []]);
            expect(made.sheet().value(7, 0)).toBe('s6');
        });

        test("holds the selection through the peer's frame and leaves it on the new empty row in the next", () => {
            const made = sent(true);
            made.land(1);
            expect(stands(made)).toEqual([5, 's5', []]);
            made.land();
            expect(stands(made)).toEqual([5, null, []]);
        });

        test('leaves a cell opened there in the wait on the new empty row', () => {
            const made = sent(true);
            made.session.step((ctx) => {
                ctx.editingCellPosition = [5, 0];
            });
            made.land();
            expect(stands(made)).toEqual([5, null, [5, 0]]);
        });

        test('moves a cell chosen elsewhere in the wait with its row', () => {
            const made = sent(true);
            made.session.step((ctx) => {
                ctx.selections = [{ row: [7, 7], column: [0, 0] }];
                ctx.editingCellPosition = [7, 0];
            });
            made.land();
            expect(stands(made)).toEqual([9, 's8', [9, 0]]);
        });

        // The selection followed the peer's row onto the address the insert names, so it reads as standing there.
        test('leaves the selection on the new empty row too when the insert was asked below it', () => {
            const made = sent(false);
            made.land();
            expect(stands(made)).toEqual([6, null, []]);
        });
    });

    test("a cell opened on an own insert's row stays on it when a peer's later insert shows in the same frame", () => {
        const cells = Object.fromEntries(Array.from({ length: 9 }, (_, row) => [`A${row + 1}`, `s${row + 1}`]));
        const { session, sheet, land, document } = door([{ id: 'S', cells }]);
        session.step((ctx, apply) => {
            ctx.selections = [{ row: [5, 5], column: [0, 0] }];
            insertLines(ctx, apply, true, true);
        });
        session.step((ctx) => {
            ctx.editingCellPosition = [5, 0];
        });
        const op: Op = { kind: 'lines', sheet: 'S', rows: true, insert: true, spans: [[0, 0]] };
        document.peers(1, { g: 0, now: 45_000, seed: 1, ops: [op] });
        land();
        const { editingCellPosition, selections } = session.context();
        expect([editingCellPosition, selections?.[0].row, sheet().value(6, 0)]).toEqual([[6, 0], [6, 6], null]);
    });

    test.each([false, true])("a paste after a peer's insert lands the cells that were copied, cut %p", (cut) => {
        const { session, sheet, land, document } = door([{ id: 'S', cells: { A1: 'one', A2: 'two', A3: 'three' } }]);
        session.step((ctx) => {
            ctx.selections = [{ row: [1, 1], column: [0, 0] }];
            if (cut) handleCut(ctx);
            else handleCopy(ctx);
        });
        document.peers(0, peersBatch(linesOp(true, true, 0, 1)));
        land();
        session.step((ctx) => {
            ctx.selections = [{ row: [6, 6], column: [0, 0] }];
        });
        session.step(pasteCopied(false));
        land();
        expect([1, 2, 3, 6].map((row) => sheet().value(row, 0))).toEqual(['one', cut ? null : 'two', 'three', 'two']);
    });

    test.each<['row' | 'column', boolean]>([
        ['column', false],
        ['column', true],
        ['row', false],
        ['row', true],
    ])(
        'a whole %s copied before an own insert across it fills every whole one it is pasted on, values %p',
        (axis, valuesOnly) => {
            const columns = axis === 'column';
            const { session, sheet, land } = door([{ id: 'S', cells: { A1: 'one' } }]);
            const selectLines = (ctx: Context, first: number, last: number) => {
                ctx.selections = [{ row: [first, first], column: [first, first] }];
                extendWholeLines(ctx, axis, last);
            };
            session.step((ctx) => {
                selectLines(ctx, 0, 0);
                handleCopy(ctx);
            });
            session.step((ctx, apply) => {
                ctx.selections = [{ row: [1, 1], column: [1, 1] }];
                insertLines(ctx, apply, columns, true);
            });
            land();
            const { copyState, visibledatarow, visibledatacolumn } = session.context();
            const [copied] = copyState?.copyRange ?? [];
            expect((columns ? copied.row : copied.column)[1]).toBe(
                (columns ? visibledatarow : visibledatacolumn).length,
            );
            session.step((ctx) => selectLines(ctx, 4, 6));
            session.step(pasteCopied(valuesOnly));
            land();
            const first = (line: number) => (columns ? sheet().value(0, line) : sheet().value(line, 0));
            expect([4, 5, 6, 7].map(first)).toEqual(['one', 'one', 'one', null]);
        },
    );

    test("an own insert moves a copied cell once, and a peer's insert before it in the log moves it on once", () => {
        const { session, sheet, land, document } = door([{ id: 'S', cells: { A3: 'three' } }]);
        session.step((ctx) => {
            ctx.selections = [{ row: [2, 2], column: [0, 0] }];
            handleCopy(ctx);
        });
        session.step((ctx, apply) => {
            ctx.selections = [{ row: [1, 1], column: [0, 0] }];
            insertLines(ctx, apply, true, true);
        });
        const copied = () => session.context().copyState?.copyRange[0].row;
        land();
        expect([copied(), sheet().value(3, 0)]).toEqual([[3, 3], 'three']);
        document.peers(0, peersBatch(linesOp(true, true, 0, 1)));
        land();
        expect([copied(), sheet().value(4, 0)]).toEqual([[4, 4], 'three']);
    });

    test("Remove link on a card a peer's insert has yet to close takes no link off the cell that moved there", () => {
        const link: CellLink = { type: 'webpage', address: 'https://eigen.is' };
        const { session, sheet, document } = door([
            { id: 'S', cells: { A1: { v: 'one', link }, A2: { v: 'two', link } } },
        ]);
        session.step((ctx) => showLinkCard(ctx, 1, 0));
        document.peers(0, peersBatch(linesOp(true, true, 0, 1)));
        workers.deliver();
        session.step(removeLink);
        expect(session.context().linkCard).toBeUndefined();
        expect([sheet().content(1, 0), sheet().content(2, 0)]).toEqual([
            { v: 'one', link },
            { v: 'two', link },
        ]);
        expect(document.log).toHaveLength(1);
    });
});

// A checklist as the import fits it: each row as tall as the two wrapped lines of its description, a merge across two
// columns with links in its text, and no row sized by hand, as Google Sheets writes such a sheet.
describe('the door: a tick box beside a merged description', () => {
    // Two lines of 10 pt, as the import and the row fit both fit them.
    const FITTED = 33;
    // A canvas whose every character is 7 px wide, 8 px above the baseline and 3 px below, in place of the grid's own.
    const measuring = (ctx: Context) => {
        const context = {
            font: '',
            save: () => {},
            restore: () => {},
            measureText: (text: string) => ({
                width: text.length * 7,
                actualBoundingBoxAscent: 8,
                actualBoundingBoxDescent: 3,
            }),
        };
        Object.assign(ctx.getRefs().canvas, { current: { getContext: () => context } });
    };
    const description = [
        { v: "Using your project's Quote sheet, add what was sold into the " },
        { v: 'Budget & Hours', fc: '#1155cc', un: 1 as const },
        { v: ' tab of this document.' },
    ];
    const checklist: SheetSpec = {
        id: 'S',
        cells: {
            B1: 'Who is responsible',
            C1: 'Status',
            D1: 'Description',
            B2: 'Producer/PM',
            B3: 'Producer/PM',
            B4: 'OPS',
            C2: false,
            C3: false,
            C4: false,
            D2: { s: description },
            D3: {
                v: 'To inform decision-making throughout the project, we need to define our internal goal for the project.',
            },
            D4: { s: description },
        },
        looks: [['D2:E4', { tb: '2' }]],
        columns: [
            [[0, 0], { size: 30 }],
            [[1, 1], { size: 140 }],
            [[2, 2], { size: 80 }],
            [[3, 3], { size: 300 }],
            [[4, 4], { size: 100 }],
        ],
        rows: [[[1, 3], { size: FITTED }]],
        merges: ['D2:E2', 'D3:E3', 'D4:E4'],
    };

    test('inserting tick boxes and clicking them leaves every row its two lines', () => {
        const { session, sheet, land, settle } = door([checklist]);
        session.step((ctx) => {
            measuring(ctx);
            ctx.selections = [{ row: [1, 3], column: [2, 2] }];
        });
        session.step((ctx, apply) => insertTickBox(ctx, apply));
        for (const row of [1, 3, 1, 2]) session.step((ctx, apply) => toggleTickBox(ctx, apply, row, 2));
        land();
        expect([1, 2, 3].map((row) => sheet().value(row, 2))).toEqual([false, true, true]);
        expect([1, 2, 3].map((row) => sheet().row(row).size)).toEqual([FITTED, FITTED, FITTED]);
        const { shown, whole } = settle();
        expect(shown).toEqual(whole);
    });
});

describe('the door: a tab added or moved shows at once', () => {
    const names = (session: Session) =>
        session
            .context()
            .book.sheets()
            .map(({ fields }) => fields.name);

    test('L2 row: an added tab shows and is on screen before the worker has taken it, and stays once it has', () => {
        const { session, settle } = door([{ id: 'S' }]);
        session.step((ctx, apply) => addSheet(ctx, apply));
        const added = session.context().book.sheets()[1]?.id;
        expect(names(session)).toEqual(['Sheet1', 'Sheet2']);
        expect(session.context().currentSheetId).toBe(added);
        expect(session.context().visibledatarow).toHaveLength(100);
        const { shown, whole } = settle();
        expect(shown).toEqual(whole);
        expect(session.context().currentSheetId).toBe(added);
    });

    test('L2 row: a tab moved shows in its new place before the worker has taken it', () => {
        const { session, settle } = door([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
        session.step((ctx, apply) => placeSheet(ctx, apply, 'c', 'a'));
        expect(
            session
                .context()
                .book.sheets()
                .map(({ id }) => id),
        ).toEqual(['c', 'a', 'b']);
        const { shown, whole } = settle();
        expect(shown).toEqual(whole);
    });

    test('an add past the most sheets is refused before it shows, with the reason, and the tab on screen stays', () => {
        const full = Array.from({ length: MAX_SHEETS }, (): SheetSpec => ({}));
        const { session, document } = door(full);
        session.step((ctx) => view.changeSheet(ctx, 's2'));
        const before = session.context().book;
        session.step((ctx, apply) => addSheet(ctx, apply));
        expect(session.context().book).toBe(before);
        expect(session.context().currentSheetId).toBe('s2');
        expect(session.context().warning).toBe('This edit would give the spreadsheet more sheets than Eigen can hold.');
        expect(document.log).toHaveLength(0);
    });

    test("L2 row: an add the worker refuses after a peer's add filled the book leaves, with the reason", () => {
        const full = Array.from({ length: MAX_SHEETS - 1 }, (): SheetSpec => ({}));
        const { session, document, land } = door(full);
        const peer = sheetOf('P', { fields: { name: 'Peer', order: 'a0' } });
        document.peers(0, { g: 0, now: 45_000, seed: 1, ops: [sheetAdd([peer])] });
        session.step((ctx, apply) => addSheet(ctx, apply));
        expect(session.context().book.sheets()).toHaveLength(MAX_SHEETS);
        land();
        expect(session.context().book.sheets()).toHaveLength(MAX_SHEETS);
        expect(session.context().book.sheet('P')?.fields.name).toBe('Peer');
        expect(session.context().currentSheetId).toBe(ids(session)[0]);
        expect(session.context().warning).toBe('This edit would give the spreadsheet more sheets than Eigen can hold.');
    });

    test('a value typed on a tab only written ahead shows at once, and stays through a post that does not hold it', () => {
        const { session, apply, land, settle } = door([{ id: 'S' }]);
        apply(cell(0, 0, { v: 'first' }));
        session.step((ctx, a) => addSheet(ctx, a));
        const added = session.context().currentSheetId;
        apply(cell(1, 1, { v: 'typed' }, added));
        expect(session.context().book.sheet(added)?.value(1, 1)).toBe('typed');
        // The post of the first edit only: the worker has yet to take the add.
        land(1);
        expect(ids(session)).toEqual(['S', added]);
        expect(session.context().currentSheetId).toBe(added);
        expect(session.context().book.sheet(added)?.value(1, 1)).toBe('typed');
        const { shown, whole } = settle();
        expect(shown).toEqual(whole);
    });

    test('an added sheet whose key comes first shows first before the worker has taken it', () => {
        const { session, apply, settle } = door([{ id: 'S' }, { id: 'T' }]);
        apply(sheetAdd([sheetOf('N', { fields: { name: 'New', order: generateKeyBetween(null, 'a0') } })]));
        expect(ids(session)).toEqual(['N', 'S', 'T']);
        const { shown, whole } = settle();
        expect(shown).toEqual(whole);
    });

    test("L2 row: a peer's add of the same name first: the tab shows the name it asked for until the post names it", () => {
        const { session, document, settle } = door([{ id: 'S' }]);
        // The peer drew the key the tab draws too: after the last tab.
        const peer = { id: 'P', fields: { name: 'Sheet2', order: 'a1' }, cells: [], looks: [], bands: [] };
        document.peers(0, {
            g: 0,
            now: 45_000,
            seed: 1,
            ops: [sheetAdd([{ ...peer, rows: [], columns: [], records: {} }])],
        });
        session.step((ctx, apply) => addSheet(ctx, apply));
        const mine = session.context().currentSheetId;
        expect(names(session)).toEqual(['Sheet1', 'Sheet2']);
        const { shown, whole } = settle();
        expect(shown).toEqual(whole);
        // The two tabs share a key, which their ids then sort.
        expect(names(session).toSorted()).toEqual(['Sheet1', 'Sheet2', 'Sheet2 (2)']);
        expect(session.context().currentSheetId).toBe(mine);
        expect(session.context().book.sheet(mine)?.fields.name).toBe('Sheet2 (2)');
    });
});

describe('the door: a sheet that leaves the copy', () => {
    // Every sheet the shown book lists reads, and the screen is on one of them.
    const expectReadable = (session: Session, current: string) => {
        const ctx = session.context();
        for (const sheet of ctx.book.sheets()) {
            expect(sheet.fields.name).toBeString();
            expect(sheet.column(0)).toEqual({});
        }
        expect(ctx.currentSheetId).toBe(current);
        expect(ctx.book.sheets().map(({ id }) => id)).toContain(current);
    };

    test('the tab on screen deleted stays listed and readable until the frame, which shows the next tab', () => {
        const { session, settle } = door([{ id: 'S' }, { id: 'T' }]);
        session.step((ctx) => view.changeSheet(ctx, 'T'));
        session.step((ctx, apply) => deleteSheet(ctx, apply, 'T'));
        expect(ids(session)).toEqual(['S', 'T']);
        workers.deliver(1);
        expectReadable(session, 'T');
        expect(ids(session)).toEqual(['S', 'T']);
        expect(frames.run()).toBe(1);
        expectReadable(session, 'S');
        expect(ids(session)).toEqual(['S']);
        const { shown, whole } = settle();
        expect(shown).toEqual(whole);
    });

    test('the first tab, on screen, deleted stays listed until the frame, which shows the next tab', () => {
        const { session } = door([{ id: 'S' }, { id: 'T' }]);
        session.step((ctx, apply) => deleteSheet(ctx, apply, 'S'));
        workers.deliver(1);
        expectReadable(session, 'S');
        expect(ids(session)).toEqual(['S', 'T']);
        expect(frames.run()).toBe(1);
        expectReadable(session, 'T');
        expect(ids(session)).toEqual(['T']);
    });

    test('a tab not on screen deleted leaves the tab list in the frame after its post', () => {
        const { session } = door([{ id: 'S' }, { id: 'T' }]);
        session.step((ctx, apply) => deleteSheet(ctx, apply, 'T'));
        workers.deliver();
        expectReadable(session, 'S');
        expect(ids(session)).toEqual(['S', 'T']);
        frames.run();
        expectReadable(session, 'S');
        expect(ids(session)).toEqual(['S']);
    });

    test("a peer's delete of the tab on screen shows the next tab in the frame after its post", () => {
        const { session, document } = door([{ id: 'S' }, { id: 'T' }]);
        session.step((ctx) => view.changeSheet(ctx, 'T'));
        document.peers(0, { g: 0, now: 45_000, seed: 1, ops: [{ kind: 'sheet', delete: ['T'] }] });
        workers.deliver();
        expectReadable(session, 'T');
        frames.run();
        expectReadable(session, 'S');
        expect(ids(session)).toEqual(['S']);
    });

    test('undo brings a deleted tab back, and redo takes it again from the screen', () => {
        const { session, land, settle } = door([{ id: 'S' }, { id: 'T', cells: { A1: 'kept' } }]);
        session.step((ctx) => view.changeSheet(ctx, 'T'));
        session.step((ctx, apply) => deleteSheet(ctx, apply, 'T'));
        land();
        session.undo(false);
        land();
        expectReadable(session, 'S');
        expect(session.context().book.sheet('T')?.value(0, 0)).toBe('kept');
        session.step((ctx) => view.changeSheet(ctx, 'T'));
        session.undo(true);
        workers.deliver();
        expectReadable(session, 'T');
        frames.run();
        expectReadable(session, 'S');
        expect(ids(session)).toEqual(['S']);
        const { shown, whole } = settle();
        expect(shown).toEqual(whole);
    });
});

describe("the door: the worker's posts land in the Session's frame", () => {
    const column: SheetSpec = { id: 'S', cells: { A1: 'r0', A2: 'r1', A3: 'r2', A4: 'r3', A5: 'r4', A6: 'r5' } };
    const insertRow = (): Batch => ({
        g: 0,
        now: 45_000,
        seed: 1,
        ops: [{ kind: 'lines', sheet: 'S', rows: true, insert: true, spans: [[0, 0]] }],
    });

    test("a paint booked before a peer's row insert reads the old cells under the old layout", () => {
        const { session, document } = door([column]);
        const before = session.context();
        let painted: { same: boolean; value: unknown } | undefined;
        // The grid's paint, booked by a scroll before the post: it reads the Context as it is in the frame.
        requestAnimationFrame(() => {
            const ctx = session.context();
            painted = { same: ctx === before, value: ctx.book.sheet('S')?.value(5, 0) };
        });
        document.peers(0, insertRow());
        workers.deliver();
        frames.frame();
        expect(painted).toEqual({ same: true, value: 'r5' });
        expect(session.context().book.sheet('S')?.value(5, 0)).toBe('r4');
    });

    test('a hidden tab lands each post at once, with its version', () => {
        const { session, document } = door([column]);
        frames.setHidden(true);
        try {
            document.peers(0, { g: 0, now: 45_000, seed: 1, ops: [cell(0, 0, { v: 'peer' })] });
            workers.deliver();
            expect(session.context().book.sheet('S')?.value(0, 0)).toBe('peer');
            expect(frames.run()).toBe(0);
        } finally {
            frames.setHidden(false);
        }
    });

    test('an edit right after the rows and columns wait ends is built on the rows the insert left', () => {
        const { session } = door([column]);
        session.step((_, apply) => apply(insertRow().ops));
        workers.deliver();
        let seen: unknown;
        let took = false;
        session.step((ctx, apply) => {
            seen = ctx.book.sheet('S')?.value(1, 0);
            took = apply([cell(1, 1, { v: 'beside' })]);
        });
        expect({ seen, took }).toEqual({ seen: 'r0', took: true });
    });
});

describe('the door: an intent', () => {
    const sort = (ascending: boolean): Intent => ({
        kind: 'sort',
        sheet: 'S',
        rect: [0, 0, 2, 0],
        keys: [{ column: 0, ascending }],
    });

    test('is built in the worker over computed values, lands in the log after the edits before it, and is one undo step', () => {
        const { session, sheet, land, document, settle } = door([{ id: 'S', cells: { A1: 3, A2: 1 } }]);
        session.step((_, apply) => apply([cell(2, 0, { f: '=1+1' })]));
        session.step((_, _apply, derive) => derive(sort(true)));
        expect(session.context().computing).toBe(true);
        land();
        expect([0, 1, 2].map((row) => sheet().value(row, 0))).toEqual([1, 2, 3]);
        expect(document.log.map((entry) => readEntry(entry)?.ops[0].kind)).toEqual(['input', 'reorder']);
        expect(session.context().steps).toEqual([2, 0]);
        session.undo(false);
        land();
        expect([0, 1, 2].map((row) => sheet().value(row, 0))).toEqual([3, 1, 2]);
        const { shown, whole } = settle();
        expect(shown).toEqual(whole);
    });

    // Copies row 1 from column `first` to `last`, and pastes its values at a row and a column.
    const copyRow = (session: Session, first: number, last: number) =>
        session.step((ctx) => {
            ctx.selections = [{ row: [0, 0], column: [first, last], row_focus: 0, column_focus: first }];
            handleCopy(ctx);
        });
    const pasteValues = (session: Session, row: number, column: number, bottom = row) =>
        session.step((ctx, apply, derive) => {
            ctx.selections = [{ row: [row, bottom], column: [column, column], row_focus: row, column_focus: column }];
            const text = ctx.copyState?.text ?? '';
            const clipboard = { getData: (type: string) => (type === 'text/plain' ? text : ''), files: [] };
            pasteCells(ctx, apply, derive, clipboard, true);
        });

    test('a values paste lands what the worker computed, not what the grid still shows, as one undo step', () => {
        const { session, sheet, land, document, settle } = door([{ id: 'S', cells: { A1: 5, B1: '=A1*2' } }]);
        workers.hold(true);
        copyRow(session, 1, 1);
        session.step((_, apply) => apply([cell(0, 0, { v: 100 })]));
        land();
        expect(sheet().value(0, 1)).toBe(10);
        pasteValues(session, 0, 2);
        expect(session.context().selections).toMatchObject([{ row: [0, 0], column: [2, 2] }]);
        land();
        expect([sheet().value(0, 2), sheet().formula(0, 2)]).toEqual([200, null]);
        expect([document.log.length, session.context().steps]).toEqual([2, [2, 0]]);
        session.undo(false);
        land();
        expect(sheet().value(0, 2)).toBeNull();
        session.undo(true);
        land();
        expect(sheet().value(0, 2)).toBe(200);
        const { shown, whole } = settle();
        expect(shown).toEqual(whole);
    });

    test('a values paste of a formula just typed, with no value yet, lands its value', () => {
        const { session, sheet, land } = door([{ id: 'S', cells: { A1: 3, C2: 'old', D2: 'old' } }]);
        workers.hold(true);
        session.step((_, apply) => apply([cell(0, 1, { f: '=1/RC[-1]' })]));
        copyRow(session, 0, 1);
        pasteValues(session, 1, 2);
        land();
        expect([sheet().value(1, 2), sheet().value(1, 3)]).toEqual([3, 1 / 3]);
    });

    test('while a values paste waits, an own edit and a second values paste are refused with a notice', () => {
        const { session, land, document } = door([{ id: 'S', cells: { A1: 3 } }]);
        copyRow(session, 0, 1);
        pasteValues(session, 1, 0);
        session.step((_, apply) => apply([cell(5, 5, { v: 1 })]));
        expect(session.context().warning).toBe('Pasting, one moment.');
        session.step((ctx) => {
            ctx.warning = undefined;
        });
        pasteValues(session, 2, 0);
        expect(session.context().warning).toBe('Pasting, one moment.');
        // The refused paste leaves the selection it was made on, one cell wide.
        expect(session.context().selections).toMatchObject([{ row: [2, 2], column: [0, 0] }]);
        land();
        expect(document.log).toHaveLength(1);
    });

    test('a values paste of more text than a workbook holds is refused as an own batch is, and undo keeps its steps', () => {
        const cells = { A1: 'a'.repeat(600), A2: 'b'.repeat(600) };
        const { session, sheet, apply, land, document } = door([{ id: 'S', cells }]);
        apply(cell(0, 1, { v: 'typed' }));
        land();
        session.step((ctx) => {
            ctx.selections = [{ row: [0, 1], column: [0, 0], row_focus: 0, column_focus: 0 }];
            handleCopy(ctx);
        });
        pasteValues(session, 0, 2, GRID_ROWS - 1);
        land();
        expect(session.context().warning).toBe('This edit would give the spreadsheet more text than Eigen can hold.');
        expect([sheet().value(0, 2), document.log.length, session.context().steps]).toEqual([null, 1, [1, 0]]);
    });

    test("a peer's edit of the copied cell while a values paste waits goes before it, and every reader ends alike", () => {
        const { session, sheet, land, document, settle } = door([{ id: 'S', cells: { A1: 3 } }]);
        copyRow(session, 0, 0);
        pasteValues(session, 1, 0);
        document.peers(0, { g: 0, now: 45_000, seed: 1, ops: [cell(0, 0, { v: 'peer' })] });
        land();
        expect([sheet().value(0, 0), sheet().value(1, 0)]).toEqual(['peer', 3]);
        expect(document.log.map((entry) => readEntry(entry)?.now === 45_000)).toEqual([true, false]);
        expect(session.context().steps).toEqual([1, 0]);
        const { shown, whole } = settle();
        expect(shown).toEqual(whole);
    });

    test('while it waits, the tab’s own edits and a second intent are refused with a notice, and a press is ignored', () => {
        const { session, sheet, land, document } = door([{ id: 'S', cells: { A1: 3, A2: 1, A3: 2 } }]);
        session.step((_, _apply, derive) => derive(sort(true)));
        session.step((_, apply) => apply([cell(0, 1, { v: 'typed' })]));
        expect(session.context().warning).toBe('Sorting, one moment.');
        session.step((_, _apply, derive) => derive(sort(false)));
        session.undo(false);
        land();
        expect([0, 1, 2].map((row) => sheet().value(row, 0))).toEqual([1, 2, 3]);
        expect(sheet().value(0, 1)).toBeNull();
        expect(document.log).toHaveLength(1);
        // Once its post landed the tab edits again.
        session.step((_, apply) => apply([cell(0, 1, { v: 'typed' })]));
        expect(sheet().value(0, 1)).toBe('typed');
        expect(document.log).toHaveLength(2);
    });

    test('while it waits, a typed text is refused: typeCell answers false, so the editor keeps it', () => {
        const { session, document, land } = door([{ id: 'S', cells: { A1: 3, A2: 1 } }]);
        session.step((_, _apply, derive) => derive(sort(true)));
        let typed: boolean | undefined;
        session.step((ctx, apply) => {
            typed = typeCell(ctx, apply, 0, 1, 'typed');
        });
        expect(typed).toBe(false);
        expect(session.context().warning).toBe('Sorting, one moment.');
        expect(document.log).toHaveLength(0);
        land();
        session.step((ctx, apply) => {
            typed = typeCell(ctx, apply, 0, 1, 'typed');
        });
        expect(typed).toBe(true);
        expect(document.log).toHaveLength(2);
    });

    test('a recalc post that lands before its own post leaves it waiting', () => {
        const { session, land, document } = door([{ id: 'S', cells: { A1: 3, A2: 1 } }]);
        workers.hold(true);
        session.step((_, apply) => apply([cell(2, 0, { f: '=1+1' })]));
        session.step((_, _apply, derive) => derive(sort(true)));
        // The edit's post, then the recalc the worker ran before it built the sort; the sort's own post waits.
        land(2);
        session.step((_, apply) => apply([cell(0, 1, { v: 'typed' })]));
        expect(session.context().warning).toBe('Sorting, one moment.');
        expect(document.log).toHaveLength(1);
        land();
        workers.hold(false);
        expect(document.log).toHaveLength(2);
    });

    test('a sort while a press of undo waits is ignored', () => {
        const { session, land, document } = door([{ id: 'S', cells: { A1: 3, A2: 1 } }]);
        session.step((_, apply) => apply([cell(5, 5, { v: 1 })]));
        land();
        session.undo(false);
        session.step((_, _apply, derive) => derive(sort(true)));
        expect(workers.started.at(-1)?.taken.filter(({ t }) => t === 'derive')).toEqual([]);
        land();
        expect(document.log).toHaveLength(2);
    });

    test('that the book refuses says why, and leaves the tab free to edit', () => {
        const { session, land, document } = door([{ id: 'S', cells: { A1: 3, A2: 1 }, merges: ['A2:B2'] }]);
        session.step((_, _apply, derive) => derive(sort(true)));
        land();
        expect(session.context().warning).toBe('This edit would cut merged cells in two.');
        expect(document.log).toHaveLength(0);
        session.step((_, apply) => apply([cell(5, 5, { v: 1 })]));
        expect(document.log).toHaveLength(1);
    });

    test('on a read-only grid does nothing, and a step derives or applies once', () => {
        const { session, document } = door([{ id: 'S', cells: { A1: 3, A2: 1 } }]);
        expect(() =>
            session.step((_, apply, derive) => {
                apply([cell(5, 5, { v: 1 })]);
                derive(sort(true));
            }),
        ).toThrow('A step applies once');
        session.step((ctx) => {
            ctx.allowEdit = false;
        });
        session.step((_, _apply, derive) => derive(sort(true)));
        expect(workers.started.at(-1)?.taken.filter(({ t }) => t === 'derive')).toEqual([]);
        expect(document.log).toHaveLength(1);
    });

    test('an apply on a read-only grid answers false and logs nothing', () => {
        const { session, document } = door([{ id: 'S', cells: { A1: 3 } }]);
        session.step((ctx) => {
            ctx.allowEdit = false;
        });
        let taken: boolean | undefined;
        session.step((_, apply) => {
            taken = apply([cell(5, 5, { v: 1 })]);
        });
        expect(taken).toBe(false);
        expect(document.log).toHaveLength(0);
    });
});

describe('the door: what the worker has not taken is written again after the posts of a frame', () => {
    test("a post that takes every value anew, of a peer's edit before the tab's own, keeps the own edit on screen", () => {
        const { apply, sheet, land, document, settle } = door([{ id: 'S', cells: { A1: 'old' } }]);
        document.peers(0, {
            g: 0,
            now: 45_000,
            seed: 1,
            ops: [{ kind: 'record', sheet: 'S', type: 'sheet', id: 'S', set: { name: 'Renamed' } }],
        });
        apply(cell(0, 0, { v: 'mine' }), { kind: 'format', sheet: 'S', ranges: [[0, 0, 0, 0]], set: { it: 1 } });
        apply(cell(1, 0, { f: '=R[-1]C&"!"' }));
        // The peer's post alone: whole, and the worker has taken neither edit.
        land(1);
        expect(sheet().fields.name).toBe('Renamed');
        expect(sheet().value(0, 0)).toBe('mine');
        expect(sheet().look(0, 0).it).toBe(1);
        expect(sheet().formula(1, 0)).toBe('=A1&"!"');
        // The first edit's post: the second is still written ahead.
        land(1);
        expect(sheet().formula(1, 0)).toBe('=A1&"!"');
        const { shown, whole } = settle();
        expect(shown).toEqual(whole);
        expect(sheet().value(1, 0)).toBe('mine!');
    });

    test('is written again once in a frame, however many posts land in it', () => {
        const { apply, document, land, sheet } = door([{ id: 'S' }]);
        // Held, the worker posts once a batch, with no recalc's post after it.
        workers.hold(true);
        const writes = spyOn(ahead, 'writeAhead');
        try {
            for (const row of [5, 6, 7]) {
                document.peers(document.log.length, { g: 0, now: 45_000, seed: 1, ops: [cell(row, 0, { v: row })] });
            }
            apply(cell(0, 0, { v: 'mine' }));
            writes.mockClear();
            land(3);
            expect(writes).toHaveBeenCalledTimes(1);
            expect([0, 5, 6, 7].map((row) => sheet().value(row, 0))).toEqual(['mine', 5, 6, 7]);
        } finally {
            writes.mockRestore();
            workers.hold(false);
        }
    });

    test('is the chip: computing from the edit until the worker has answered every message and settled', () => {
        const { apply, land, session } = door([{ id: 'S', cells: { A1: 1, B1: '=A1+1' } }]);
        expect(session.context().computing).toBe(false);
        apply(cell(0, 0, { v: 5 }));
        apply(cell(1, 0, { v: 6 }));
        expect(session.context().computing).toBe(true);
        // The first edit's post and its recalc: settled, but the second edit is still on its way.
        land(2);
        expect(session.context().computing).toBe(true);
        land();
        expect(session.context().computing).toBe(false);
    });

    test('L2 row: a peer deleted the sheet under an edit the worker has not taken: the edit is skipped, never thrown', () => {
        const { apply, sheet, land, document, session, settle } = door([
            { id: 'S', cells: { A1: 1 } },
            { id: 'T', cells: { A1: 'gone' } },
        ]);
        document.peers(0, { g: 0, now: 45_000, seed: 1, ops: [{ kind: 'sheet', delete: ['T'] }] });
        apply(
            cell(0, 0, { v: 'on T' }, 'T'),
            { kind: 'format', sheet: 'T', ranges: [[0, 0, 0, 0]], set: { bl: 1 } },
            { kind: 'format', sheet: 'T', lines: 'rows', spans: [[0, 0]], set: { size: 40 } },
        );
        apply(cell(0, 1, { v: 'on S' }));
        expect(sheet('T').value(0, 0)).toBe('on T');
        land(1);
        expect(session.context().book.sheet('T')).toBeUndefined();
        expect(sheet().value(0, 1)).toBe('on S');
        const { shown, whole } = settle();
        expect(shown).toEqual(whole);
    });

    test('L2 row: an own batch no reader would read is refused, so nothing of it is written ahead', () => {
        const { apply, sheet, document, settle } = door([{ id: 'S', cells: { A1: 'held' } }]);
        // Cells out of column order: no reader takes the batch.
        apply(
            inputOp('S', {
                cells: [
                    [0, 1, { v: 'ahead' }],
                    [0, 0, { v: 'ahead too' }],
                ],
            }),
        );
        expect(document.log).toEqual([]);
        expect([sheet().value(0, 0), sheet().value(0, 1)]).toEqual(['held', null]);
        apply(cell(2, 2, { v: 'after' }));
        const { shown, whole } = settle();
        expect(shown).toEqual(whole);
        expect(sheet().value(2, 2)).toBe('after');
    });

    test('an own batch the book refuses says why, shows the book whole, and the edit after it stays', () => {
        const { apply, sheet, land, session, settle } = door([{ id: 'S', merges: ['A1:B2'] }]);
        apply({ kind: 'record', sheet: 'S', type: 'merge', id: 'over', set: { rect: [1, 1, 3, 3] }, whole: 1 });
        apply(cell(5, 0, { v: 'after' }));
        land(1);
        expect(session.context().warning).toBe('This edit would make merged cells overlap.');
        expect(sheet().value(5, 0)).toBe('after');
        expect(sheet().merge(3, 3)).toBeUndefined();
        const { shown, whole } = settle();
        expect(shown).toEqual(whole);
    });

    // The step's warning and the notice that landed at its head are cut in one call, of which a reader renders only the
    // last version: the step's warning shows first, and the notice in the frame after.
    const refusedAtTheDoor: Recipe = (_, apply) => {
        apply([
            inputOp('S', {
                cells: [
                    [0, 4, { v: 'a' }],
                    [0, 3, { v: 'b' }],
                ],
            }),
        ]);
    };
    for (const [name, recipe, first] of [
        ['a warning of its own', (ctx: Context) => (ctx.warning = 'own'), 'own'],
        ["the toast's clear", (ctx: Context) => (ctx.warning = undefined), undefined],
        ['an own batch refused at the door', refusedAtTheDoor, 'This edit could not be made.'],
    ] as const) {
        test(`a notice that lands at the head of a step that writes ${name} shows in the frame after it`, () => {
            const { apply, session } = door([{ id: 'S', merges: ['A1:B2'] }]);
            apply({ kind: 'record', sheet: 'S', type: 'merge', id: 'over', set: { rect: [1, 1, 3, 3] }, whole: 1 });
            workers.deliver();
            session.step(recipe);
            expect(session.context().warning).toBe(first);
            frames.run();
            expect(session.context().warning).toBe('This edit would make merged cells overlap.');
        });
    }

    test("a warning the toast cleared, with no notice at the step's head, stays cleared", () => {
        const { session } = door([{ id: 'S' }]);
        session.step((ctx) => {
            ctx.warning = 'own';
        });
        session.step((ctx) => {
            ctx.warning = undefined;
        });
        frames.run();
        expect(session.context().warning).toBeUndefined();
    });

    test('a press the book refuses says why, and the tab edits again once its post landed', () => {
        const { apply, sheet, land, document, session } = door([{ id: 'S', merges: ['A1:B2'] }]);
        apply({ kind: 'record', sheet: 'S', type: 'merge', id: 'S/A1:B2' });
        land();
        document.peers(1, {
            g: 0,
            now: 45_000,
            seed: 1,
            ops: [{ kind: 'record', sheet: 'S', type: 'merge', id: 'p', set: { rect: [0, 0, 2, 2] }, whole: 1 }],
        });
        land();
        // The step puts the merge back where the peer's now stands.
        session.undo(false);
        apply(cell(5, 0, { v: 'refused' }));
        expect(session.context().warning).toBe('Undoing, one moment.');
        expect(sheet().value(5, 0)).toBeNull();
        land();
        expect(session.context().warning).toBe('This edit would make merged cells overlap.');
        expect(sheet().merge(0, 0)).toEqual([0, 0, 2, 2]);
        expect(document.log).toHaveLength(2);
        apply(cell(5, 0, { v: 'after' }));
        expect(document.log).toHaveLength(3);
    });

    test("a peer's run that carries a link shows the link, as the document computed whole does", () => {
        const { settle, sheet, document } = door([{ id: 'S', cells: { A1: 1 } }]);
        const link = { type: 'webpage', address: 'https://x.test' } as const;
        document.peers(0, {
            g: 0,
            now: 45_000,
            seed: 1,
            ops: [inputOp('S', { runs: [[[2, 0, 4, 0], { v: 'site', link }]] })],
        });
        const { shown, whole } = settle();
        expect(shown).toEqual(whole);
        expect([2, 3, 4].map((row) => sheet().content(row, 0)?.link)).toEqual([link, link, link]);
    });

    test('the steps left to undo and redo follow the posts', () => {
        const { apply, land, session } = door([{ id: 'S' }]);
        expect(session.context().steps).toEqual([0, 0]);
        apply(cell(0, 0, { v: 1 }));
        apply(cell(1, 0, { v: 2 }));
        land();
        expect(session.context().steps).toEqual([2, 0]);
        session.undo(false);
        expect(session.context().computing).toBe(true);
        land();
        expect(session.context().steps).toEqual([1, 1]);
    });
});

// What a tab draws for itself, the seed of each batch and the id of a sheet, comes from the law's seed, so a seed that
// fails fails again. The law sets the clock turn by turn.
function drawFrom(seed: number): void {
    spyOn(Math, 'random').mockImplementation(randomOf(seed));
    let ids = 0;
    spyOn(crypto, 'randomUUID').mockImplementation(() => {
        ids += 1;
        return `0-0-0-0-${ids}`;
    });
}

const clockAt = (turn: number) => setSystemTime(Date.UTC(2026, 0, 5, 9, turn));

// The posts kept so far land, all or the oldest `count`, with their frame. A batch the worker made enters the log then,
// and it is that of the last press or intent, as only one waits at a time.
function landPosts(drawn: DrawnCases, log: readonly (string | null)[], count?: number): void {
    const entries = log.length;
    workers.deliver(count);
    frames.run();
    if (log.length === entries) return;
    const made = workers.started.at(-1)?.taken.findLast(({ t }) => t === 'undo' || t === 'derive');
    if (made?.t === 'undo') drawn.count(made.redo ? 'redone' : 'undone');
    if (made?.t === 'derive') drawn.count(`${made.intent.kind} landed`);
}

// A press of undo or redo. An undo now and then lands at once and is redone, as few redos find a step by chance: the next
// own edit clears them.
function press(drawn: DrawnCases, session: Session, log: readonly (string | null)[], random: () => number): void {
    const redo = random() < 0.3;
    session.undo(redo);
    if (redo || random() < 0.5) return;
    landPosts(drawn, log);
    session.undo(true);
}

describe('the pending law (L2)', () => {
    const drawn = new DrawnCases();

    test.each(seedChunks(30, 10))(
        'a tab that edits ahead of delayed posts, beside a peer, in a gesture or not, shows the book of its log once all landed, seeds %i to %i',
        (first, last) => {
            for (let seed = first; seed <= last; seed += 1) {
                drawFrom(seed);
                const random = randomOf(seed);
                const content = randomBookContent(random);
                let model = modelOf(content);
                const text = encodeBook(content);
                const document = documentOf(text);
                const session = Session.load(blankView(), document.stored);
                const stop = session.run(kept);
                opened = () => {
                    workers.deliver();
                    workers.keep(false);
                    stop();
                };
                frames.run();
                allow(session);
                workers.keep(true);
                const whole = () => read(computed(text, document.log.map(readEntry)));
                // A gesture held now and then joins the tab's edits into one undo step.
                let release: (() => void) | undefined;
                for (let turn = 0; turn < 12; turn += 1) {
                    clockAt(turn);
                    if (random() < 0.3) {
                        release?.();
                        release = release ? undefined : session.beginGesture();
                    }
                    const batch = { ...batchOf(random, model, randomAnyOp), g: content.g };
                    if (random() < 0.7) {
                        session.step((_, apply) => {
                            const took = apply(batch.ops);
                            if (!took) drawn.count('edit not taken');
                            else drawn.count(release ? 'edit in a gesture' : 'edit alone');
                        });
                    } else {
                        drawn.count(session.context().computing ? 'peer beside edits ahead' : 'peer alone');
                        document.peers(document.log.length, batch);
                    }
                    const after = modelAfter(model, batch);
                    if (typeof after !== 'string') model = after;
                    if (random() < 0.3) press(drawn, session, document.log, random);
                    // Some posts land, late, after later batches; now and then all of them, and the tab is compared.
                    const lands = random();
                    if (lands < 0.2) {
                        landPosts(drawn, document.log);
                        landPosts(drawn, document.log);
                        expect(read(session.context().book)).toEqual(whole());
                        drawn.count('compared midway');
                    } else if (lands < 0.6) {
                        landPosts(drawn, document.log, 1 + Math.floor(random() * 3));
                        if (session.context().computing) drawn.count('posts landed under edits ahead');
                    }
                }
                landPosts(drawn, document.log);
                workers.keep(false);
                workers.deliver();
                frames.run();
                expect(session.context().refusal).toBeUndefined();
                expect(read(session.context().book)).toEqual(whole());
                stop();
                countLog(drawn, text, document.log.map(readEntry));
            }
        },
    );

    test('the seeds above drew every case', () => {
        const floors = {
            'compared midway': 37,
            'edit alone': 46,
            'edit in a gesture': 42,
            'edit not taken': 41,
            format: 54,
            input: 73,
            landed: 132,
            lines: 22,
            move: 26,
            'peer alone': 26,
            'peer beside edits ahead': 23,
            'posts landed under edits ahead': 35,
            record: 70,
            redone: 6,
            'refused grid-end': 6,
            'refused id-in-use': 2,
            'refused last-sheet': 2,
            'refused merge-cut': 4,
            'refused merge-overlap': 7,
            reorder: 8,
            sheet: 41,
            undone: 9,
        };
        expect(drawn.short(floors)).toEqual([]);
    });
});

describe('the pending law with the writers (L2)', () => {
    const drawn = new DrawnCases();
    const TYPED = ['1', '2.5', 'text', '', '12%', 'TRUE', '=A1+1', '=SUM(A1:C3)', '=B2&"!"', "'07", '2026-01-05'];

    test.each(seedChunks(30, 10))(
        'typing, fills, lines, sorts, records and copies through the door, a peer typing beside them, undo between: the tab shows the book of its log, seeds %i to %i',
        (first, last) => {
            for (let seed = first; seed <= last; seed += 1) {
                drawFrom(seed);
                const random = randomOf(seed);
                const below = (n: number) => Math.floor(random() * n);
                const { text, session, document, settle } = door([
                    {
                        id: 'S',
                        cells: { A1: 1, B1: '=A1*2', A2: 'two', C3: 3, C1: 'Item 1', D1: 'Mon' },
                        looks: [['A1:B2', { bl: 1 }]],
                    },
                ]);
                for (let turn = 0; turn < 30; turn += 1) {
                    clockAt(turn);
                    const pick = random();
                    if (pick < 0.4) {
                        session.step((ctx, apply) =>
                            typeCell(ctx, apply, below(6), below(6), TYPED[below(TYPED.length)]),
                        );
                    } else if (pick < 0.55) {
                        const top = below(4);
                        const left = below(4);
                        const down = random() < 0.5;
                        const source: Rect = [top, left, top + (down ? below(2) : 2), left + (down ? 2 : below(2))];
                        const target: Rect = down
                            ? [source[0], left, source[2] + 1 + below(3), source[3]]
                            : [top, source[1], source[2], source[3] + 1 + below(3)];
                        session.step((ctx, apply) => fill(ctx, apply, source, target, random() < 0.5));
                    } else if (pick < 0.7) {
                        const line = below(5);
                        session.step((ctx, apply) => {
                            ctx.selections = [{ row: [line, line + below(2)], column: [line, line] }];
                            if (random() < 0.6) insertLines(ctx, apply, random() < 0.5, random() < 0.5);
                            else deleteLines(ctx, apply, random() < 0.5);
                        });
                    } else if (pick < 0.74) {
                        const top = below(4);
                        session.step((_, _apply, derive) =>
                            derive({
                                kind: 'sort',
                                sheet: 'S',
                                rect: [top, below(3), top + 1 + below(4), 3 + below(2)],
                                keys: [{ column: below(3), ascending: random() < 0.5 }],
                            }),
                        );
                    } else if (pick < 0.78) {
                        // Records show ahead of the worker: a comment, a merge, a rename, a freeze; or a copy of the tab.
                        const id = `r${turn}`;
                        const records: Op[] = [
                            {
                                kind: 'record',
                                sheet: 'S',
                                type: 'comment',
                                id,
                                set: { row: below(6), column: below(6) },
                                whole: 1,
                            },
                            {
                                kind: 'record',
                                sheet: 'S',
                                type: 'merge',
                                id,
                                set: { rect: [6, turn % 4, 6, 1 + (turn % 4)] },
                                whole: 1,
                            },
                            { kind: 'record', sheet: 'S', type: 'sheet', id: 'S', set: { name: `Named ${below(3)}` } },
                            { kind: 'record', sheet: 'S', type: 'sheet', id: 'S', set: { frozenRows: below(3) } },
                        ];
                        if (random() < 0.2) session.step((ctx, apply) => duplicateSheet(ctx, apply, 'S'));
                        else session.step((_, apply) => apply([records[below(records.length)]]));
                    } else if (pick < 0.85) {
                        drawn.count(session.context().computing ? 'peer beside edits ahead' : 'peer alone');
                        document.peers(document.log.length, {
                            g: 0,
                            now: 45_000 + turn,
                            seed,
                            ops: [cell(below(6), below(6), { v: `peer ${turn}` })],
                        });
                    } else press(drawn, session, document.log, random);
                    if (random() < 0.5) {
                        landPosts(drawn, document.log, 1 + below(3));
                        if (session.context().computing) drawn.count('posts landed under edits ahead');
                    }
                }
                landPosts(drawn, document.log);
                const { shown, whole } = settle();
                expect(shown).toEqual(whole);
                countLog(drawn, text, document.log.map(readEntry));
            }
        },
    );

    test('the seeds above drew every case', () => {
        const floors = {
            format: 72,
            input: 183,
            landed: 245,
            lines: 41,
            'peer alone': 4,
            'peer beside edits ahead': 27,
            'posts landed under edits ahead': 148,
            record: 13,
            redone: 15,
            reorder: 4,
            sheet: 3,
            'sort landed': 4,
            undone: 22,
        };
        expect(drawn.short(floors)).toEqual([]);
    });
});
