// A turn or a resize of a shape by its grips, on the real canvas over a real document. It stores only what the gesture
// changed, so a colleague's change of the same shape meanwhile stays, and it is one undo step that takes back only
// yours.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import type { VectorElementPatch } from '@workspace/lib/vector';
import { offlinePresence } from '../../awareness-peers';
import { CANVAS_PROPS } from '../../canvas-props';
import { pointer } from '../../crop-gestures';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const Y = await import('yjs');
const { act, createElement, useEffect, useRef } = await import('react');
const realCollab = { ...(await import('@workspace/lib/collab')) };
const { readVectorFromDoc, VECTOR_STYLE_DEFAULTS, writeElementInDoc } = await import('@workspace/lib/vector');

let doc = new Y.Doc();
let undoManager = new Y.UndoManager(doc.getMap('elements'));
const provider = offlinePresence();
mock.module('@workspace/lib/collab', () => ({
    ...realCollab,
    useCollabDoc: ({ onInit }: Parameters<typeof realCollab.useCollabDoc>[0]) => {
        const docRef = useRef(doc);
        const init = useRef(onInit);
        useEffect(() => init.current?.({ doc, provider, undoManager }), []);
        return { doc, docRef, provider, undoManager, synced: true, loaded: true };
    },
}));
afterAll(() => {
    mock.module('@workspace/lib/collab', () => realCollab);
    provider.destroy();
});

const { CanvasEditor, useCanvasDoc } = await import('../../../components/vector');

const BOX = { x: 10, y: 20, width: 100, height: 60, angle: 0 };
let unmount = async () => {};
beforeEach(async () => {
    doc = new Y.Doc();
    writeElementInDoc(doc, { type: 'rectangle', ...BOX }, 'a0', VECTOR_STYLE_DEFAULTS, 'box');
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
});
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
// What a colleague did in their tab, as it comes in over the wire.
const colleague = (fields: VectorElementPatch) =>
    act(async () => {
        const theirs = new Y.Doc();
        Y.applyUpdate(theirs, Y.encodeStateAsUpdate(doc));
        edit(theirs, fields);
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(theirs, Y.encodeStateVector(doc)), 'colleague');
    });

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
        await colleague(theirs);
        await pointer('pointermove', document, to[0], to[1]);
        await pointer('pointerup', document, to[0], to[1]);

        await recolor('#445566');
        await undo();
        expect([color(), stored()]).toEqual(['#112233', { ...BOX, ...theirs, ...yours }]);
        await undo();
        expect([color(), stored()]).toEqual(['#112233', { ...BOX, ...theirs }]);
    },
);
