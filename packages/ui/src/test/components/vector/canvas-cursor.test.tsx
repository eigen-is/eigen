// The mouse a canvas sends to the others is where it is on the drawing, also when a pan or zoom moves the drawing under
// a mouse that rests, and nothing once it left.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { Point } from '@workspace/lib/vector';
import { CANVAS_PROPS } from '../../canvas-props';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const Y = await import('yjs');
const { WebsocketProvider } = await import('y-websocket');
const { act, createElement, useEffect, useRef } = await import('react');
const realCollab = await import('@workspace/lib/collab');
const { MediaResolverProvider } = await import('@workspace/lib/drive');
const { VECTOR_STYLE_DEFAULTS } = await import('@workspace/lib/vector');
type UseCollabDocOptions = Parameters<typeof realCollab.useCollabDoc>[0];

const doc = new Y.Doc();
const provider = new WebsocketProvider('ws://localhost:1', 'test', doc, { connect: false });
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
afterAll(() => {
    mock.module('@workspace/lib/collab', () => realCollab);
    provider.destroy();
});

const { CanvasEditor, useCanvasDoc } = await import('../../../components/vector');

let unmount = async () => {};
afterEach(() => unmount());

test('a pan and a zoom under a resting mouse send its new place, and none after it left', async () => {
    const sent: (Point | null)[] = [];
    function Host() {
        const canvas = useCanvasDoc('owner', 'mount', 'drawing', VECTOR_STYLE_DEFAULTS);
        return createElement(CanvasEditor, {
            ...CANVAS_PROPS,
            doc: canvas,
            selectedIds: [],
            setSelectedIds: () => {},
            publishCursor: (scene) => sent.push(scene),
        });
    }
    const rendered = await renderInDocument(
        createElement(MediaResolverProvider, {
            ownerId: 'owner',
            mountId: 'mount',
            mediaFolderId: 'media',
            chatFolderId: null,
            children: createElement(Host),
        }),
    );
    unmount = rendered.unmount;
    const canvas = rendered.container.querySelector('.origin-top-left')?.parentElement;
    const send = (event: Event) => act(async () => void canvas?.dispatchEvent(event));
    // happy-dom's WheelEvent drops the modifier and the pointer's place, which a zoom reads.
    const wheel = (deltaY: number, ctrlKey = false) => {
        const event = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true });
        Object.defineProperties(event, { ctrlKey: { value: ctrlKey }, clientX: { value: 0 }, clientY: { value: 0 } });
        return send(event);
    };

    await wheel(10);
    expect(sent).toEqual([]);
    await wheel(-10);
    await send(new PointerEvent('pointermove', { bubbles: true, clientX: 100, clientY: 60 }));
    await wheel(40);
    await wheel(-10, true);
    expect(sent).toEqual([
        { x: 100, y: 60 },
        { x: 100, y: 100 },
        // Zoomed in by a tenth about the corner of the window, which shows the drawing from 40 down.
        { x: expect.closeTo(100 / 1.1, 6), y: expect.closeTo(40 + 60 / 1.1, 6) },
    ]);

    await send(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body }));
    await wheel(40);
    expect(sent.slice(3)).toEqual([null]);
});
