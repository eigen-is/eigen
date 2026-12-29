// A picture that uploads slowly, seen from every tab that has the drawing open: the one that uploads it, a colleague's,
// and one that opens the drawing halfway. Only the tab that inserted it writes it to the drawing, once, under the name
// it is stored by. A failed upload takes the picture out of the drawing again.
import { afterAll, afterEach, describe, expect, jest, mock, test } from 'bun:test';
import { answerUploads } from '@workspace/lib/test/answered-upload';
import { countWrites } from '@workspace/lib/test/count-writes';
import { waitUntil } from '@workspace/lib/test/wait-until';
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
const { MediaResolverProvider } = await import('@workspace/lib/drive');
const { newMediaName } = await import('@workspace/lib/validation');
const { readVectorFromDoc, VECTOR_STYLE_DEFAULTS, writeElementInDoc } = await import('@workspace/lib/vector');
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
const uploads = answerUploads(drivePath({ name: 'Plan', mimeType: 'image/png', ownerId: 'owner', mountId: 'mount' }));
// Any other request is a pasted picture's download.
let downloads = 0;
const fetched = uploads.answerFetch(async () => {
    downloads++;
    return new Response(picture);
});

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
    const shown: { undo?: () => void; redo?: () => void; selectedIds?: string[] } = {};
    function Host() {
        const doc = useCanvasDoc('owner', 'mount', pathId, VECTOR_STYLE_DEFAULTS);
        const [selectedIds, setSelectedIds] = useState<string[]>([]);
        Object.assign(shown, {
            undo: () => doc.undoManager?.undo(),
            redo: () => doc.undoManager?.redo(),
            selectedIds,
        });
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

test('a picture without its file shows whether it is on its way or gone', async () => {
    const { mine } = linkedDrawings();
    for (const [id, mediaName] of [
        ['coming', newMediaName('photo.png')],
        ['gone', 'gone.png'],
        ['unnamed', ''],
    ]) {
        const box = { width: 200, height: 100, corners: 'round' as const, strokeColor: '#000000' };
        writeElementInDoc(mine, { type: 'image', mediaName, ...box }, 'a0', VECTOR_STYLE_DEFAULTS, id);
    }
    const { container } = await openTab('mine');
    const shown = (id: string) =>
        container.querySelector(`[data-element-id="${id}"] [role="img"]`)?.getAttribute('aria-label');
    await waitUntil(() => shown('gone') === 'Image not found', 'the missing look');
    expect([shown('coming'), shown('unnamed')]).toEqual(['Loading', undefined]);
    // It fills the picture's own shape, here a pill.
    const box = container.querySelector<HTMLElement>('[data-element-id="coming"] > div');
    expect(box?.style.borderRadius).toBe('50px');
});

const insertFile = ({ canvasRef }: Awaited<ReturnType<typeof openTab>>) => canvasRef.current?.insertFiles([picture]);
function pasteItems(...mediaNames: string[]) {
    const event = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    const source = { sourcePathId: 'p', sourceParentId: 'elsewhere', sourceOwnerId: 'o', sourceMountId: 'm' };
    writeEigenClipboard(event, {
        version: 1,
        items: mediaNames.map((mediaName) => ({ type: 'image', mediaName, ...source, width: 120, height: 40 })),
    });
    document.dispatchEvent(event);
}

describe.each([
    ['inserted', insertFile],
    ['pasted from another drawing', () => pasteItems('photo.png')],
])('a picture %s', (_how, insert) => {
    test('is written once, under the name it is stored by, and is one undo step', async () => {
        const { mine, theirs } = linkedDrawings();
        const tab = await openTab('mine');
        // The person's own edit a moment before, which is a step of its own.
        const other = { type: 'image', mediaName: 'other.png' } as const;
        await act(async () => void writeElementInDoc(mine, other, 'a0', VECTOR_STYLE_DEFAULTS, 'other'));
        const wrote = countWrites(mine);
        await act(async () => insert(tab));
        await waitUntil(() => mediaNames(mine).length === 2, 'the picture');
        const [name] = mediaNames(mine).filter((stored) => stored !== 'other.png');
        await waitUntil(() => {
            uploads.land();
            return uploads.stored.some((file) => file.name === name);
        }, 'the upload under that name');
        // The turns in which a write after the upload would come.
        for (let turn = 0; turn < 3; turn++) await act(async () => {});
        expect(name).toMatch(/^photo~.+\.png$/);
        expect([mine, theirs].map(mediaNames)).toEqual([
            ['other.png', name],
            ['other.png', name],
        ]);
        expect(wrote()).toBe(1);

        await act(async () => tab.shown.undo?.());
        expect(mediaNames(mine)).toEqual(['other.png']);
        await act(async () => tab.shown.redo?.());
        expect(mediaNames(mine)).toEqual(['other.png', name]);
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

    test('whose file is stored stays in both drawings, its copy too, when only the answer is lost', async () => {
        const { mine, theirs } = linkedDrawings();
        const tab = await openTab('mine');
        await act(async () => insert(tab));
        await waitUntil(() => mediaNames(mine).length === 1, 'the picture');
        const [name] = mediaNames(mine);
        await act(
            async () =>
                void writeElementInDoc(theirs, { type: 'image', mediaName: name }, 'a5', VECTOR_STYLE_DEFAULTS, 'copy'),
        );
        await waitUntil(() => {
            uploads.lose();
            return uploads.stored.some((file) => file.name === name);
        }, 'the file to be stored');
        // Both draw the stored picture once the uploading tab knows what became of the file.
        const drawn = () => tab.container.querySelectorAll('image[href*="/preview"]').length;
        await waitUntil(() => drawn() === 2, 'the stored picture');
        expect([mine, theirs].map(mediaNames)).toEqual([
            [name, name],
            [name, name],
        ]);
    });
});

test('of the files put in at once only the pictures go in, selected', async () => {
    const { mine } = linkedDrawings();
    const { canvasRef, shown } = await openTab('mine');
    const plan = new File(['%PDF'], 'plan.pdf', { type: 'application/pdf' });
    await act(async () => canvasRef.current?.insertFiles([plan, picture, picture]));
    await waitUntil(() => mediaNames(mine).length > 0, 'the pictures');
    expect(mediaNames(mine)).toEqual([expect.stringMatching(/^photo~/), expect.stringMatching(/^photo~/)]);
    expect(shown.selectedIds).toEqual(readVectorFromDoc(mine).elements.map((el) => el.id));
});

// Any web page can write the clipboard, so a paste may not start hundreds of copies together.
test('of six pictures pasted from another drawing four are copied at a time, until all are stored', async () => {
    const { mine } = linkedDrawings();
    await openTab('mine');
    const before = downloads;
    await act(async () => pasteItems('a.png', 'b.png', 'c.png', 'd.png', 'e.png', 'f.png'));
    const names = mediaNames(mine);
    expect(names).toHaveLength(6);
    await waitUntil(() => downloads - before >= 4, 'the first copies');
    // The turns in which a fifth would start.
    for (let turn = 0; turn < 3; turn++) await act(async () => {});
    expect(downloads - before).toBe(4);
    await waitUntil(() => {
        uploads.land();
        return names.every((name) => uploads.stored.some((file) => file.name === name));
    }, 'every picture to be stored');
});
