// A bar menu leaves the page live, so a press outside it and a key pressed in it reach what lies under it. On the
// canvas that press only closes the menu: with the eraser it would delete the shape under it, with the text tool
// place a box. The keys belong to the menu. Once a menu or a select of the properties panel the mouse opened has closed,
// the keys are the canvas's again.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { CANVAS_PROPS } from '../../canvas-props';
import { installHappyDom } from '../../happy-dom';
import { clickRow } from '../../menu-rows';
import { nextTask, pickOption, pressKeyAtFocus } from '../../pointer-press';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const Y = await import('yjs');
const { WebsocketProvider } = await import('y-websocket');
const { act, createElement, Fragment, useEffect, useRef, useState } = await import('react');
const realCollab = await import('@workspace/lib/collab');
const { MediaResolverProvider } = await import('@workspace/lib/drive');
const { generateNKeysBetween, parsePoints, readVectorFromDoc, VECTOR_STYLE_DEFAULTS, writeElementInDoc } = await import(
    '@workspace/lib/vector'
);
type VectorTool = import('../../../components/vector/hooks/use-tool').VectorTool;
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
afterAll(() => {
    mock.module('@workspace/lib/collab', () => realCollab);
    provider.destroy();
});

const { CanvasEditor, CanvasPropertiesPanel, useCanvasDoc } = await import('../../../components/vector');
const { DropdownMenuItem } = await import('../../../components/dropdown-menu');
const { Menubar } = await import('../../../components/menubar');
const { AppBarMenu } = await import('../../../components/layout/toolbar/app-bar-menu');

beforeEach(() => {
    provider.destroy();
    doc = new Y.Doc();
    provider = new WebsocketProvider('ws://localhost:1', 'test', doc, { connect: false });
    const [key] = generateNKeysBetween(null, null, 1);
    writeElementInDoc(
        doc,
        { type: 'rectangle', x: 0, y: 0, width: 100, height: 100 },
        key,
        VECTOR_STYLE_DEFAULTS,
        'box',
    );
});

let unmount = async () => {};
afterEach(() => unmount());

let container: HTMLElement;

let toolPicks: VectorTool[] = [];
let selection: string[] = [];

async function render(tool: VectorTool, selected: string[] = []) {
    toolPicks = [];
    function Host() {
        const canvas = useCanvasDoc('owner', 'mount', 'drawing', VECTOR_STYLE_DEFAULTS);
        const [selectedIds, setSelectedIds] = useState(selected);
        selection = selectedIds;
        const editor = createElement(CanvasEditor, {
            ...CANVAS_PROPS,
            doc: canvas,
            tool,
            setTool: (picked: VectorTool) => toolPicks.push(picked),
            selectedIds,
            setSelectedIds,
        });
        const panel = createElement(CanvasPropertiesPanel, {
            elements: canvas.elements,
            selectedElements: canvas.elements.filter((el) => selectedIds.includes(el.id)),
            updateElements: canvas.updateElements,
            reorderElements: canvas.reorderElements,
            replaceElement: canvas.replaceElement,
            setSelectedIds,
            undoManager: null,
            aspectLocked: false,
            croppingId: null,
            setCroppingId: () => {},
            onAspectLockChange: () => {},
        });
        return createElement(Fragment, null, editor, panel);
    }
    const rendered = await renderInDocument(
        createElement(
            Fragment,
            null,
            createElement(
                Menubar,
                null,
                createElement(AppBarMenu, { label: 'File', children: createElement(DropdownMenuItem, null, 'Print') }),
            ),
            createElement(MediaResolverProvider, {
                ownerId: 'owner',
                mountId: 'mount',
                mediaFolderId: 'media',
                chatFolderId: null,
                children: createElement(Host),
            }),
        ),
    );
    unmount = rendered.unmount;
    container = rendered.container;
    await act(async () => {});
}

function pointer(type: string, clientX: number, clientY: number) {
    return new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX, clientY });
}

async function openFile() {
    const trigger = [...document.querySelectorAll('button[aria-haspopup="menu"]')].find(
        (button) => button.textContent === 'File',
    );
    await act(async () => {
        trigger?.dispatchEvent(pointer('pointerdown', 0, 0));
    });
    // Radix starts listening for a press outside a new menu a tick after it opens.
    await nextTask();
    expect(document.querySelectorAll('[role="menu"]').length).toBe(1);
}

const surface = () => {
    const canvas = container.querySelector('.origin-top-left')?.parentElement;
    if (!canvas) throw new Error('no canvas');
    return canvas;
};

const touch = (type: string, pointerId: number, clientX: number, clientY: number, target: Element | null = surface()) =>
    act(async () => {
        target?.dispatchEvent(
            new PointerEvent(type, {
                bubbles: true,
                cancelable: true,
                button: 0,
                pointerId,
                pointerType: 'touch',
                clientX,
                clientY,
            }),
        );
    });

// A click on the canvas at 50, 50, inside the box.
async function clickCanvas() {
    for (const type of ['pointerdown', 'pointerup']) {
        await act(async () => surface().dispatchEvent(pointer(type, 50, 50)));
    }
}

const elementIds = () => readVectorFromDoc(doc).elements.map((el) => el.id);

test('a press with the eraser that closes File leaves the shape under it', async () => {
    await render('eraser');
    await openFile();
    await clickCanvas();
    expect(document.querySelectorAll('[role="menu"]').length).toBe(0);
    expect(elementIds()).toEqual(['box']);

    // With the menu closed the next press erases.
    await clickCanvas();
    expect(elementIds()).toEqual([]);
});

test('a press with the text tool that closes File places no text box', async () => {
    await render('text');
    await openFile();
    await clickCanvas();
    expect(document.querySelectorAll('[role="menu"]').length).toBe(0);
    expect(elementIds()).toEqual(['box']);

    // With the menu closed a click places a text box of the default size.
    await clickCanvas();
    expect(elementIds()).toHaveLength(2);
});

// The press that closes the menu is still the first finger of a pinch: the touch handler sees it, so the second
// finger, which lands with the menu gone, makes two and the lift of both places nothing, as a single tap would.
test('a finger that closes File still counts toward a pinch', async () => {
    await render('text');
    await openFile();
    await touch('pointerdown', 1, 50, 50);
    await touch('pointerdown', 2, 60, 50);
    await touch('pointerup', 2, 60, 50);
    await touch('pointerup', 1, 50, 50);
    expect(document.querySelectorAll('[role="menu"]').length).toBe(0);
    expect(elementIds()).toEqual(['box']);
});

const addLine = () => {
    const [key] = generateNKeysBetween(null, null, 1);
    writeElementInDoc(
        doc,
        { type: 'line', x: 200, y: 0, width: 100, height: 100, points: '[[0,0],[100,100]]' },
        key,
        VECTOR_STYLE_DEFAULTS,
        'line',
    );
};
// How the scene is panned and zoomed.
const view = () => container.querySelector<HTMLElement>('.origin-top-left')?.style.transform;

// The menu of the selected element, by a right-click on it. Radix hears a press outside from a tick after it opens.
async function openObjectMenu(clientX: number, clientY: number) {
    const selected = selection;
    await act(async () => {
        surface().dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX, clientY }),
        );
    });
    expect(selection).toEqual(selected);
    await nextTask();
    expect(document.querySelectorAll('[role="menu"]').length).toBe(1);
}

const wheel = () =>
    act(async () => {
        surface().dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 40 }));
    });

// Each grows its element to the left by 50 when it is dragged there.
const HANDLES: [string, string, string][] = [
    ['a grip', 'box', '.eigen-selection-handle'],
    ['a dot', 'line', '.eigen-vertex-handle'],
];
const pressHandle = (handle: string) =>
    act(async () => container.querySelector(handle)?.dispatchEvent(pointer('pointerdown', 0, 0)));

// The menu keeps the focus and every press on the page but one on a handle, which takes presses of its own.
test.each(HANDLES)('a press on %s closes an open context menu and drags the handle', async (_, selected, handle) => {
    addLine();
    await render('select', [selected]);
    const element = () => readVectorFromDoc(doc).elements.find((el) => el.id === selected);
    const { x, width } = element() ?? { x: 0, width: 0 };
    await openObjectMenu(x + 50, 50);
    await pressHandle(handle);
    expect(document.querySelectorAll('[role="menu"]').length).toBe(0);
    await act(async () => document.dispatchEvent(pointer('pointermove', x - 50, 0)));
    await act(async () => document.dispatchEvent(pointer('pointerup', x - 50, 0)));
    expect(element()).toMatchObject({ x: x - 50, width: width + 50 });
});

test.each(HANDLES)('the canvas pans again once a peer deletes what %s is dragged of', async (_, selected, handle) => {
    addLine();
    await render('select', [selected]);
    await pressHandle(handle);
    const before = view();
    await wheel();
    expect(view()).toBe(before);
    await act(async () => void doc.getMap('elements').delete(selected));
    await wheel();
    expect(view()).not.toBe(before);
});

test.each([
    ['Escape', () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })],
    ['a cancelled pointer', () => pointer('pointercancel', 0, 0)],
])('%s puts a resize back at once, and the canvas pans again', async (_, cancel) => {
    await render('select', ['box']);
    const ring = () => container.querySelector<HTMLElement>('.eigen-selection-ring')?.style.left;
    await pressHandle('.eigen-selection-handle');
    await act(async () => document.dispatchEvent(pointer('pointermove', -50, 0)));
    expect(ring()).toBe('-50px');
    await act(async () => document.dispatchEvent(cancel()));
    expect(ring()).toBe('0px');
    const before = view();
    await wheel();
    expect(view()).not.toBe(before);
    await act(async () => document.dispatchEvent(pointer('pointerup', -50, 0)));
    expect(readVectorFromDoc(doc).elements[0]).toMatchObject({ x: 0, width: 100 });
    expect(selection).toEqual(['box']);
});

test.each(HANDLES)(
    'a finger that drags %s is no first finger of a pinch, and keeps the selection',
    async (_, selected, handle) => {
        addLine();
        await render('select', [selected]);
        const target = container.querySelector(handle);
        const before = view();
        await touch('pointerdown', 1, 300, 300, target);
        await touch('pointerdown', 2, 100, 100);
        await touch('pointermove', 2, 0, 0);
        expect(view()).toBe(before);
        await touch('pointerup', 2, 0, 0);
        await touch('pointerup', 1, 300, 300, target);
        expect(selection).toEqual([selected]);
    },
);

// Keys pressed in an open menu belong to the menu. They must not nudge, delete or deselect the shape behind it,
// or switch the tool.
test('keys pressed in an open File menu leave the selected shape and the tool alone', async () => {
    await render('select', ['box']);
    await openFile();
    const focused = document.activeElement ?? document.body;
    for (const key of ['ArrowRight', 'ArrowDown', 'Delete', 'Backspace', 'r', 'Escape']) {
        await act(async () => {
            focused.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        });
    }
    expect(readVectorFromDoc(doc).elements.map(({ id, x, y }) => ({ id, x, y }))).toEqual([{ id: 'box', x: 0, y: 0 }]);
    expect(toolPicks).toEqual([]);
    expect(selection).toEqual(['box']);
});

// A selected point of a line takes Delete before the canvas's own keys do.
test('Delete in an open File menu leaves the selected point of a line alone', async () => {
    const [key] = generateNKeysBetween(null, null, 1);
    const points = '[[0,0],[100,0],[100,100]]';
    writeElementInDoc(
        doc,
        { type: 'line', x: 200, y: 0, width: 100, height: 100, points },
        key,
        VECTOR_STYLE_DEFAULTS,
        'line',
    );
    const pointCount = () => {
        const line = readVectorFromDoc(doc).elements.find((el) => el.type === 'line');
        return line?.type === 'line' && parsePoints(line.points).length;
    };
    await render('select', ['line']);
    const vertex = container.querySelectorAll('.eigen-vertex-handle')[1];
    for (const type of ['pointerdown', 'pointerup']) {
        await act(async () => vertex?.dispatchEvent(pointer(type, 300, 0)));
    }
    await openFile();
    await pressKeyAtFocus('Delete');
    expect(pointCount()).toBe(3);

    // With the menu closed Delete takes the point.
    await clickRow('Print');
    await nextTask();
    await pressKeyAtFocus('Delete');
    expect(pointCount()).toBe(2);
});

// Any key the canvas hears after the pick counts once: the tool changes and the closed select takes no letter. The Style
// row's options include Dashed, which a d typed on the focused select would pick.
test('after a mouse pick in the properties panel the tool keys and the arrows work, and change no style', async () => {
    await render('select', ['box']);
    const style = document.querySelector<HTMLElement>('[role="combobox"][aria-label="Stroke: Style"]');
    if (!style) throw new Error('no stroke style');
    await pickOption(style, 'Dotted');
    const box = () => readVectorFromDoc(doc).elements[0];
    expect(box().strokeStyle).toBe('dotted');
    await pressKeyAtFocus('v');
    await pressKeyAtFocus('d');
    await pressKeyAtFocus('ArrowRight');
    expect(toolPicks).toEqual(['select', 'diamond']);
    expect(box()).toMatchObject({ strokeStyle: 'dotted', x: 1 });
});

test('after a mouse pick in a bar menu the tool keys and the arrows work', async () => {
    await render('select', ['box']);
    await openFile();
    await clickRow('Print');
    await nextTask();
    await pressKeyAtFocus('v');
    await pressKeyAtFocus('ArrowRight');
    expect(toolPicks).toEqual(['select']);
    expect(readVectorFromDoc(doc).elements[0].x).toBe(1);
});
