// The scene a canvas holds in React state follows the Y.Doc change by change, and an edit leaves the objects of the
// other elements alone, so a slide's thumbnail and a layer the edit didn't touch are not drawn again.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { installHappyDom } from '../../../happy-dom';
import { renderInDocument } from '../../../render-in-document';

installHappyDom();

const Y = await import('yjs');
const { act, createElement, useEffect, useRef } = await import('react');
const realCollab = { ...(await import('@workspace/lib/collab')) };
const { readVectorFromDoc, VECTOR_STYLE_DEFAULTS } = await import('@workspace/lib/vector');
type UseCollabDocOptions = Parameters<typeof realCollab.useCollabDoc>[0];

let doc = new Y.Doc();
mock.module('@workspace/lib/collab', () => ({
    ...realCollab,
    useCollabDoc: (options: UseCollabDocOptions) => {
        const docRef = useRef(doc);
        const onInit = useRef(options.onInit);
        useEffect(() => onInit.current?.({ doc, provider: null, undoManager: null }), []);
        return { doc, docRef, provider: null, undoManager: null };
    },
}));
afterAll(() => {
    mock.module('@workspace/lib/collab', () => realCollab);
});

const { useCanvasDoc } = await import('../../../../components/vector/hooks/use-canvas-doc');

let canvas: ReturnType<typeof useCanvasDoc>;
function Harness() {
    canvas = useCanvasDoc('owner', 'default', 'deck', VECTOR_STYLE_DEFAULTS);
    return null;
}

let unmount = async () => {};
beforeEach(async () => {
    doc = new Y.Doc();
    ({ unmount } = await renderInDocument(createElement(Harness)));
});
afterEach(() => unmount());

const scene = () => ({ elements: canvas.elements, frames: canvas.frames, meta: canvas.meta });
const element = (id: string) => canvas.elements.find((el) => el.id === id);

async function addTwoSlides() {
    return await act(async () => {
        const first = canvas.addFrame(null) ?? '';
        const second = canvas.addFrame(first) ?? '';
        const [typed, still] = canvas.addElements([
            { type: 'rectangle', frameId: first },
            { type: 'rectangle', frameId: second },
        ]);
        return { second, typed, still };
    });
}

test('an edit gives the edited element a new object and keeps the others', async () => {
    const { typed, still } = await addTwoSlides();
    const [typedBefore, stillBefore] = [element(typed), element(still)];
    await act(async () => canvas.updateElement(typed, { html: '<p>a</p>' }));
    expect(scene()).toEqual(readVectorFromDoc(doc));
    expect(element(typed)).not.toBe(typedBefore);
    expect(element(still)).toBe(stillBefore);
});

test('two changes before one render both reach the screen', async () => {
    const { typed, still } = await addTwoSlides();
    await act(async () => {
        canvas.updateElement(typed, { x: 40 });
        canvas.updateElement(still, { x: 80 });
        canvas.deleteElements([typed]);
        canvas.updateElement(still, { y: 90 });
    });
    expect(scene()).toEqual(readVectorFromDoc(doc));
    expect(canvas.elements).toMatchObject([{ id: still, x: 80, y: 90 }]);
});

test('an edit and the delete of its slide in one change move the element to the slide that is left', async () => {
    const { second, still } = await addTwoSlides();
    await act(async () =>
        doc.transact(() => {
            canvas.updateElement(still, { x: 80 });
            doc.getMap('frames').delete(second);
        }),
    );
    expect(scene()).toEqual(readVectorFromDoc(doc));
    expect(element(still)).toMatchObject({ x: 80, frameId: canvas.frames[0].id });
});
