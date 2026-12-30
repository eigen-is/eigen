// A move, a turn or a resize of a shape, on the real canvas over a real document. A grip works from its first pixel, and
// a move starts after 5 px on screen, so a shaky click writes nothing. A turn or a resize stores only what it changed, so
// a colleague's change of the same shape meanwhile stays, and it is one undo step that takes back only yours.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import type { NewVectorElement, VectorElementPatch } from '@workspace/lib/vector';
import { offlinePresence } from '../../awareness-peers';
import { CANVAS_PROPS } from '../../canvas-props';
import { colleague, loadedCollabDoc } from '../../collab-doc';
import { drag, pointer } from '../../crop-gestures';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const Y = await import('yjs');
const { act, createElement } = await import('react');
const realCollab = { ...(await import('@workspace/lib/collab')) };
const { readVectorFromDoc, VECTOR_STYLE_DEFAULTS, writeElementInDoc } = await import('@workspace/lib/vector');

let doc = new Y.Doc();
let undoManager = new Y.UndoManager(doc.getMap('elements'));
const provider = offlinePresence();
const useCollabDoc = await loadedCollabDoc(() => ({ doc, provider, undoManager }));
mock.module('@workspace/lib/collab', () => ({ ...realCollab, useCollabDoc }));
afterAll(() => {
    mock.module('@workspace/lib/collab', () => realCollab);
    provider.destroy();
});

const { CanvasEditor, useCanvasDoc } = await import('../../../components/vector');

const BOX = { x: 10, y: 20, width: 100, height: 60, angle: 0 };
let unmount = async () => {};
async function open(element: NewVectorElement) {
    doc = new Y.Doc();
    writeElementInDoc(doc, element, 'a0', VECTOR_STYLE_DEFAULTS, 'box');
    // It merges every edit nothing seals off, however fast the run.
    undoManager = new Y.UndoManager(doc.getMap('elements'), { captureTimeout: Number.POSITIVE_INFINITY });
    function Host() {
        const canvas = useCanvasDoc('owner', 'mount', 'drawing', VECTOR_STYLE_DEFAULTS);
        return createElement(CanvasEditor, {
            ...CANVAS_PROPS,
            doc: canvas,
            selectedIds: ['box'],
            setSelectedIds: () => {},
        });
    }
    ({ unmount } = await renderInDocument(createElement(Host)));
}
beforeEach(() => open({ type: 'rectangle', ...BOX }));
afterEach(() => unmount());

const stored = () => {
    const box = readVectorFromDoc(doc).elements.find(({ id }) => id === 'box');
    return box && { x: box.x, y: box.y, width: box.width, height: box.height, angle: box.angle };
};
const edit = (to: InstanceType<typeof Y.Doc>, fields: VectorElementPatch) => {
    const box = to.getMap('elements').get('box');
    if (!(box instanceof Y.Map)) throw new Error('no box');
    to.transact(() => {
        for (const [field, value] of Object.entries(fields)) box.set(field, value);
    });
};
const recolor = (strokeColor: string) => act(async () => edit(doc, { strokeColor }));
const color = () => readVectorFromDoc(doc).elements[0].strokeColor;
const undo = () => act(async () => void undoManager.undo());

const grips = () => [...document.querySelectorAll('.eigen-selection-handle')];
// happy-dom lays nothing out, so the ring's middle, which a turn goes around, is the page's corner.
const GESTURES = {
    'a quarter turn': { grip: () => document.querySelector('.cursor-grab'), from: [0, -50], to: [50, 0] },
    'a resize at the right edge': { grip: () => grips()[7], from: [0, 0], to: [40, 0] },
    'a resize at the top left corner': { grip: () => grips()[0], from: [0, 0], to: [-5, -10] },
} as const;

test.each([
    ['a quarter turn', 'moves', { x: 300, y: 400 }, { angle: 90 }],
    ['a quarter turn', 'resizes', { width: 250, height: 30 }, { angle: 90 }],
    ['a resize at the right edge', 'moves', { x: 300, y: 400 }, { width: 140 }],
    ['a resize at the right edge', 'turns', { angle: 30 }, { width: 140 }],
    ['a resize at the top left corner', 'turns', { angle: 30 }, { x: 5, y: 10, width: 105, height: 70 }],
] as const)(
    '%s of a shape a colleague %s meanwhile keeps both, and undo takes back yours',
    async (name, _, theirs, yours) => {
        const { grip, from, to } = GESTURES[name];
        // An edit of your own before the gesture and one after it, which its undo step must not hold.
        await recolor('#112233');
        await pointer('pointerdown', grip(), from[0], from[1]);
        await pointer('pointermove', document, to[0] / 2, to[1] / 2);
        const tab = colleague(doc);
        edit(tab.theirs, theirs);
        await tab.arrive();
        await pointer('pointermove', document, to[0], to[1]);
        await pointer('pointerup', document, to[0], to[1]);

        await recolor('#445566');
        await undo();
        expect([color(), stored()]).toEqual(['#112233', { ...BOX, ...theirs, ...yours }]);
        await undo();
        expect([color(), stored()]).toEqual(['#112233', { ...BOX, ...theirs }]);
    },
);

test('a resize of a line stretches its points with its box', async () => {
    await unmount();
    await open({ type: 'line', ...BOX, points: '[[0,0],[50,60],[100,0]]' });
    await pointer('pointerdown', grips()[7]);
    await pointer('pointermove', document, 100, 0);
    await pointer('pointerup', document, 100, 0);
    expect(stored()).toEqual({ ...BOX, width: 200 });
    expect(readVectorFromDoc(doc).elements[0]).toMatchObject({ points: '[[0,0],[100,60],[200,0]]' });
});

test('a grip dragged 1 px resizes by 1 px', async () => {
    await drag(grips()[7], 1, 0);
    expect(stored()).toEqual({ ...BOX, width: 101 });
});

const canvas = () => document.querySelector('.origin-top-left')?.parentElement;
// Presses the box at 60, 50 and lets go after the pointer was at each `x`.
async function moveBox(xs: number[], init: PointerEventInit = {}) {
    await pointer('pointerdown', canvas(), 60, 50, init);
    for (const x of xs) await pointer('pointermove', canvas(), x, 50, init);
    await pointer('pointerup', canvas(), xs.at(-1), 50, init);
}
const boxes = () => readVectorFromDoc(doc).elements.length;

test.each([
    ['a press', {}],
    ['a press with Alt, which duplicates,', { altKey: true }],
])('%s that shakes 3 px writes nothing and leaves no undo step', async (_, init) => {
    await moveBox([62, 63], init);
    expect([boxes(), stored(), undoManager.undoStack.length]).toEqual([1, BOX, 0]);
    await moveBox([80], init);
    expect(undoManager.undoStack.length).toBe(1);
});

test('a move past 5 px that comes back lands 1 px from where it was', async () => {
    await moveBox([66, 61]);
    expect(stored()).toEqual({ ...BOX, x: 11 });
});

test('the 5 px are the screen’s, on a canvas zoomed in or out', async () => {
    // happy-dom's WheelEvent drops the modifier and the pointer's place, which a zoom reads.
    const zoom = (deltaY: number) => {
        const event = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true });
        Object.defineProperties(event, { ctrlKey: { value: true }, clientX: { value: 0 }, clientY: { value: 0 } });
        return act(async () => void canvas()?.dispatchEvent(event));
    };
    // Each step is a tenth of the drawing's own size.
    for (let i = 0; i < 4; i++) await zoom(-10);
    await moveBox([66]);
    expect(stored()?.x).toBeCloseTo(BOX.x + 6 / 1.4, 6);
    await undo();
    for (let i = 0; i < 8; i++) await zoom(10);
    await moveBox([64]);
    expect(stored()).toEqual(BOX);
});
