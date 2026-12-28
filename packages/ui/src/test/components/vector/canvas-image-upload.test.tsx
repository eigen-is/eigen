// A picture that uploads slowly, seen from every tab that has the drawing open: the one that uploads it, a colleague's,
// and one that opens the drawing halfway. Only the tab that inserted it writes it to the drawing, once, under the name
// it is stored by. A failed upload takes the picture out of the drawing again.
import { afterAll, afterEach, describe, expect, jest, mock, spyOn, test } from 'bun:test';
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
const { writeEigenClipboard } = await import('@workspace/lib/clipboard');
const { MediaResolverProvider, useMediaResolver } = await import('@workspace/lib/drive');
const { useQueryClient } = await import('@tanstack/react-query');
const { readVectorFromDoc, VECTOR_STYLE_DEFAULTS, writeElementInDoc } = await import('@workspace/lib/vector');
type UseCollabDocOptions = Parameters<typeof realCollab.useCollabDoc>[0];
type DrivePath = import('@workspace/lib/types/drive').DrivePath;
type QueryClient = import('@tanstack/react-query').QueryClient;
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
const uploads = answerUploads(drivePath({ name: 'Plan', mimeType: 'image/png', ownerId: 'owner', mountId: 'mount' }));
// The media folder's listing, which holds what the test says, and any other request, such as a pasted picture's
// download, answers a file.
let listing: DrivePath[] = [];
const fetched = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
        async (url: unknown) =>
            String(url instanceof Request ? url.url : url).includes('/folder/media')
                ? Response.json(listing)
                : new Response(picture),
        { preconnect: fetch.preconnect },
    ),
);

afterEach(() => {
    jest.useRealTimers();
    listing = [];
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
    const shown: { undo?: () => void; redo?: () => void } = {};
    function Host() {
        const doc = useCanvasDoc('owner', 'mount', pathId, VECTOR_STYLE_DEFAULTS);
        const [selectedIds, setSelectedIds] = useState<string[]>([]);
        Object.assign(shown, { undo: () => doc.undoManager?.undo(), redo: () => doc.undoManager?.redo() });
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
    return { container, canvasRef, shown };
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

const insertFile = ({ canvasRef }: Awaited<ReturnType<typeof openTab>>) => canvasRef.current?.insertFiles([picture]);
function pasteItem() {
    const event = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    const source = { sourcePathId: 'p', sourceParentId: 'elsewhere', sourceOwnerId: 'o', sourceMountId: 'm' };
    writeEigenClipboard(event, {
        version: 1,
        items: [{ type: 'image', mediaName: 'photo.png', ...source, width: 120, height: 40 }],
    });
    document.dispatchEvent(event);
}

describe.each([
    ['inserted', insertFile],
    ['pasted from another drawing', pasteItem],
])('a picture %s', (_how, insert) => {
    test('is written once, under the name it is stored by, and is one undo step', async () => {
        const { mine, theirs } = linkedDrawings();
        const tab = await openTab('mine');
        const wrote = countWrites(mine);
        await act(async () => insert(tab));
        await waitUntil(() => mediaNames(mine).length === 1, 'the picture');
        const [name] = mediaNames(mine);
        await waitUntil(() => {
            uploads.land();
            return uploads.stored.some((file) => file.name === name);
        }, 'the upload under that name');
        // The turns in which a write after the upload would come.
        for (let turn = 0; turn < 3; turn++) await act(async () => {});
        expect(name).toMatch(/^photo~.+\.png$/);
        expect([mine, theirs].map(mediaNames)).toEqual([[name], [name]]);
        expect(wrote()).toBe(1);

        await act(async () => tab.shown.undo?.());
        expect(mediaNames(mine)).toEqual([]);
        await act(async () => tab.shown.redo?.());
        expect(mediaNames(mine)).toEqual([name]);
    });

    test('whose upload fails leaves both drawings with its copy, and undo does not bring it back', async () => {
        const { mine, theirs } = linkedDrawings();
        const tab = await openTab('mine');
        await act(
            async () =>
                void writeElementInDoc(
                    theirs,
                    { type: 'image', mediaName: 'other.png' },
                    'a0',
                    VECTOR_STYLE_DEFAULTS,
                    'other',
                ),
        );
        await act(async () => insert(tab));
        await waitUntil(() => mediaNames(mine).length === 2, 'the picture');
        const [name] = mediaNames(mine).filter((stored) => stored !== 'other.png');
        await act(
            async () =>
                void writeElementInDoc(theirs, { type: 'image', mediaName: name }, 'a5', VECTOR_STYLE_DEFAULTS, 'copy'),
        );
        expect(mediaNames(mine)).toHaveLength(3);
        await waitUntil(() => {
            uploads.fail();
            return mediaNames(mine).length < 3;
        }, 'the picture to go');
        expect([mine, theirs].map(mediaNames)).toEqual([['other.png'], ['other.png']]);
        await act(async () => tab.shown.undo?.());
        expect(mediaNames(mine)).toEqual(['other.png']);
    });
});

// A small copy of a picture, such as a tile in the Slides rail, draws the thumbnail only the listing knows of.
test('the uploading tab draws its own file until the stored one has loaded, and then what the listing has', async () => {
    const loaded = Promise.withResolvers<void>();
    const decode = spyOn(Image.prototype, 'decode').mockImplementation(() => loaded.promise);
    const shown: { media?: ReturnType<typeof useMediaResolver>; queryClient?: QueryClient; tile?: string | null } = {};
    let name = '';
    function Rail() {
        const media = useMediaResolver();
        Object.assign(shown, { media, queryClient: useQueryClient(), tile: media.resolveMediaThumbnailUrl(name) });
        return null;
    }
    await renderInDocument(
        createElement(MediaResolverProvider, {
            ownerId: 'owner',
            mountId: 'mount',
            mediaFolderId: 'media',
            chatFolderId: null,
            children: createElement(Rail),
        }),
    );
    const upload = shown.media?.startUpload(picture);
    if (!upload) throw new Error('no upload');
    name = upload.mediaName;
    // Lists these files, and waits until this tab has that listing, which it knows by a file of its own.
    const relist = async (files: DrivePath[]) => {
        const marker = drivePath({ name: crypto.randomUUID(), mimeType: 'image/png' });
        listing = [...files, marker];
        await act(async () => shown.queryClient?.invalidateQueries());
        await waitUntil(() => shown.media?.resolveMediaPath(marker.name) !== undefined, 'the listing');
    };

    await waitUntil(() => {
        uploads.land();
        return decode.mock.calls.length > 0;
    }, 'the stored picture to load');
    const stored = uploads.stored.filter((file) => file.name === name);
    await relist(stored);
    expect(shown.tile).toStartWith('blob:');
    await relist([]);
    await act(async () => loaded.resolve());
    expect(await upload.stored).toBe(true);
    expect(shown.tile).toContain(`/file/${encodeURIComponent(stored[0].id)}/preview`);
    await relist(stored.map((file) => ({ ...file, thumbnail: 'photo.webp' })));
    expect(shown.tile).toContain('/thumb/photo.webp');
    decode.mockRestore();
});
