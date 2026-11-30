// The sheet's stored document over a real Y.Doc: the hook reads the snapshot's text and the log once, at the first
// sync, for the Workbook to load, and a mounted Workbook shows that document read-only. The workbook's worker starts
// before that sync, and the Workbook loads in it.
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
        const { useRef } = require('react');
        const docRef = useRef(doc);
        const ctx: CollabDocContext = { doc, provider, undoManager: null };
        sync = (synced) => options.onSync?.(ctx, synced);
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
        return createElement(Workbook, {
            ref: workbook,
            snapshot: stored.snapshot,
            batches: stored.batches,
            allowEdit: false,
        });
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
    return { seen, workbook, value, container };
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

test('the first sync reads the snapshot and the log, an entry that is no batch as null, and the grid loads them', async () => {
    const { seen, value } = await open((written) => {
        writeBookSnapshot(written, SNAPSHOT, undefined, null);
        appendBatch(written, typed(1, 7));
        batchLog(written).push(['not a batch']);
        appendBatch(written, typed(0, 9));
    });
    await act(async () => sync(true));
    expect(seen.stored?.snapshot).toBe(SNAPSHOT);
    expect(seen.stored?.batches).toEqual([typed(1, 7), null, typed(0, 9)]);
    expect([value(0), value(1)]).toEqual([9, 7]);
});

test('a document with no snapshot yet opens as the blank book with its first edits', async () => {
    const first: Batch = { ...typed(2, 4), ops: [{ kind: 'input', sheet: 'sheet-1', cells: [[2, 0, { v: 4 }]] }] };
    const { seen, workbook } = await open((written) => appendBatch(written, first));
    await act(async () => sync(true));
    expect(seen.stored).toEqual({ snapshot: undefined, batches: [first] });
    expect(workbook.current?.book().sheet('sheet-1')?.value(2, 0)).toBe(4);
});

test('a later sync, and what the document takes after the first, read nothing again', async () => {
    const { seen, value } = await open((written) => writeBookSnapshot(written, SNAPSHOT, undefined, null));
    await act(async () => sync(true));
    const { stored, renders } = seen;
    await act(async () => {
        appendBatch(doc, typed(0, 5));
        sync(true);
    });
    expect(seen.stored).toBe(stored);
    expect(seen.renders).toBe(renders);
    expect(value(0)).toBe(1);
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
