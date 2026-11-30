// The sheet's document over a real Y.Doc: the hook hands the Workbook the document at the first sync, and the grid
// loads it in the worker started before that sync. From then on a peer's entries reach that worker with the index
// they took, and a new snapshot, entries deleted from the log, a book behind its log and a failed worker each load the
// document again in a new worker, with the view kept.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();
// The workbook's worker, on this thread.
const { workers } = await import('../../../../../../../packages/sheet/src/test/workers');

const Y = await import('yjs');
const { WebsocketProvider } = await import('y-websocket');
const { act, createElement, createRef } = await import('react');
const { createRoot } = await import('react-dom/client');
const realCollab = { ...(await import('@workspace/lib/collab')) };
const { batchLog, writeBookSnapshot } = await import('@workspace/lib/sheets');
const { Workbook } = await import('@workspace/sheet');
type WorkbookInstance = import('@workspace/sheet').WorkbookInstance;
type Batch = import('@workspace/lib/sheets/ops').Batch;
type UseCollabDocOptions = Parameters<typeof import('@workspace/lib/collab').useCollabDoc>[0];
type CollabDocContext = Parameters<NonNullable<UseCollabDocOptions['onSync']>>[0];

// A tab's write of one batch to the log.
const appendBatch = (written: InstanceType<typeof Y.Doc>, batch: Batch) =>
    batchLog(written).push([JSON.stringify(batch)]);

let doc = new Y.Doc();
let provider = new WebsocketProvider('ws://localhost:1', 'test', doc, { connect: false });
// The shared hook's sync event, as the socket fires it.
let sync = (_synced: boolean) => {};

// The shared hook without a socket: the test says when the document synced.
mock.module('@workspace/lib/collab', () => ({
    ...realCollab,
    useCollabDoc: (options: UseCollabDocOptions) => {
        const { useEffect, useRef } = require('react');
        const docRef = useRef(doc);
        const ctx: CollabDocContext = { doc, provider, undoManager: null };
        sync = (synced) => options.onSync?.(ctx, synced);
        // Once per document, with its cleanup at the unmount, as the real hook runs it.
        const onInit = useRef(options.onInit);
        useEffect(() => onInit.current?.(ctx), []);
        return {
            doc,
            docRef,
            provider,
            undoManager: null,
            synced: true,
            offline: false,
            loaded: true,
            storageUnavailable: false,
            storageGone: false,
            unsyncedEdits: false,
        };
    },
}));
afterAll(() => {
    mock.module('@workspace/lib/collab', () => realCollab);
});

const { useSheet } = await import('../../../../components/sheets/hooks/use-sheet');

// A one-sheet book with A1 = 1, as the server stores it.
const SNAPSHOT =
    '{"f":"eigensheets/3","g":0,"now":0,"seed":0,"computed":true,"formulas":[],"sheets":[{"id":"s1","fields":{"name":"One","order":"a0"},"cells":[[0,0,1]],"looks":[],"bands":[],"rows":[],"columns":[],"records":{}}]}';
const typed = (row: number, v: number): Batch => ({
    g: 0,
    now: 45_000,
    seed: 1,
    ops: [{ kind: 'input', sheet: 's1', cells: [[row, 0, { v }]] }],
});

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function open(write: (doc: import('yjs').Doc) => void) {
    doc = new Y.Doc();
    write(doc);
    provider = new WebsocketProvider('ws://localhost:1', 'test', doc, { connect: false });
    const workbook = createRef<WorkbookInstance>();
    const seen: { stored: ReturnType<typeof useSheet>['stored']; renders: number } = { stored: null, renders: 0 };
    function Host() {
        const { stored } = useSheet('o', 'm', 'p');
        seen.stored = stored;
        seen.renders += 1;
        if (!stored) return null;
        return createElement(Workbook, { ref: workbook, stored, allowEdit: false });
    }
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(createElement(Host)));
    cleanups.push(async () => {
        await act(async () => root.unmount());
        container.remove();
    });
    const value = (row: number) => workbook.current?.book().sheet('s1')?.value(row, 0);
    // What a peer's document writes reaches the tab's as one update, in one transaction.
    const peer = new Y.Doc();
    const fromPeer = async (change: (peer: import('yjs').Doc) => void) => {
        Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
        const before = Y.encodeStateVector(peer);
        change(peer);
        await act(async () => Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, before)));
    };
    return { seen, workbook, value, container, fromPeer };
}

test("the workbook's worker starts before the first sync, and the grid loads in that one", async () => {
    const count = workers.started.length;
    const { value } = await open((written) => writeBookSnapshot(written, SNAPSHOT, undefined, null));
    expect(workers.started).toHaveLength(count + 1);
    expect(workers.started[count].taken).toEqual([]);
    await act(async () => sync(true));
    expect(workers.started).toHaveLength(count + 1);
    expect(workers.started[count].taken.map(({ t }) => t)).toEqual(['load']);
    expect(value(0)).toBe(1);
});

test('a page closed before the first sync ends the worker it started', async () => {
    const count = workers.started.length;
    await open((written) => writeBookSnapshot(written, SNAPSHOT, undefined, null));
    for (const cleanup of cleanups.splice(0)) await cleanup();
    expect(workers.started[count].terminated).toBe(true);
});

test('nothing is read before the first sync, and an unsynced event reads nothing', async () => {
    const { seen, workbook } = await open((written) => writeBookSnapshot(written, SNAPSHOT, undefined, null));
    expect(seen.stored).toBeNull();
    await act(async () => sync(false));
    expect(seen.stored).toBeNull();
    expect(workbook.current).toBeNull();
});

test('the grid loads the snapshot and the log as stored, an entry that is no text as null', async () => {
    const { value } = await open((written) => {
        writeBookSnapshot(written, SNAPSHOT, undefined, null);
        appendBatch(written, typed(1, 7));
        batchLog(written).push(['not a batch', 42]);
        appendBatch(written, typed(0, 9));
    });
    await act(async () => sync(true));
    expect(workers.started.at(-1)?.taken).toEqual([
        {
            t: 'load',
            snapshot: SNAPSHOT,
            entries: [JSON.stringify(typed(1, 7)), 'not a batch', null, JSON.stringify(typed(0, 9))],
        },
    ]);
    expect([value(0), value(1)]).toEqual([9, 7]);
});

test('a document with no snapshot yet opens as the blank book with its first edits', async () => {
    const first: Batch = { ...typed(2, 4), ops: [{ kind: 'input', sheet: 'sheet-1', cells: [[2, 0, { v: 4 }]] }] };
    const { workbook } = await open((written) => appendBatch(written, first));
    await act(async () => sync(true));
    expect(workers.started.at(-1)?.taken).toEqual([
        { t: 'load', snapshot: undefined, entries: [JSON.stringify(first)] },
    ]);
    expect(workbook.current?.book().sheet('sheet-1')?.value(2, 0)).toBe(4);
});

test('a later sync loads nothing again', async () => {
    const { seen, value } = await open((written) => writeBookSnapshot(written, SNAPSHOT, undefined, null));
    await act(async () => sync(true));
    const { stored, renders } = seen;
    const count = workers.started.length;
    await act(async () => sync(true));
    expect(seen.stored).toBe(stored);
    expect(seen.renders).toBe(renders);
    expect(workers.started).toHaveLength(count);
    expect(value(0)).toBe(1);
});

test("a peer's entries reach the worker with the index each took, and the grid shows them", async () => {
    const { value, fromPeer } = await open((written) => writeBookSnapshot(written, SNAPSHOT, undefined, null));
    await act(async () => sync(true));
    const worker = workers.started.at(-1);
    await fromPeer((peer) => batchLog(peer).push([JSON.stringify(typed(1, 5)), JSON.stringify(typed(2, 6))]));
    expect(worker?.taken.at(-1)).toEqual({
        t: 'log',
        at: 0,
        entries: [JSON.stringify(typed(1, 5)), JSON.stringify(typed(2, 6))],
        own: false,
    });
    expect([value(1), value(2)]).toEqual([5, 6]);
    // One transaction that inserts between the two and after them: two segments, each at the index it took.
    await fromPeer((peer) =>
        peer.transact(() => {
            batchLog(peer).insert(1, [JSON.stringify(typed(2, 60)), 7]);
            batchLog(peer).push([JSON.stringify(typed(3, 8))]);
        }),
    );
    expect(worker?.taken.slice(-2)).toEqual([
        { t: 'log', at: 1, entries: [JSON.stringify(typed(2, 60)), null], own: false },
        { t: 'log', at: 4, entries: [JSON.stringify(typed(3, 8))], own: false },
    ]);
    expect(workers.started.at(-1)).toBe(worker);
    // The log's order: the late 60 stands before the 6.
    expect([value(1), value(2), value(3)]).toEqual([5, 6, 8]);
});

test("the tab's own entry enters the log at its end and is not handed back as a peer's", async () => {
    const { seen } = await open((written) => {
        writeBookSnapshot(written, SNAPSHOT, undefined, null);
        appendBatch(written, typed(1, 7));
    });
    await act(async () => sync(true));
    const worker = workers.started.at(-1);
    const taken = worker?.taken.length;
    expect(seen.stored?.append('mine')).toBe(1);
    expect(batchLog(doc).toArray()).toEqual([JSON.stringify(typed(1, 7)), 'mine']);
    expect(worker?.taken).toHaveLength(taken ?? 0);
});

test('a new snapshot, as a fold writes it, loads the same document again in a new worker', async () => {
    const { seen, value, fromPeer } = await open((written) => {
        writeBookSnapshot(written, SNAPSHOT, undefined, null);
        appendBatch(written, typed(1, 7));
        appendBatch(written, typed(2, 8));
    });
    await act(async () => sync(true));
    const { stored } = seen;
    const first = workers.started.at(-1);
    // The snapshot a writer left in place of the first entry: A1 is 2 in it.
    const FOLDED = SNAPSHOT.replace('[[0,0,1]]', '[[0,0,2]]');
    await fromPeer((peer) => {
        expect(writeBookSnapshot(peer, FOLDED, SNAPSHOT, [JSON.stringify(typed(1, 7))])).toBe(true);
    });
    expect(first?.terminated).toBe(true);
    expect(workers.started.at(-1)).not.toBe(first);
    expect(first?.taken.map(({ t }) => t)).toEqual(['load']);
    expect(workers.started.at(-1)?.taken).toEqual([
        { t: 'load', snapshot: FOLDED, entries: [JSON.stringify(typed(2, 8))] },
    ]);
    expect([value(0), value(1), value(2)]).toEqual([2, null, 8]);
    // The hook hands the grid one document for the whole Y.Doc.
    expect(seen.stored).toBe(stored);
});

test('a new snapshot over an empty log loads the document again too', async () => {
    const { value, fromPeer } = await open((written) => writeBookSnapshot(written, SNAPSHOT, undefined, null));
    await act(async () => sync(true));
    const first = workers.started.at(-1);
    const REPLACED = SNAPSHOT.replace('[[0,0,1]]', '[[0,0,3]]');
    await fromPeer((peer) => {
        expect(writeBookSnapshot(peer, REPLACED, SNAPSHOT, null)).toBe(true);
    });
    expect(first?.terminated).toBe(true);
    expect(workers.started.at(-1)?.taken).toEqual([{ t: 'load', snapshot: REPLACED, entries: [] }]);
    expect(value(0)).toBe(3);
});

test('entries deleted from the log with no new snapshot load the document again', async () => {
    const { value, fromPeer } = await open((written) => {
        writeBookSnapshot(written, SNAPSHOT, undefined, null);
        appendBatch(written, typed(1, 7));
    });
    await act(async () => sync(true));
    const first = workers.started.at(-1);
    await fromPeer((peer) => batchLog(peer).delete(0, 1));
    expect(first?.terminated).toBe(true);
    expect(workers.started.at(-1)?.taken).toEqual([{ t: 'load', snapshot: SNAPSHOT, entries: [] }]);
    expect(value(1)).toBeNull();
});

test('an entry that lands before the ones the worker can take back loads the document again', async () => {
    const { value, fromPeer } = await open((written) => {
        writeBookSnapshot(written, SNAPSHOT, undefined, null);
        appendBatch(written, typed(1, 7));
    });
    await act(async () => sync(true));
    const first = workers.started.at(-1);
    await fromPeer((peer) => batchLog(peer).insert(0, [JSON.stringify(typed(1, 3)), JSON.stringify(typed(2, 4))]));
    expect(first?.terminated).toBe(true);
    expect(workers.started.at(-1)?.taken.map(({ t }) => t)).toEqual(['load']);
    // The log's order: the 7 stands after the late 3.
    expect([value(1), value(2)]).toEqual([7, 4]);
});

test('a worker that fails is replaced by one that loads the document again, and a second failure shows why', async () => {
    const { seen, value, container } = await open((written) => {
        writeBookSnapshot(written, SNAPSHOT, undefined, null);
        appendBatch(written, typed(1, 7));
    });
    await act(async () => sync(true));
    const { stored } = seen;
    const first = workers.started.at(-1);
    await act(async () => first?.fail());
    const second = workers.started.at(-1);
    expect(first?.terminated).toBe(true);
    expect(second).not.toBe(first);
    expect([value(0), value(1)]).toEqual([1, 7]);
    // It settled, so its failure is one more load.
    await act(async () => second?.fail());
    const third = workers.started.at(-1);
    expect(third).not.toBe(second);
    expect(value(1)).toBe(7);
    // The next one fails at its load: the tries end.
    workers.breakAt(({ t }) => t === 'load');
    try {
        await act(async () => third?.fail());
    } finally {
        workers.breakAt(null);
    }
    expect(container.textContent).toContain('saved in a format this version of Eigen cannot read');
    const count = workers.started.length;
    await act(async () => workers.started.at(-1)?.fail());
    expect(workers.started).toHaveLength(count);
    expect(seen.stored).toBe(stored);
});

test('a snapshot of the old format opens blank under the banner that says why, and nothing throws', async () => {
    const { container, workbook } = await open((written) =>
        written.getMap('state').set('snapshot', '{"v":2,"sheets":[{"name":"Sheet1","id":"s","celldata":[]}]}'),
    );
    await act(async () => sync(true));
    expect(
        workbook.current
            ?.book()
            .sheets()
            .map(({ id }) => id),
    ).toEqual(['sheet-1']);
    expect(container.textContent).toContain('saved in a format this version of Eigen cannot read');
    expect(container.textContent).toContain('shown blank and read-only');
});
