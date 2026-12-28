// What Insert places on the canvas: a picture and a chart sized for the slide they go on, or for a drawing's view.
import { afterAll, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { CANVAS_PROPS } from '../../canvas-props';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const Y = await import('yjs');
const { WebsocketProvider } = await import('y-websocket');
const { act, createElement, useEffect, useRef, useState } = await import('react');
const realCollab = await import('@workspace/lib/collab');
const { MediaResolverProvider } = await import('@workspace/lib/drive');
const { readVectorFromDoc, SLIDES_STYLE_DEFAULTS, writeFrameInDoc } = await import('@workspace/lib/vector');
type CanvasHandle = import('../../../components/vector').CanvasHandle;
type UseCollabDocOptions = Parameters<typeof realCollab.useCollabDoc>[0];

let doc = new Y.Doc();
let provider = new WebsocketProvider('ws://localhost:1', 'test', doc, { connect: false });
mock.module('@workspace/lib/collab', () => ({
    ...realCollab,
    useCollabDoc: (options: UseCollabDocOptions) => {
        const docRef = useRef(doc);
        const onInit = useRef(options.onInit);
        useEffect(() => onInit.current?.({ doc, provider, undoManager: null }), []);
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

const { CanvasEditor, updateMetaInDoc, useCanvasDoc } = await import('../../../components/vector');

// A 4000 px square photo, larger than any page or view, in a view of 1000 by 500 screen px.
const PHOTO = new File(['pixels'], 'photo.png', { type: 'image/png' });
const realBitmap = globalThis.createImageBitmap;
globalThis.createImageBitmap = async () => ({ width: 4000, height: 4000, close: () => {} });
const view = spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 500));
// The upload never ends, as a failed one would take the picture off the canvas again.
const uploads = spyOn(globalThis, 'fetch').mockReturnValue(new Promise(() => {}));
afterAll(() => {
    globalThis.createImageBitmap = realBitmap;
    view.mockRestore();
    uploads.mockRestore();
    mock.module('@workspace/lib/collab', () => realCollab);
    provider.destroy();
});

beforeEach(() => {
    provider.destroy();
    doc = new Y.Doc();
    provider = new WebsocketProvider('ws://localhost:1', 'test', doc, { connect: false });
});

async function renderCanvas(frameId: string): Promise<CanvasHandle> {
    const canvasRef: { current: CanvasHandle | null } = { current: null };
    function Host() {
        const canvas = useCanvasDoc('owner', 'mount', 'canvas', SLIDES_STYLE_DEFAULTS);
        const [selectedIds, setSelectedIds] = useState<string[]>([]);
        return createElement(CanvasEditor, {
            ...CANVAS_PROPS,
            viewport: frameId ? 'frame' : 'infinite',
            frameId,
            canvasRef,
            doc: canvas,
            selectedIds,
            setSelectedIds,
        });
    }
    await renderInDocument(
        createElement(MediaResolverProvider, {
            ownerId: 'owner',
            mountId: 'mount',
            mediaFolderId: 'media',
            chatFolderId: null,
            children: createElement(Host),
        }),
    );
    if (!canvasRef.current) throw new Error('no canvas');
    return canvasRef.current;
}

const placed = () =>
    readVectorFromDoc(doc).elements.map((el) => [el.type, Math.round(el.width), Math.round(el.height)]);

// The pages are 1920 px wide: A2 portrait is 2715 tall, a banner 480.
test.each([
    ['a portrait poster', { slideWidth: 1190.55, slideHeight: 1683.78 }, 1536, [1200, 675]],
    ['a flat banner', { slideWidth: 1440, slideHeight: 360 }, 384, [853, 480]],
    ['a drawing', undefined, 400, [640, 400]],
])('a new picture and a new chart fit %s', async (_, page, side, chart) => {
    if (page) {
        updateMetaInDoc(doc, page);
        writeFrameInDoc(doc, { id: 'f1', index: 'a0' });
    }
    const canvas = await renderCanvas(page ? 'f1' : '');
    await act(async () => canvas.insertChart('bar'));
    expect(placed()).toEqual([['chart', ...chart]]);
    await act(async () => canvas.insertFiles([PHOTO]));
    await waitUntil(() => placed().length === 2, 'the picture');
    expect(placed()).toContainEqual(['image', side, side]);
});
