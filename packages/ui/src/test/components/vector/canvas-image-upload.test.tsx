// A picture that uploads slowly, seen from every tab that has the drawing open: the one that uploads it, a colleague's,
// and one that opens the drawing halfway. Only the tab that inserted it writes it to the drawing.
import { afterAll, afterEach, expect, jest, mock, spyOn, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { answerUploads } from '../../answered-upload';
import { CANVAS_PROPS } from '../../canvas-props';
import { drivePath } from '../../drive-path';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const Y = await import('yjs');
const { WebsocketProvider } = await import('y-websocket');
const { act, createElement, useEffect, useRef, useState } = await import('react');
const realCollab = { ...(await import('@workspace/lib/collab')) };
const { MediaResolverProvider } = await import('@workspace/lib/drive');
const { readVectorFromDoc, VECTOR_STYLE_DEFAULTS } = await import('@workspace/lib/vector');
type UseCollabDocOptions = Parameters<typeof realCollab.useCollabDoc>[0];
type YDoc = InstanceType<typeof Y.Doc>;

// The document a tab opens is the one its pathId names here.
const docs = new Map<string, YDoc>();
const providers: InstanceType<typeof WebsocketProvider>[] = [];
mock.module('@workspace/lib/collab', () => ({
    ...realCollab,
    useCollabDoc: ({ pathId, onInit }: UseCollabDocOptions) => {
        const [collab] = useState(() => {
            const doc = docs.get(pathId) ?? new Y.Doc();
            const provider = new WebsocketProvider('ws://localhost:1', 'test', doc, { connect: false });
            providers.push(provider);
            return { doc, provider, undoManager: new Y.UndoManager(doc.getMap('elements')) };
        });
        const docRef = useRef(collab.doc);
        const init = useRef(onInit);
        const [loaded, setLoaded] = useState(false);
        useEffect(() => {
            setLoaded(true);
            return init.current?.(collab);
        }, [collab]);
        return {
            ...collab,
            docRef,
            synced: loaded,
            offline: false,
            loaded,
            storageUnavailable: false,
            storageGone: false,
            unsyncedEdits: false,
        };
    },
}));

const { CanvasEditor, useCanvasDoc } = await import('../../../components/vector');
type CanvasHandle = import('../../../components/vector').CanvasHandle;

const picture = new File(['png'], 'photo.png', { type: 'image/png' });
answerUploads(drivePath({ name: 'Plan', mimeType: 'image/png' }));
const fetched = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(async () => Response.json([]), { preconnect: fetch.preconnect }),
);

afterEach(() => {
    jest.useRealTimers();
    for (const provider of providers.splice(0)) provider.destroy();
});
afterAll(() => {
    fetched.mockRestore();
    mock.module('@workspace/lib/collab', () => realCollab);
});

// Two tabs' copies of one drawing: each hears the other's changes at once.
function linkedDrawings() {
    const [mine, theirs] = [new Y.Doc(), new Y.Doc()];
    const send = (to: YDoc) => (update: Uint8Array, origin: unknown) => {
        if (origin !== 'peer') Y.applyUpdate(to, update, 'peer');
    };
    mine.on('update', send(theirs));
    theirs.on('update', send(mine));
    docs.set('mine', mine).set('theirs', theirs);
    return { mine, theirs };
}

async function openTab(pathId: 'mine' | 'theirs') {
    const canvasRef: { current: CanvasHandle | null } = { current: null };
    function Host() {
        const doc = useCanvasDoc('owner', 'mount', pathId, VECTOR_STYLE_DEFAULTS);
        const [selectedIds, setSelectedIds] = useState<string[]>([]);
        // A host mounts the canvas once the drawing has been read.
        if (!doc.loaded) return null;
        return createElement(CanvasEditor, { ...CANVAS_PROPS, doc, canvasRef, selectedIds, setSelectedIds });
    }
    const { container } = await renderInDocument(
        createElement(MediaResolverProvider, {
            ownerId: 'owner',
            mountId: 'mount',
            mediaFolderId: 'media',
            chatFolderId: null,
            children: createElement(Host),
        }),
    );
    return { container, canvasRef };
}

const mediaNames = (doc: YDoc) =>
    readVectorFromDoc(doc).elements.flatMap((el) => (el.type === 'image' ? [el.mediaName] : []));

// Counts the updates a drawing makes itself from here on, not those that come from the other one.
function countWrites(doc: YDoc): () => number {
    let writes = 0;
    doc.on('update', (_update: Uint8Array, origin: unknown) => {
        if (origin !== 'peer') writes++;
    });
    return () => writes;
}

test('a picture that uploads for over an hour stays in every tab, and only its own tab writes it', async () => {
    const { mine, theirs } = linkedDrawings();
    const uploader = await openTab('mine');
    const colleague = await openTab('theirs');
    const othersWrote = countWrites(theirs);
    await act(async () => uploader.canvasRef.current?.insertFiles([picture]));
    await waitUntil(() => mediaNames(mine).length === 1, 'the picture');
    jest.useFakeTimers();
    const lateOpener = await openTab('theirs');
    const uploaderWrote = countWrites(mine);
    const names = mediaNames(mine);

    for (const wait of [61_000, 60 * 60_000]) {
        await act(async () => void jest.advanceTimersByTime(wait));
        expect([mine, theirs].map(mediaNames)).toEqual([names, names]);
        expect(
            [uploader, colleague, lateOpener].map(
                ({ container }) => container.querySelectorAll('[data-element-id]').length,
            ),
        ).toEqual([1, 1, 1]);
        expect([uploaderWrote(), othersWrote()]).toEqual([0, 0]);
    }
});
