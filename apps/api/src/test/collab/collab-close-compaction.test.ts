import { afterEach, beforeAll, describe, expect, jest, spyOn, test } from 'bun:test';
import { COLLAB_SYNC_MESSAGE } from '@workspace/lib/constants/collab';
import { batchLog, readBatches, readSheetsSnapshotJson, writeBookSnapshot } from '@workspace/lib/sheets';
import { decodeBook, encodeBook } from '@workspace/lib/sheets/book-codec';
import type { Op } from '@workspace/lib/sheets/ops';
import { listedBook, sheetAdd } from '@workspace/lib/test/sheet-runs';
import type { DrivePath } from '@workspace/lib/types/drive';
import { loadBook } from '@workspace/sheet/engine';
import type { ServerWebSocket } from 'elysia/ws/bun';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { inputOp, workbookOf } from '../../../../../packages/sheet/src/test/book';
import { CLOSE_LINGER_MS, CollabDocument } from '../../lib/collab/collab-document';
import { readYjsStateFromFile } from '../../lib/collab/yjs-loader';
import { ApiError } from '../../lib/core/errors';
import { compactBook } from '../../lib/document/sheets';
import type { DocumentTransformRequest, DocumentTransformResponse } from '../../lib/document/transform/protocol';
import { toTransferableText, toTransformError } from '../../lib/document/transform/protocol';
import { BUSY_MESSAGE, documentTransformRunner, TRANSFORM_LIMITS } from '../../lib/document/transform/runner';
import { getHome } from '../../lib/home/get-home';
import type { Home } from '../../lib/home/home';
import { importIntoDocument } from '../../lib/import/import-document';
import * as snapshot from '../../lib/versioning/snapshot';
import { waitFor } from '../fault-storage-helpers';
import { rowsXml, xlsxFixture } from '../fixtures/xlsx';
import type { TestContext } from '../setup';
import { createTestUser, driveGet, getTestContext } from '../setup';

// A workbook's log folds into its snapshot when the close timer fires: the server lands the log's entries in the
// transform process and swaps the result in, unless anything touched the entries it folded meanwhile.

type SpyConn = ServerWebSocket<undefined> & { readyState: number; sent: Uint8Array[] };

function makeSpyConn(): SpyConn {
    const conn = {
        readyState: 1, // OPEN
        sent: [] as Uint8Array[],
        send(data: Uint8Array) {
            conn.sent.push(data);
        },
        close() {
            conn.readyState = 3;
        },
    };
    return conn as unknown as SpyConn;
}

const USER_IDLE_MS = 5 * 60_000;

// One macrotask drains every pending promise continuation, fake timers or not.
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

// The stored book: one empty sheet, of generation 1.
const SNAPSHOT = encodeBook({ ...workbookOf({ id: 'sheet-1' }).content(), g: 1 });
// A log entry: one batch's text, written on the stored book's generation.
const entry = (...ops: Op[]): string => JSON.stringify({ g: 1, now: 45_000, seed: 1, ops });
const typed = (r: number, c: number, v: string | number): Op =>
    inputOp('sheet-1', { cells: [[r, c, typeof v === 'string' && v.startsWith('=') ? { f: v } : { v }]] });
const edit = (r: number, c: number, v: string | number): string => entry(typed(r, c, v));
// The book refuses the delete of its last sheet, and with it the whole batch.
const POISON = entry(typed(5, 5, 'lost'), { kind: 'sheet', delete: ['sheet-1'] });

type StubbedRun = {
    request: DocumentTransformRequest;
    signal: AbortSignal | undefined;
    settle: (response: DocumentTransformResponse) => void;
};

// The runner answers a compaction when the test says so, so a test can act while one is in flight. Other jobs, such as
// the search extract a real close queues, run as usual. While `busy` is set, it refuses a compaction as a full queue does.
function stubRunner() {
    const runs: StubbedRun[] = [];
    const state: { busy: boolean; failure: ApiError | null } = { busy: false, failure: null };
    const original = documentTransformRunner.run;
    documentTransformRunner.run = (request, opts) => {
        if (request.kind !== 'compact') return original.call(documentTransformRunner, request, opts);
        if (state.busy) throw new ApiError(503, BUSY_MESSAGE);
        if (state.failure) throw state.failure;
        return new Promise((resolve) => runs.push({ request, signal: opts.signal, settle: resolve }));
    };
    return { runs, state, restore: () => (documentTransformRunner.run = original) };
}

// As the child answers, with the deadline the runner gives it: a state no book loads from fails the run.
function succeed(run: StubbedRun): void {
    if (run.request.kind !== 'compact') throw new Error(`unexpected ${run.request.kind} job`);
    const deadlineAt = Date.now() + TRANSFORM_LIMITS.compact.deadlineMs;
    const fold = compactBook(run.request.snapshot, run.request.entries, deadlineAt);
    if (typeof fold === 'string') {
        run.settle({ ok: false, error: toTransformError(new Error(`no workbook loads (${fold})`)) });
        return;
    }
    run.settle({ ok: true, result: { ...fold, snapshot: toTransferableText(fold.snapshot) }, warnings: [] });
}

function fail(run: StubbedRun): void {
    run.settle({ ok: false, error: { code: 'crashed', message: 'Document transform failed' } });
}

function cancel(run: StubbedRun): void {
    run.settle({ ok: false, error: { code: 'canceled', message: 'Request was canceled' } });
}

function shutDown(run: StubbedRun): void {
    run.settle({ ok: false, error: { code: 'shutdown', message: 'Server is shutting down' } });
}

// The frame a socket sends for an edit that appends the batch to the log.
function socketEdit(doc: Y.Doc, batch: string): Uint8Array {
    const client = new Y.Doc();
    Y.applyUpdate(client, Y.encodeStateAsUpdate(doc));
    const before = Y.encodeStateVector(client);
    batchLog(client).push([batch]);
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, COLLAB_SYNC_MESSAGE);
    syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(client, before));
    return encoding.toUint8Array(encoder);
}

// The message type of a frame a socket was sent and the number after it, which for a sync frame says its kind.
function syncKind(frame: Uint8Array): [number, number] {
    const decoder = decoding.createDecoder(frame);
    return [decoding.readVarUint(decoder), decoding.readVarUint(decoder)];
}

// The first sheet's stored cells as [row, column, value].
function snapshotValues(doc: Y.Doc): [number, number, unknown][] {
    const book = decodeBook(readSheetsSnapshotJson(doc) ?? '');
    if (!book) throw new Error('no book snapshot');
    return listedBook(book).sheets[0].cells.map(([row, column, cell]) => [row, column, cell.v]);
}

// The workbook as a tab opening the doc shows it: the snapshot with every batch left in the log landed and every
// formula computed, as the text that says the same for equal books.
function liveBook(doc: Y.Doc): string {
    const book = loadBook(readSheetsSnapshotJson(doc), readBatches(doc));
    if (typeof book === 'string') throw new Error(`refused: ${book}`);
    book.engine.recalc();
    return encodeBook(book.content());
}

// A log of formulas over a column of values, then `count` structural batches, each with a cell edit after it: row
// inserts and deletes on the formulas' sheet, a rename and a new sheet now and then.
function structuralLog(count: number): string[] {
    const values = [1, 2, 3, 4, 5, 6].map((v, r) => typed(r, 0, v));
    const log = [entry(...values, typed(0, 1, '=SUM(R1C1:R6C1)'), typed(1, 1, '=R3C1*2'))];
    for (let i = 0; i < count; i++) {
        if (i % 5 === 2) {
            log.push(
                entry({ kind: 'record', sheet: 'sheet-1', type: 'sheet', id: 'sheet-1', set: { name: `Renamed${i}` } }),
            );
        } else if (i % 5 === 4) {
            const add = listedBook(workbookOf({ id: `sheet-x${i}`, name: `Added${i}` }).content()).sheets[0];
            log.push(entry(sheetAdd([add])));
        } else {
            log.push(entry({ kind: 'lines', sheet: 'sheet-1', rows: true, insert: i % 2 === 0, spans: [[1, 1]] }));
        }
        log.push(edit(i % 6, 0, i * 10));
    }
    return log;
}

// Until the returned restore, the clock jumps a whole compaction deadline at its `at`-th reading. The fold reads it
// once at its start and once after each entry it lands, so the jump ends the fold's landing after `at - 1` entries.
function clockJumpsAt(at: number): () => void {
    const realNow = performance.now.bind(performance);
    let readings = 0;
    const clock = spyOn(performance, 'now').mockImplementation(() => {
        readings += 1;
        return realNow() + (readings >= at ? TRANSFORM_LIMITS.compact.deadlineMs : 0);
    });
    return () => clock.mockRestore();
}

describe('CollabDocument compacts a workbook at close', () => {
    let ctx: TestContext;
    let home: Home;
    let mountId: string;
    let rootId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        mountId = 'default';
        const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
        rootId = root.id;
        home = await getHome(ctx.alice.user.id);
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    // A workbook built outside the registry, with a snapshot and the given log. The drive's close is counted and
    // does nothing, so the test reads the document after it. The timers are fake from here on.
    async function openLingeringSheet(fileName: string, entries: unknown[]) {
        const created = await home.drive.create(
            mountId,
            rootId,
            `${fileName}-${crypto.randomUUID()}`,
            'sheets',
            home.user,
        );
        const { path } = await home.drive.resolveFile(mountId, created.id);
        const doc = await CollabDocument.open(home.drive, path);
        doc.doc.transact(() => {
            doc.doc.getMap('state').set('snapshot', SNAPSHOT);
            batchLog(doc.doc).push(entries);
        });

        let closes = 0;
        let onClose = () => {};
        const originalClose = home.drive.closeCollabDocument;
        home.drive.closeCollabDocument = async () => {
            closes++;
            onClose();
        };
        let touches = 0;
        const originalTouch = home.drive.touchUpdatedAt;
        home.drive.touchUpdatedAt = async () => {
            touches++;
        };
        jest.useFakeTimers();
        return {
            id: created.id,
            doc,
            ops: batchLog(doc.doc),
            closes: () => closes,
            touches: () => touches,
            nextClose: () => new Promise<void>((resolve) => (onClose = resolve)),
            restore: () => {
                home.drive.closeCollabDocument = originalClose;
                home.drive.touchUpdatedAt = originalTouch;
            },
        };
    }

    // The last socket leaves and the linger runs out.
    function lingerOut(doc: CollabDocument): void {
        const conn = makeSpyConn();
        doc.subscribe(home.user, conn);
        doc.unsubscribe(conn);
        jest.advanceTimersByTime(CLOSE_LINGER_MS);
    }

    // A workbook the Drive's registry opens, so each close ends the document and the next open reads data.db again.
    async function registeredSheet(fileName: string, stub: ReturnType<typeof stubRunner>) {
        const created = await home.drive.create(
            mountId,
            rootId,
            `${fileName}-${crypto.randomUUID()}`,
            'sheets',
            home.user,
        );
        const open = () => home.drive.getCollabDocument(mountId, created.id);
        const seeded = await open();
        seeded.doc.transact(() => {
            seeded.doc.getMap('state').set('snapshot', SNAPSHOT);
            batchLog(seeded.doc).push([edit(0, 0, 1)]);
        });
        let onClose = () => {};
        const originalClose = home.drive.closeCollabDocument.bind(home.drive);
        home.drive.closeCollabDocument = async (...args: Parameters<typeof originalClose>) => {
            await originalClose(...args);
            onClose();
        };
        return {
            id: created.id,
            open,
            // The last socket leaves, a compaction that starts is settled with `settle`, and the document closes. It
            // resolves whether a compaction started.
            closeOnce: async (settle: (run: StubbedRun) => void): Promise<boolean> => {
                const collab = await open();
                const runsBefore = stub.runs.length;
                const closed = new Promise<void>((resolve) => (onClose = resolve));
                jest.useFakeTimers();
                lingerOut(collab);
                jest.useRealTimers();
                const run = stub.runs.at(runsBefore);
                if (run) settle(run);
                await closed;
                expect(home.drive.hasCollabDocument(mountId, created.id)).toBe(false);
                return run !== undefined;
            },
            restore: () => (home.drive.closeCollabDocument = originalClose),
        };
    }

    // The log of the newest version, read from its data.db as a restore reads it.
    async function newestVersionOps(fileId: string): Promise<unknown[]> {
        const [newest] = await home.drive.listVersions(mountId, fileId);
        if (!newest) throw new Error('no version');
        const { mount } = await home.drive.resolveFile(mountId, fileId);
        const tempId = crypto.randomUUID();
        try {
            const doc = new Y.Doc();
            Y.applyUpdate(doc, readYjsStateFromFile(await mount.downloadToTemp(newest.id, tempId)));
            return batchLog(doc).toArray();
        } finally {
            await mount.cleanupTemp(tempId);
        }
    }

    test('the close stores the log landed on the snapshot, computed, and empties the log', async () => {
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        const sheet = await openLingeringSheet('compaction-stores', [
            edit(0, 0, 7),
            POISON,
            edit(0, 1, '=R1C1*2'),
            POISON,
        ]);
        try {
            const closed = sheet.nextClose();
            lingerOut(sheet.doc);
            jest.useRealTimers();
            await closed;

            const book = decodeBook(readSheetsSnapshotJson(sheet.doc.doc) ?? '');
            // The fold computes what the log wrote, so the next reader trusts the stored values.
            expect(book?.computed).toBe(true);
            expect(snapshotValues(sheet.doc.doc)).toEqual([
                [0, 0, 7],
                [0, 1, 14],
            ]);
            // The batches the book refused are gone with the others, as every reader skips them: nothing is logged.
            expect(sheet.ops.length).toBe(0);
            // Only the sheets lines: a loaded machine also logs slow requests.
            expect(
                warn.mock.calls.map((args) => String(args[0])).filter((line) => line.startsWith('[sheets]')),
            ).toEqual([]);
        } finally {
            warn.mockRestore();
            sheet.restore();
            sheet.doc.destruct();
        }
    });

    // A peer can store anything as a log entry, a BigInt included, which no JSON carries to the transform process.
    test('a close folds a log with entries that are no batches, which change nothing', async () => {
        const noOps = JSON.stringify({ g: 1, now: 45_000, seed: 1 });
        const unknownOp = JSON.stringify({ g: 1, now: 45_000, seed: 1, ops: [{ kind: 'paint', sheet: 'sheet-1' }] });
        const forged = [[1n], 42, [null], 'abc', { g: 1, now: 45_000, seed: 1, ops: [] }, noOps, unknownOp];
        const sheet = await openLingeringSheet('compaction-forged', [edit(0, 0, 7), ...forged, edit(0, 1, 'x')]);
        try {
            const closed = sheet.nextClose();
            lingerOut(sheet.doc);
            jest.useRealTimers();
            await closed;

            expect(snapshotValues(sheet.doc.doc)).toEqual([
                [0, 0, 7],
                [0, 1, 'x'],
            ]);
            expect(sheet.ops.length).toBe(0);
        } finally {
            sheet.restore();
            sheet.doc.destruct();
        }
    });

    test('a version keeps the log before the swap, with the batch the book refuses', async () => {
        const stub = stubRunner();
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        const sheet = await openLingeringSheet('compaction-version', [edit(0, 0, 7), POISON]);
        try {
            const versionsBefore = (await home.drive.listVersions(mountId, sheet.id)).length;
            const closed = sheet.nextClose();
            lingerOut(sheet.doc);
            jest.useRealTimers();
            succeed(stub.runs[0]);
            await closed;

            expect(sheet.ops.length).toBe(0);
            expect(await home.drive.listVersions(mountId, sheet.id)).toHaveLength(versionsBefore + 1);
            expect(await newestVersionOps(sheet.id)).toEqual([edit(0, 0, 7), POISON]);
        } finally {
            warn.mockRestore();
            stub.restore();
            sheet.restore();
            sheet.doc.destruct();
        }
    });

    test('a version that fails stops the swap, and the document closes with its log, counting no failure', async () => {
        const stub = stubRunner();
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        const sheet = await openLingeringSheet('compaction-version-fails', [edit(0, 0, 1)]);
        const originalSave = home.drive.saveVersion;
        home.drive.saveVersion = async () => {
            throw new ApiError(500, 'Storage is down');
        };
        try {
            const before = readSheetsSnapshotJson(sheet.doc.doc);
            // One more close than the failures that stop the compaction.
            for (let i = 0; i < 4; i++) {
                const closed = sheet.nextClose();
                jest.useFakeTimers();
                lingerOut(sheet.doc);
                jest.useRealTimers();
                succeed(stub.runs[i]);
                await closed;
            }

            expect(stub.runs).toHaveLength(4);
            expect(sheet.closes()).toBe(4);
            expect(readSheetsSnapshotJson(sheet.doc.doc)).toBe(before);
            expect(sheet.ops.length).toBe(1);
            expect(warn.mock.calls.filter((args) => String(args[0]).includes('gave up'))).toHaveLength(0);
        } finally {
            home.drive.saveVersion = originalSave;
            warn.mockRestore();
            stub.restore();
            sheet.restore();
            sheet.doc.destruct();
        }
    });

    test("after a swap, the close takes no version of its own, so the session's one version keeps the log", async () => {
        const stub = stubRunner();
        const sheet = await registeredSheet('compaction-one-version', stub);
        try {
            const versionsBefore = (await home.drive.listVersions(mountId, sheet.id)).length;
            expect(await sheet.closeOnce(succeed)).toBe(true);

            expect(await home.drive.listVersions(mountId, sheet.id)).toHaveLength(versionsBefore + 1);
            expect(await newestVersionOps(sheet.id)).toEqual([edit(0, 0, 1)]);
        } finally {
            sheet.restore();
            stub.restore();
        }
    });

    test("the next session's version leaves the first session's copy of the log in place", async () => {
        const stub = stubRunner();
        const sheet = await registeredSheet('compaction-next-session', stub);
        try {
            expect(await sheet.closeOnce(succeed)).toBe(true);
            const [first] = await home.drive.listVersions(mountId, sheet.id);
            batchLog((await sheet.open()).doc).push([edit(0, 1, 2)]);
            expect(await sheet.closeOnce(succeed)).toBe(true);

            const versions = await home.drive.listVersions(mountId, sheet.id);
            expect(versions.map((version) => version.id)).toContain(first?.id ?? 'missing');
            expect(versions).toHaveLength(2);
            expect(await newestVersionOps(sheet.id)).toEqual([edit(0, 1, 2)]);
        } finally {
            sheet.restore();
            stub.restore();
        }
    });

    test('a close that swaps nothing takes its final version as before', async () => {
        const stub = stubRunner();
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        const sheet = await registeredSheet('compaction-no-swap-version', stub);
        const originalSave = home.drive.saveVersion;
        home.drive.saveVersion = async () => {
            throw new ApiError(500, 'Storage is down');
        };
        try {
            const versionsBefore = (await home.drive.listVersions(mountId, sheet.id)).length;
            expect(await sheet.closeOnce(succeed)).toBe(true);

            expect(await home.drive.listVersions(mountId, sheet.id)).toHaveLength(versionsBefore + 1);
            expect(await newestVersionOps(sheet.id)).toEqual([edit(0, 0, 1)]);
        } finally {
            home.drive.saveVersion = originalSave;
            sheet.restore();
            warn.mockRestore();
            stub.restore();
        }
    });

    test('an edit during the version stays in the log, and the swap removes only the folded batches', async () => {
        const stub = stubRunner();
        const sheet = await openLingeringSheet('compaction-version-update', [edit(0, 0, 1)]);
        const originalSave = home.drive.saveVersion.bind(home.drive);
        home.drive.saveVersion = async (...args: Parameters<typeof originalSave>) => {
            sheet.ops.push([edit(0, 1, 2)]);
            return originalSave(...args);
        };
        try {
            const closed = sheet.nextClose();
            lingerOut(sheet.doc);
            jest.useRealTimers();
            succeed(stub.runs[0]);
            await closed;

            expect(snapshotValues(sheet.doc.doc)).toEqual([[0, 0, 1]]);
            expect(sheet.ops.toArray()).toEqual([edit(0, 1, 2)]);
            expect(sheet.closes()).toBe(1);
        } finally {
            home.drive.saveVersion = originalSave;
            stub.restore();
            sheet.restore();
            sheet.doc.destruct();
        }
    });

    test('a socket that connects during the version stops the swap and keeps the document open', async () => {
        const stub = stubRunner();
        const sheet = await openLingeringSheet('compaction-version-subscribe', [edit(0, 0, 1)]);
        const late = makeSpyConn();
        const originalSave = home.drive.saveVersion.bind(home.drive);
        let saved = () => {};
        const versionSaved = new Promise<void>((resolve) => (saved = resolve));
        home.drive.saveVersion = async (...args: Parameters<typeof originalSave>) => {
            sheet.doc.subscribe(home.user, late);
            const version = await originalSave(...args);
            saved();
            return version;
        };
        try {
            const before = readSheetsSnapshotJson(sheet.doc.doc);
            lingerOut(sheet.doc);
            succeed(stub.runs[0]);
            await versionSaved;
            await tick();

            expect(readSheetsSnapshotJson(sheet.doc.doc)).toBe(before);
            expect(sheet.ops.length).toBe(1);
            expect(sheet.closes()).toBe(0);
        } finally {
            sheet.doc.unsubscribe(late);
            home.drive.saveVersion = originalSave;
            stub.restore();
            sheet.restore();
            sheet.doc.destruct();
        }
    });

    test("the swap doesn't stamp Modified, now or at the close", async () => {
        const stub = stubRunner();
        const sheet = await openLingeringSheet('compaction-untouched', [edit(0, 0, 1)]);
        try {
            const closed = sheet.nextClose();
            lingerOut(sheet.doc);
            expect(stub.runs).toHaveLength(1);
            succeed(stub.runs[0]);
            await closed;
            expect(sheet.ops.length).toBe(0);
            sheet.doc.destruct();
            expect(sheet.touches()).toBe(0);
        } finally {
            stub.restore();
            sheet.restore();
        }
    });

    test('a workbook with an empty log closes at once, with no run', async () => {
        const stub = stubRunner();
        const sheet = await openLingeringSheet('compaction-empty-log', []);
        try {
            lingerOut(sheet.doc);
            expect(stub.runs).toHaveLength(0);
            expect(sheet.closes()).toBe(1);
        } finally {
            stub.restore();
            sheet.restore();
            sheet.doc.destruct();
        }
    });

    test('a subscribe during the run drops the swap and keeps the document open', async () => {
        const stub = stubRunner();
        const sheet = await openLingeringSheet('compaction-subscribe', [edit(0, 0, 1)]);
        try {
            const before = readSheetsSnapshotJson(sheet.doc.doc);
            lingerOut(sheet.doc);
            const late = makeSpyConn();
            sheet.doc.subscribe(home.user, late);
            succeed(stub.runs[0]);
            await tick();

            expect(readSheetsSnapshotJson(sheet.doc.doc)).toBe(before);
            expect(sheet.ops.length).toBe(1);
            expect(sheet.closes()).toBe(0);

            // The next close timer tries again.
            sheet.doc.unsubscribe(late);
            jest.advanceTimersByTime(CLOSE_LINGER_MS);
            expect(stub.runs).toHaveLength(2);
        } finally {
            stub.restore();
            sheet.restore();
            sheet.doc.destruct();
        }
    });

    test('an edit during the run stays in the log, and the swap removes only the folded batches', async () => {
        const stub = stubRunner();
        const sheet = await openLingeringSheet('compaction-update', [edit(0, 0, 1)]);
        try {
            const closed = sheet.nextClose();
            lingerOut(sheet.doc);
            // A peer's edit over a socket that came and went during the run.
            const conn = makeSpyConn();
            sheet.doc.subscribe(home.user, conn);
            await sheet.doc.handleMessage(conn, socketEdit(sheet.doc.doc, edit(0, 1, 2)), async () => true);
            sheet.doc.unsubscribe(conn);
            jest.useRealTimers();
            succeed(stub.runs[0]);
            await closed;

            expect(snapshotValues(sheet.doc.doc)).toEqual([[0, 0, 1]]);
            expect(sheet.ops.toArray()).toEqual([edit(0, 1, 2)]);
            expect(sheet.closes()).toBe(1);
        } finally {
            stub.restore();
            sheet.restore();
            sheet.doc.destruct();
        }
    });

    test('a batch that lands among the folded ones drops the swap, and the document lingers again', async () => {
        const stub = stubRunner();
        const sheet = await openLingeringSheet('compaction-prefix-insert', [edit(0, 0, 1), edit(0, 1, 2)]);
        const originalSave = home.drive.saveVersion.bind(home.drive);
        let saved = () => {};
        const versionSaved = new Promise<void>((resolve) => (saved = resolve));
        home.drive.saveVersion = async (...args: Parameters<typeof originalSave>) => {
            const version = await originalSave(...args);
            saved();
            return version;
        };
        try {
            const before = readSheetsSnapshotJson(sheet.doc.doc);
            const versionsBefore = (await home.drive.listVersions(mountId, sheet.id)).length;
            lingerOut(sheet.doc);
            // An offline tab's batch, written after the first batch it held, lands inside what the run folds.
            const offline = new Y.Doc();
            Y.applyUpdate(offline, Y.encodeStateAsUpdate(sheet.doc.doc));
            const held = Y.encodeStateVector(offline);
            batchLog(offline).insert(1, [edit(0, 2, 3)]);
            Y.applyUpdate(sheet.doc.doc, Y.encodeStateAsUpdate(offline, held));
            succeed(stub.runs[0]);
            await versionSaved;
            await tick();

            expect(readSheetsSnapshotJson(sheet.doc.doc)).toBe(before);
            expect(sheet.ops.toArray()).toEqual([edit(0, 0, 1), edit(0, 2, 3), edit(0, 1, 2)]);
            expect(sheet.closes()).toBe(0);
            // The swap itself finds the result stale, after the version, which keeps the log as it is.
            expect(await home.drive.listVersions(mountId, sheet.id)).toHaveLength(versionsBefore + 1);
            home.drive.saveVersion = originalSave;

            const closed = sheet.nextClose();
            jest.advanceTimersByTime(CLOSE_LINGER_MS);
            jest.useRealTimers();
            expect(stub.runs).toHaveLength(2);
            succeed(stub.runs[1]);
            await closed;
            expect(snapshotValues(sheet.doc.doc)).toEqual([
                [0, 0, 1],
                [0, 1, 2],
                [0, 2, 3],
            ]);
            expect(sheet.ops.length).toBe(0);
        } finally {
            home.drive.saveVersion = originalSave;
            stub.restore();
            sheet.restore();
            sheet.doc.destruct();
        }
    });

    test('a new snapshot during the version, such as a replacing import, drops the swap', async () => {
        const stub = stubRunner();
        const sheet = await openLingeringSheet('compaction-prefix-replaced', [edit(0, 0, 1)]);
        const imported = encodeBook({ ...workbookOf({ id: 'imported' }).content(), g: 2 });
        const originalSave = home.drive.saveVersion.bind(home.drive);
        let saved = () => {};
        const versionSaved = new Promise<void>((resolve) => (saved = resolve));
        home.drive.saveVersion = async (...args: Parameters<typeof originalSave>) => {
            // A log as long as the one the run folded, but not its batches.
            writeBookSnapshot(sheet.doc.doc, imported, readSheetsSnapshotJson(sheet.doc.doc), null);
            sheet.ops.push([edit(0, 1, 2)]);
            const version = await originalSave(...args);
            saved();
            return version;
        };
        try {
            lingerOut(sheet.doc);
            succeed(stub.runs[0]);
            await versionSaved;
            await tick();

            expect(readSheetsSnapshotJson(sheet.doc.doc)).toBe(imported);
            expect(sheet.ops.toArray()).toEqual([edit(0, 1, 2)]);
            expect(sheet.closes()).toBe(0);
        } finally {
            home.drive.saveVersion = originalSave;
            stub.restore();
            sheet.restore();
            sheet.doc.destruct();
        }
    });

    test('a replaced state with an empty log during the version drops the swap too', async () => {
        const stub = stubRunner();
        const sheet = await openLingeringSheet('compaction-replaced-empty', [edit(0, 0, 1)]);
        const imported = encodeBook({ ...workbookOf({ id: 'imported' }).content(), g: 2 });
        const originalSave = home.drive.saveVersion.bind(home.drive);
        let saved = () => {};
        const versionSaved = new Promise<void>((resolve) => (saved = resolve));
        home.drive.saveVersion = async (...args: Parameters<typeof originalSave>) => {
            writeBookSnapshot(sheet.doc.doc, imported, readSheetsSnapshotJson(sheet.doc.doc), null);
            const version = await originalSave(...args);
            saved();
            return version;
        };
        try {
            lingerOut(sheet.doc);
            succeed(stub.runs[0]);
            await versionSaved;
            await tick();

            expect(readSheetsSnapshotJson(sheet.doc.doc)).toBe(imported);
            expect(sheet.ops.length).toBe(0);
            expect(sheet.closes()).toBe(0);
        } finally {
            home.drive.saveVersion = originalSave;
            stub.restore();
            sheet.restore();
            sheet.doc.destruct();
        }
    });

    // A writer that replaces the snapshot and leaves the log, as the import still does, leaves the log as the run read it.
    test('a snapshot replaced during the version with the log kept drops the swap too', async () => {
        const stub = stubRunner();
        const sheet = await openLingeringSheet('compaction-snapshot-replaced', [edit(0, 0, 1)]);
        const imported = encodeBook({ ...workbookOf({ id: 'imported' }).content(), g: 2 });
        const originalSave = home.drive.saveVersion.bind(home.drive);
        let saved = () => {};
        const versionSaved = new Promise<void>((resolve) => (saved = resolve));
        home.drive.saveVersion = async (...args: Parameters<typeof originalSave>) => {
            sheet.doc.doc.getMap('state').set('snapshot', imported);
            const version = await originalSave(...args);
            saved();
            return version;
        };
        try {
            lingerOut(sheet.doc);
            succeed(stub.runs[0]);
            await versionSaved;
            await tick();

            expect(readSheetsSnapshotJson(sheet.doc.doc)).toBe(imported);
            expect(sheet.ops.toArray()).toEqual([edit(0, 0, 1)]);
            expect(sheet.closes()).toBe(0);
        } finally {
            home.drive.saveVersion = originalSave;
            stub.restore();
            sheet.restore();
            sheet.doc.destruct();
        }
    });

    test('a snapshot replaced during the run with the log kept drops the swap', async () => {
        const stub = stubRunner();
        const sheet = await openLingeringSheet('compaction-run-replaced', [edit(0, 0, 1)]);
        const imported = encodeBook({ ...workbookOf({ id: 'imported' }).content(), g: 2 });
        const originalSave = home.drive.saveVersion.bind(home.drive);
        let saved = () => {};
        const versionSaved = new Promise<void>((resolve) => (saved = resolve));
        home.drive.saveVersion = async (...args: Parameters<typeof originalSave>) => {
            const version = await originalSave(...args);
            saved();
            return version;
        };
        try {
            lingerOut(sheet.doc);
            sheet.doc.doc.getMap('state').set('snapshot', imported);
            succeed(stub.runs[0]);
            await versionSaved;
            await tick();

            expect(readSheetsSnapshotJson(sheet.doc.doc)).toBe(imported);
            expect(sheet.ops.toArray()).toEqual([edit(0, 0, 1)]);
            expect(sheet.closes()).toBe(0);
        } finally {
            home.drive.saveVersion = originalSave;
            stub.restore();
            sheet.restore();
            sheet.doc.destruct();
        }
    });

    // The fold lands entries for the first half of its run, stores those, and the next close folds on.
    test('the entries past the fold deadline stay in the log, and the snapshot with the rest reads as the whole log', async () => {
        const stub = stubRunner();
        const log = [...structuralLog(3), edit(0, 0, 5)];
        const sheet = await openLingeringSheet('compaction-timed', log);
        try {
            const whole = liveBook(sheet.doc.doc);
            const closed = sheet.nextClose();
            lingerOut(sheet.doc);
            jest.useRealTimers();
            const restore = clockJumpsAt(5);
            succeed(stub.runs[0]);
            restore();
            await closed;
            expect(sheet.ops.toArray()).toEqual(log.slice(4));
            expect(liveBook(sheet.doc.doc)).toBe(whole);
            expect(sheet.closes()).toBe(1);

            const closedAgain = sheet.nextClose();
            jest.useFakeTimers();
            lingerOut(sheet.doc);
            jest.useRealTimers();
            succeed(stub.runs[1]);
            await closedAgain;
            expect(sheet.ops.length).toBe(0);
            expect(liveBook(sheet.doc.doc)).toBe(whole);
        } finally {
            stub.restore();
            sheet.restore();
            sheet.doc.destruct();
        }
    });

    test('a fold whose time runs out on its first entry still folds that entry, so every close moves on', async () => {
        const stub = stubRunner();
        const log = [edit(0, 0, 1), edit(0, 0, 5)];
        const sheet = await openLingeringSheet('compaction-timed-first', log);
        try {
            const closed = sheet.nextClose();
            lingerOut(sheet.doc);
            jest.useRealTimers();
            const restore = clockJumpsAt(2);
            succeed(stub.runs[0]);
            restore();
            await closed;
            expect(sheet.ops.toArray()).toEqual(log.slice(1));
            expect(snapshotValues(sheet.doc.doc)).toEqual([[0, 0, 1]]);
            expect(sheet.closes()).toBe(1);
        } finally {
            stub.restore();
            sheet.restore();
            sheet.doc.destruct();
        }
    });

    test('a log that folds inside the deadline folds whole, however many structural batches it holds', async () => {
        const stub = stubRunner();
        const log = structuralLog(25);
        const sheet = await openLingeringSheet('compaction-timed-whole', log);
        try {
            const whole = liveBook(sheet.doc.doc);
            const closed = sheet.nextClose();
            lingerOut(sheet.doc);
            jest.useRealTimers();
            succeed(stub.runs[0]);
            await closed;
            expect(sheet.ops.length).toBe(0);
            expect(liveBook(sheet.doc.doc)).toBe(whole);
            expect(sheet.closes()).toBe(1);
        } finally {
            stub.restore();
            sheet.restore();
            sheet.doc.destruct();
        }
    });

    test('destruct during the run aborts it, and nothing is swapped or closed', async () => {
        const stub = stubRunner();
        const sheet = await openLingeringSheet('compaction-destruct', [edit(0, 0, 1)]);
        try {
            lingerOut(sheet.doc);
            const [run] = stub.runs;
            expect(run.signal?.aborted).toBe(false);
            sheet.doc.destruct();
            expect(run.signal?.aborted).toBe(true);
            run.settle({ ok: false, error: { code: 'canceled', message: 'Request was canceled' } });
            await tick();
            expect(sheet.closes()).toBe(0);
        } finally {
            stub.restore();
            sheet.restore();
        }
    });

    test('three failed runs in a row, each closing the document, stop the retries until the API restarts', async () => {
        const stub = stubRunner();
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        const sheet = await registeredSheet('compaction-gives-up', stub);
        try {
            const opened = new Set<CollabDocument>();
            for (let i = 0; i < 4; i++) {
                opened.add(await sheet.open());
                expect(await sheet.closeOnce(fail)).toBe(i < 3);
            }
            // Every open was a new document, read back from data.db.
            expect(opened.size).toBe(4);
            const gaveUp = warn.mock.calls.filter((args) => String(args[0]).includes('gave up'));
            expect(gaveUp).toHaveLength(1);
            expect(String(gaveUp[0][0])).toContain(sheet.id);
        } finally {
            sheet.restore();
            warn.mockRestore();
            stub.restore();
        }
    });

    test('a compaction that succeeds starts the failure count over', async () => {
        const stub = stubRunner();
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        const sheet = await registeredSheet('compaction-success-resets', stub);
        try {
            for (let i = 0; i < 2; i++) expect(await sheet.closeOnce(fail)).toBe(true);
            expect(await sheet.closeOnce(succeed)).toBe(true);
            batchLog((await sheet.open()).doc).push([edit(0, 0, 2)]);
            for (let i = 0; i < 3; i++) expect(await sheet.closeOnce(fail)).toBe(true);
            expect(await sheet.closeOnce(fail)).toBe(false);
        } finally {
            sheet.restore();
            warn.mockRestore();
            stub.restore();
        }
    });

    test("a busy runner, a canceled run and a shutdown don't count toward giving up", async () => {
        const stub = stubRunner();
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        const sheet = await registeredSheet('compaction-not-failures', stub);
        try {
            expect(await sheet.closeOnce(cancel)).toBe(true);
            expect(await sheet.closeOnce(cancel)).toBe(true);
            expect(await sheet.closeOnce(shutDown)).toBe(true);
            stub.state.busy = true;
            for (let i = 0; i < 3; i++) expect(await sheet.closeOnce(fail)).toBe(false);
            stub.state.busy = false;
            expect(await sheet.closeOnce(fail)).toBe(true);
            expect(warn.mock.calls.filter((args) => String(args[0]).includes('gave up'))).toHaveLength(0);
        } finally {
            sheet.restore();
            warn.mockRestore();
            stub.restore();
        }
    });

    test('an ApiError other than the busy 503 counts toward giving up', async () => {
        const stub = stubRunner();
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        const sheet = await registeredSheet('compaction-api-error-counts', stub);
        try {
            stub.state.failure = new ApiError(413, 'Too large');
            for (let i = 0; i < 3; i++) expect(await sheet.closeOnce(fail)).toBe(false);
            stub.state.failure = null;
            expect(await sheet.closeOnce(fail)).toBe(false);
            expect(warn.mock.calls.filter((args) => String(args[0]).includes('gave up'))).toHaveLength(1);
        } finally {
            sheet.restore();
            warn.mockRestore();
            stub.restore();
        }
    });

    test('a replacing import and a version restore start the failure count over', async () => {
        const stub = stubRunner();
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        const sheet = await registeredSheet('compaction-count-resets', stub);
        const giveUp = async () => {
            for (let i = 0; i < 3; i++) expect(await sheet.closeOnce(fail)).toBe(true);
            expect(await sheet.closeOnce(fail)).toBe(false);
        };
        const pushEdit = async () => batchLog((await sheet.open()).doc).push([edit(0, 0, 2)]);
        try {
            await giveUp();
            const { path } = await home.drive.resolveFile(mountId, sheet.id);
            const xlsx = Buffer.from(xlsxFixture({ sheets: [{ name: 'Sheet1', data: rowsXml([['A1', 5]]) }] }));
            await importIntoDocument(home.drive, path, xlsx, { mode: 'replace' }, home.user, 'foreground');
            await pushEdit();
            expect(await sheet.closeOnce(fail)).toBe(true);

            for (let i = 0; i < 2; i++) expect(await sheet.closeOnce(fail)).toBe(true);
            expect(await sheet.closeOnce(fail)).toBe(false);
            // The import still writes the old state's snapshot, which no book loads from, so the version is a book's.
            const { doc } = await sheet.open();
            writeBookSnapshot(doc, SNAPSHOT, readSheetsSnapshotJson(doc), null);
            const version = await home.drive.saveVersion(mountId, sheet.id);
            await home.drive.restoreContainer(mountId, sheet.id, version.name, home.user);
            await pushEdit();
            expect(await sheet.closeOnce(succeed)).toBe(true);
        } finally {
            sheet.restore();
            warn.mockRestore();
            stub.restore();
        }
    });

    test('the entries cross to the transform process as their texts, null where an entry is no text', async () => {
        const stub = stubRunner();
        const sheet = await openLingeringSheet('compaction-entries', [
            edit(0, 0, 1),
            42,
            [edit(0, 2, 3)],
            edit(0, 1, 2),
        ]);
        try {
            lingerOut(sheet.doc);
            const [run] = stub.runs;
            if (run.request.kind !== 'compact') throw new Error(`unexpected ${run.request.kind} job`);
            expect(run.request.snapshot).toBe(SNAPSHOT);
            expect(run.request.entries).toEqual([edit(0, 0, 1), null, null, edit(0, 1, 2)]);
            const closed = sheet.nextClose();
            succeed(run);
            await closed;
            expect(sheet.ops.length).toBe(0);
        } finally {
            stub.restore();
            sheet.restore();
            sheet.doc.destruct();
        }
    });

    test('a snapshot no book loads from fails the run, and the document closes as it was', async () => {
        const stub = stubRunner();
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        const sheet = await openLingeringSheet('compaction-no-book', [edit(0, 0, 1)]);
        try {
            const older = JSON.stringify({ version: 2, computed: true, sheets: [] });
            sheet.doc.doc.getMap('state').set('snapshot', older);
            const closed = sheet.nextClose();
            lingerOut(sheet.doc);
            jest.useRealTimers();
            succeed(stub.runs[0]);
            await closed;
            expect(sheet.closes()).toBe(1);
            expect(readSheetsSnapshotJson(sheet.doc.doc)).toBe(older);
            expect(sheet.ops.length).toBe(1);
            const failed = warn.mock.calls.filter((args) => String(args[0]).startsWith('[sheets] compaction failed'));
            expect(failed).toHaveLength(1);
            expect(String(failed[0][1])).toContain('unreadable');
        } finally {
            warn.mockRestore();
            stub.restore();
            sheet.restore();
            sheet.doc.destruct();
        }
    });

    // A tab that comes and goes during the run sends nothing, so it holds the base and every batch the run folded. The
    // swap is right for it, and it keeps its grid when it comes back.
    test('a subscribe and a leave during the run still swap, in one run and one close', async () => {
        const stub = stubRunner();
        const sheet = await openLingeringSheet('compaction-one-run', [edit(0, 0, 1)]);
        try {
            const closed = sheet.nextClose();
            lingerOut(sheet.doc);
            // A reload during the run. Its leave arms a second timer, which finds the run in flight.
            lingerOut(sheet.doc);
            expect(stub.runs).toHaveLength(1);
            succeed(stub.runs[0]);
            await closed;
            expect(sheet.ops.length).toBe(0);
            expect(sheet.closes()).toBe(1);

            jest.advanceTimersByTime(CLOSE_LINGER_MS);
            expect(stub.runs).toHaveLength(1);
            expect(sheet.closes()).toBe(1);
        } finally {
            stub.restore();
            sheet.restore();
            sheet.doc.destruct();
        }
    });

    // Edits over a socket are no requests, so after a long session the Home's last request is older than its idle time.
    // The document holds the Home while it lingers: a reload reattaches, and the workbook compacts before it closes.
    test('a document that lingers on an idle Home keeps the Home open until the linger ends', async () => {
        const stub = stubRunner();
        const owner = await createTestUser(
            `linger-holds-home-${crypto.randomUUID()}@test.eigen.is`,
            'testpassword123',
            'Linger Hold',
        );
        const root = await driveGet<DrivePath>(owner.sessionToken, owner.id, mountId, 'root');
        const ownerHome = await getHome(owner.id);
        try {
            const created = await ownerHome.drive.create(
                mountId,
                root.id,
                'linger-holds-home',
                'sheets',
                ownerHome.user,
            );
            const collab = await ownerHome.drive.getCollabDocument(mountId, created.id);
            collab.doc.getMap('state').set('snapshot', SNAPSHOT);
            // The log at each close, read before the destruct.
            const opsAtClose: number[] = [];
            const originalClose = ownerHome.drive.closeCollabDocument.bind(ownerHome.drive);
            ownerHome.drive.closeCollabDocument = async (...args: Parameters<typeof originalClose>) => {
                opsAtClose.push(batchLog(collab.doc).length);
                return originalClose(...args);
            };

            const now = Date.now();
            jest.useFakeTimers();
            jest.setSystemTime(now - USER_IDLE_MS - 60_000);
            ownerHome.touch();
            jest.setSystemTime(now);
            // A socket session as the route runs it: a hold, a subscribe, an edit, then the unsubscribe and the release.
            const releaseSocket = ownerHome.drive.holdHome();
            const conn = makeSpyConn();
            collab.subscribe(ownerHome.user, conn);
            await collab.handleMessage(conn, socketEdit(collab.doc, edit(0, 0, 7)), async () => true);
            collab.unsubscribe(conn);
            releaseSocket();

            jest.advanceTimersByTime(CLOSE_LINGER_MS / 2);
            expect(ownerHome.closing).toBe(false);
            expect(await ownerHome.drive.getCollabDocument(mountId, created.id)).toBe(collab);
            const reload = makeSpyConn();
            collab.subscribe(ownerHome.user, reload);
            collab.unsubscribe(reload);

            jest.advanceTimersByTime(CLOSE_LINGER_MS);
            jest.useRealTimers();
            expect(stub.runs).toHaveLength(1);
            expect(ownerHome.closing).toBe(false);
            succeed(stub.runs[0]);
            await waitFor(() => ownerHome.closing, 10_000);
            expect(opsAtClose).toEqual([0]);
        } finally {
            jest.useRealTimers();
            stub.restore();
            await ownerHome.close();
        }
    });
});

describe('a version restore on an open workbook', () => {
    let home: Home;
    let mountId: string;
    let rootId: string;

    beforeAll(async () => {
        const ctx = await getTestContext();
        mountId = 'default';
        const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
        rootId = root.id;
        home = await getHome(ctx.alice.user.id);
    });

    test("a version restore writes the version's book, its log landed, and empties the log in one update", async () => {
        const created = await home.drive.create(
            mountId,
            rootId,
            `restore-one-update-${crypto.randomUUID()}`,
            'sheets',
            home.user,
        );
        const collab = await home.drive.getCollabDocument(mountId, created.id);
        writeBookSnapshot(collab.doc, SNAPSHOT, readSheetsSnapshotJson(collab.doc), null);
        batchLog(collab.doc).push([edit(0, 0, 1)]);
        const version = await home.drive.saveVersion(mountId, created.id);
        batchLog(collab.doc).push([edit(0, 0, 2), edit(1, 0, 3)]);

        let updates = 0;
        const count = () => updates++;
        collab.doc.on('update', count);
        await home.drive.restoreContainer(mountId, created.id, version.name, home.user);
        collab.doc.off('update', count);

        expect(updates).toBe(1);
        expect(snapshotValues(collab.doc)).toEqual([[0, 0, 1]]);
        expect(batchLog(collab.doc).length).toBe(0);
        // The next generation, so a batch written on the state before the restore lands nowhere.
        expect(decodeBook(readSheetsSnapshotJson(collab.doc) ?? '')?.g).toBe(2);
        batchLog(collab.doc).push([edit(4, 4, 'stale')]);
        expect(snapshotValues(collab.doc)).toEqual([[0, 0, 1]]);
        expect(liveBook(collab.doc)).not.toContain('stale');
        await home.drive.closeCollabDocument(mountId, created.id);
    });
});

describe('a version restore on a workbook nobody has open', () => {
    let home: Home;
    let mountId: string;
    let rootId: string;

    beforeAll(async () => {
        const ctx = await getTestContext();
        mountId = 'default';
        const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
        rootId = root.id;
        home = await getHome(ctx.alice.user.id);
    });

    test('a socket that connects during the restore keeps the document open, and it gets the restored book', async () => {
        const created = await home.drive.create(
            mountId,
            rootId,
            `restore-while-joining-${crypto.randomUUID()}`,
            'sheets',
            home.user,
        );
        const collab = await home.drive.getCollabDocument(mountId, created.id);
        writeBookSnapshot(collab.doc, SNAPSHOT, readSheetsSnapshotJson(collab.doc), null);
        batchLog(collab.doc).push([edit(0, 0, 1)]);
        const version = await home.drive.saveVersion(mountId, created.id);
        batchLog(collab.doc).push([edit(0, 0, 2)]);
        await home.drive.closeCollabDocument(mountId, created.id, { skipFinalSnapshot: true });

        // The socket joins once the restore opened the document and built the book, before the book is written.
        const conn = makeSpyConn();
        const save = snapshot.snapshotContainerDataDb;
        const spy = spyOn(snapshot, 'snapshotContainerDataDb').mockImplementationOnce(async (...args) => {
            (await home.drive.getCollabDocument(mountId, created.id)).subscribe(home.user, conn);
            return save(...args);
        });
        try {
            await home.drive.restoreContainer(mountId, created.id, version.name, home.user);
            expect(home.drive.hasCollabDocument(mountId, created.id)).toBe(true);
            const live = await home.drive.getCollabDocument(mountId, created.id);
            expect(live.connectionCount).toBe(1);
            expect(snapshotValues(live.doc)).toEqual([[0, 0, 1]]);
            expect(batchLog(live.doc).length).toBe(0);
            // The sync step 1 at the subscribe, then the restored book as an update.
            expect(conn.sent.map(syncKind).filter(([type]) => type === COLLAB_SYNC_MESSAGE)).toEqual([
                [COLLAB_SYNC_MESSAGE, syncProtocol.messageYjsSyncStep1],
                [COLLAB_SYNC_MESSAGE, syncProtocol.messageYjsUpdate],
            ]);
            live.unsubscribe(conn);
        } finally {
            spy.mockRestore();
            await home.drive.closeCollabDocument(mountId, created.id, { skipFinalSnapshot: true });
        }
    });
});
