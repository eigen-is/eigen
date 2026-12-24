// Crop, Flip and Reset image on canvas pictures, from the right-click menu and the panel's Image section, over a real
// doc: one picture, several, a selection with something else in it, and each command one undo step. Crop mode's ways in
// and out, its drags and its arrow keys are here too. Reset, and a crop of a fitted picture, wait for the picture's size.
import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { cropHandle, cropOverlay, drag, loadPictures, pointer, zoomGrip } from '../../../crop-gestures';
import { installHappyDom } from '../../../happy-dom';
import { clickRow, menuRows } from '../../../menu-rows';
import { renderInDocument } from '../../../render-in-document';

installHappyDom();

const Y = await import('yjs');
const { WebsocketProvider } = await import('y-websocket');
const { act, createElement, Fragment, useEffect, useRef, useState } = await import('react');
const realCollab = await import('@workspace/lib/collab');
const { MediaResolverProvider } = await import('@workspace/lib/drive');
const { generateNKeysBetween, readVectorFromDoc, VECTOR_STYLE_DEFAULTS, writeElementInDoc } = await import(
    '@workspace/lib/vector'
);
const { drivePath } = await import('../../../drive-path');
type VectorTool = import('../../../../components/vector').VectorTool;
type NewVectorElement = import('@workspace/lib/vector').NewVectorElement;
type UseCollabDocOptions = Parameters<typeof realCollab.useCollabDoc>[0];

let doc = new Y.Doc();
let undoManager = new Y.UndoManager(doc.getMap('elements'));
let provider = new WebsocketProvider('ws://localhost:1', 'test', doc, { connect: false });
// The canvas reads the test's doc, with no server behind it.
mock.module('@workspace/lib/collab', () => ({
    ...realCollab,
    useCollabDoc: (options: UseCollabDocOptions) => {
        const docRef = useRef(doc);
        const onInit = useRef(options.onInit);
        useEffect(() => onInit.current?.({ doc, provider, undoManager }), []);
        return {
            doc,
            docRef,
            provider,
            undoManager,
            synced: true,
            offline: false,
            loaded: true,
            storageUnavailable: false,
            storageGone: false,
            unsyncedEdits: false,
        };
    },
}));

const { CanvasEditor, CanvasPropertiesPanel, useCanvasDoc } = await import('../../../../components/vector');

const FILES = ['wide', 'tall', 'slow', 'broken'].map((id) =>
    drivePath({ id, name: `${id}.png`, mimeType: 'image/png', parentId: 'media' }),
);
spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(async () => Response.json(FILES), { preconnect: fetch.preconnect }),
);

// `slow` arrives when the test says so, and `broken` fails.
const SIZES: Record<string, [number, number]> = { wide: [400, 100], tall: [100, 200], slow: [300, 100] };
let slow = Promise.withResolvers<void>();
loadPictures(async (url) => {
    const id = Object.keys(SIZES).find((name) => url.includes(name));
    if (!id) return null;
    if (id === 'slow') await slow.promise;
    const [width, height] = SIZES[id];
    return { width, height };
});
afterAll(() => {
    mock.module('@workspace/lib/collab', () => realCollab);
    provider.destroy();
});

const CROP = '0.25 0 0.25 0';
const box = { y: 0, width: 200, height: 160 };
const ELEMENTS: (NewVectorElement & { id: string })[] = [
    { id: 'wide', type: 'image', x: 0, ...box, mediaName: 'wide.png', crop: CROP, objectFit: 'fill', angle: 30 },
    { id: 'tall', type: 'image', x: 300, ...box, mediaName: 'tall.png', crop: CROP, objectFit: 'fill', flipV: true },
    { id: 'whole', type: 'image', x: 600, ...box, mediaName: 'wide.png' },
    { id: 'slow', type: 'image', x: 900, ...box, mediaName: 'slow.png', crop: CROP, objectFit: 'fill' },
    { id: 'broken', type: 'image', x: 1200, ...box, mediaName: 'broken.png', crop: CROP, objectFit: 'fill' },
    { id: 'gone', type: 'image', x: 1500, ...box, mediaName: 'gone.png', crop: CROP, objectFit: 'fill' },
    { id: 'shape', type: 'rectangle', x: 1800, ...box },
    { id: 'fits', type: 'image', x: 2100, ...box, y: 55, height: 50, mediaName: 'wide.png' },
];

beforeEach(() => {
    slow = Promise.withResolvers();
    provider.destroy();
    doc = new Y.Doc();
    provider = new WebsocketProvider('ws://localhost:1', 'test', doc, { connect: false });
    const keys = generateNKeysBetween(null, null, ELEMENTS.length);
    for (const [i, { id, ...partial }] of ELEMENTS.entries()) {
        writeElementInDoc(doc, partial, keys[i], VECTOR_STYLE_DEFAULTS, id);
    }
    undoManager = new Y.UndoManager(doc.getMap('elements'));
});

let unmount = async () => {};
afterEach(() => unmount());

let container: HTMLElement;
let setSelection = (_ids: string[]) => {};
let pickTool = (_tool: VectorTool) => {};
let pickedTool: VectorTool = 'select';
let allowEdit = (_canEdit: boolean) => {};

async function select(ids: string[], mayEdit = true) {
    function Host() {
        const [canEdit, setCanEdit] = useState(mayEdit);
        allowEdit = setCanEdit;
        const canvas = useCanvasDoc('owner', 'mount', 'drawing', VECTOR_STYLE_DEFAULTS);
        const [selectedIds, setSelectedIds] = useState(ids);
        const [croppingId, setCroppingId] = useState<string | null>(null);
        const [tool, setTool] = useState<VectorTool>('select');
        setSelection = setSelectedIds;
        pickTool = setTool;
        pickedTool = tool;
        return createElement(
            Fragment,
            null,
            createElement(CanvasEditor, {
                onCommentHover: () => {},
                doc: canvas,
                viewport: 'infinite',
                styleDefaults: VECTOR_STYLE_DEFAULTS,
                tool,
                setTool,
                toolLocked: false,
                setToolLocked: () => {},
                canEdit,
                ownerId: 'owner',
                mountId: 'mount',
                fileName: 'Plan',
                selectedIds,
                setSelectedIds,
                toggle: () => {},
                aspectLocked: false,
                croppingId,
                setCroppingId,
                publishCursor: () => {},
                canvasRef: { current: null },
                onTextEditingChange: () => {},
            }),
            canEdit &&
                createElement(CanvasPropertiesPanel, {
                    elements: canvas.elements,
                    selectedElements: canvas.elements.filter((el) => selectedIds.includes(el.id)),
                    updateElements: canvas.updateElements,
                    reorderElements: canvas.reorderElements,
                    replaceElement: canvas.replaceElement,
                    setSelectedIds,
                    undoManager,
                    aspectLocked: false,
                    croppingId,
                    setCroppingId,
                    onAspectLockChange: () => {},
                }),
        );
    }
    ({ container, unmount } = await renderInDocument(
        createElement(MediaResolverProvider, {
            ownerId: 'owner',
            mountId: 'mount',
            mediaFolderId: 'media',
            chatFolderId: null,
            children: createElement(Host),
        }),
    ));
    await act(async () => {});
}

async function rightClick(id: string) {
    const at = ELEMENTS.find((el) => el.id === id);
    const scene = container.querySelector('.origin-top-left');
    await act(async () => {
        scene?.dispatchEvent(
            new MouseEvent('contextmenu', {
                bubbles: true,
                cancelable: true,
                clientX: (at?.x ?? 0) + 100,
                clientY: 80,
            }),
        );
    });
}

const field = (id: string) => {
    const el = readVectorFromDoc(doc).elements.find((entry) => entry.id === id);
    if (el?.type !== 'image') throw new Error(`${id} is no picture`);
    const { x, y, width, height, angle, crop, flipH, flipV } = el;
    return { x, y, width, height, angle, crop, flipH, flipV };
};
const centre = ({ x, y, width, height }: ReturnType<typeof field>) => [x + width / 2, y + height / 2];
// An edit right before a command, which the undo manager would merge with it if the command weren't sealed.
const editBefore = () =>
    act(async () => {
        const shape = doc.getMap('elements').get('shape');
        if (shape instanceof Y.Map) shape.set('x', 1810);
    });
const resetRow = () =>
    [...document.querySelectorAll('[role="menuitem"]')].find((row) => row.textContent?.trim() === 'Reset image');
const panelButton = (name: string) =>
    [...container.querySelectorAll('button')].find(
        (button) => (button.getAttribute('aria-label') ?? button.textContent?.trim()) === name,
    );

// Both doors to a command. The menu opens on the first selected picture.
const DOORS = [
    {
        door: 'the menu',
        run: async (ids: string[], label: string) => {
            await rightClick(ids[0]);
            await clickRow(label);
        },
        resetDisabled: async (ids: string[]) => {
            await rightClick(ids[0]);
            return resetRow()?.hasAttribute('data-disabled');
        },
    },
    {
        door: 'the panel',
        run: async (_: string[], label: string) => {
            const button = panelButton(label);
            if (!button) throw new Error(`no ${label} button`);
            await act(async () => button.click());
        },
        resetDisabled: async () => panelButton('Reset image')?.disabled,
    },
];

describe.each(DOORS)('from $door', ({ run, resetDisabled }) => {
    test('Flip horizontally mirrors a turned picture as it is seen and leaves its box and crop', async () => {
        const before = field('wide');
        await select(['wide']);
        await run(['wide'], 'Flip horizontally');
        expect(field('wide')).toEqual({ ...before, flipH: true, angle: 330 });
    });

    test('Flip vertically flips each of several pictures in its place, in one undo step', async () => {
        const before = [field('wide'), field('tall')];
        await select(['wide', 'tall']);
        await editBefore();
        await run(['wide', 'tall'], 'Flip vertically');
        expect([field('wide'), field('tall')]).toEqual([
            { ...before[0], flipV: true, angle: 330 },
            { ...before[1], flipV: false },
        ]);
        expect(undoManager.undoStack).toHaveLength(2);
        await act(async () => undoManager.undo());
        expect([field('wide'), field('tall')]).toEqual(before);
    });

    test('Reset image shows each picture whole at its own ratio about its middle, in one undo step', async () => {
        const ids = ['wide', 'tall', 'whole', 'fits'];
        const before = ids.map(field);
        await select(ids);
        await editBefore();
        await run(ids, 'Reset image');
        expect(ids.map(field)).toEqual([
            { ...before[0], crop: '', height: 50, y: 55 },
            { ...before[1], crop: '', height: 400, y: -120 },
            { ...before[2], height: 50, y: 55 },
            before[3],
        ]);
        expect([field('wide'), field('tall')].map(centre)).toEqual(before.slice(0, 2).map(centre));
        expect(undoManager.undoStack).toHaveLength(2);
        await act(async () => undoManager.undo());
        expect(ids.map(field)).toEqual(before);
    });

    test.each([
        ['is off for a whole picture at its own ratio', ['fits'], true],
        ['is on for a whole picture in a box of another ratio', ['whole'], false],
        ['is on for a picture with a crop', ['wide'], false],
        ['is off for a picture whose file fails to load', ['broken'], true],
        ['is off for a picture whose file is gone', ['gone'], true],
        ['is off when the size of one of the pictures is not known', ['wide', 'gone'], true],
    ])('Reset image %s', async (_, ids, disabled) => {
        await select(ids);
        expect(await resetDisabled(ids)).toBe(disabled);
    });

    test('Reset image waits for a picture that still loads', async () => {
        await select(['slow']);
        expect(await resetDisabled(['slow'])).toBe(true);
    });
});

test('Reset image comes on once the picture has loaded', async () => {
    await select(['slow']);
    await act(async () => slow.resolve());
    expect(panelButton('Reset image')?.disabled).toBe(false);
});

const IMAGE_ROWS = ['Crop image', 'Flip horizontally', 'Flip vertically', 'Reset image'];

test('the menu has the picture rows as one group before Order', async () => {
    await select(['wide', 'tall']);
    await rightClick('wide');
    const rows = menuRows();
    expect(rows.slice(rows.indexOf('Duplicate'), rows.indexOf('Order') + 1)).toEqual([
        'Duplicate',
        '—',
        ...IMAGE_ROWS,
        '—',
        'Order',
    ]);
});

test('a selection with something else in it has no picture rows, in the menu or the panel', async () => {
    await select(['wide', 'shape']);
    await rightClick('wide');
    expect(menuRows().filter((row) => row && IMAGE_ROWS.includes(row))).toEqual([]);
    expect(IMAGE_ROWS.filter((name) => panelButton(name))).toEqual([]);
});

test("a viewer's menu has no picture rows", async () => {
    await select([], false);
    await rightClick('wide');
    expect(menuRows()).toEqual(['Download original image']);
});

const press = (key: string, init: KeyboardEventInit = {}) =>
    act(async () => {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    });
// A mouse press and release on the canvas. The browser counts the clicks of a double-click in `detail`.
const scene = () => container.querySelector('.origin-top-left');
async function click(clientX: number, clientY: number, detail = 1) {
    await pointer('pointerdown', scene(), clientX, clientY);
    await act(async () => {
        const init = { bubbles: true, clientX, clientY, detail };
        scene()?.dispatchEvent(new MouseEvent('mousedown', init));
    });
    await pointer('pointerup', scene(), clientX, clientY);
}
const doubleClick = (id: string) =>
    act(async () => {
        const at = ELEMENTS.find((el) => el.id === id);
        container
            .querySelector('.origin-top-left')
            ?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: (at?.x ?? 0) + 100, clientY: 80 }));
    });
const stored = (id: string) => {
    const el = readVectorFromDoc(doc).elements.find((entry) => entry.id === id);
    if (el?.type !== 'image') throw new Error(`${id} is no picture`);
    const { x, y, width, height, crop, objectFit } = el;
    return { x, y, width, height, crop, objectFit };
};
const change = (id: string, fields: Record<string, unknown>) =>
    act(async () =>
        doc.transact(() => {
            const el = doc.getMap('elements').get(id);
            if (el instanceof Y.Map) for (const [key, value] of Object.entries(fields)) el.set(key, value);
        }, 'peer'),
    );

const WAYS_IN: [string, () => Promise<unknown>][] = [
    ['a double-click', () => doubleClick('whole')],
    ['Enter', () => press('Enter')],
    [
        'the right-click menu',
        async () => {
            await rightClick('whole');
            await clickRow('Crop image');
        },
    ],
    ['the panel', async () => act(async () => panelButton('Crop image')?.click())],
];
const WAYS_OUT: [string, () => Promise<unknown>][] = [
    ['Enter', () => press('Enter')],
    ['a press outside the picture', () => click(5, 900)],
    ['another selection', () => act(async () => setSelection(['wide']))],
    ['another tool', () => act(async () => pickTool('rectangle'))],
    ['the panel', async () => act(async () => panelButton('Crop image')?.click())],
];

describe('crop mode', () => {
    test.each(WAYS_IN)('opens with %s and writes nothing', async (_, open) => {
        const before = stored('whole');
        await select(['whole']);
        await open();
        expect(cropOverlay()).not.toBeNull();
        expect(panelButton('Crop image')?.getAttribute('aria-pressed')).toBe('true');
        await press('Escape');
        expect(cropOverlay()).toBeNull();
        expect(stored('whole')).toEqual(before);
        expect(undoManager.undoStack).toHaveLength(0);
    });

    test.each(WAYS_OUT)('closes with %s', async (_, close) => {
        await select(['whole']);
        await doubleClick('whole');
        expect(cropOverlay()).not.toBeNull();
        await close();
        expect(cropOverlay()).toBeNull();
        expect(undoManager.undoStack).toHaveLength(0);
    });

    test('Escape closes it before it deselects', async () => {
        await select(['wide']);
        await doubleClick('wide');
        await press('Escape');
        expect(panelButton('Crop image')).toBeDefined();
        await press('Escape');
        expect(panelButton('Crop image')).toBeUndefined();
    });

    test.each([
        ['two pictures', ['wide', 'tall'], true],
        ['a picture whose file is gone', ['gone'], true],
        ['a fitted picture whose size is still loading', ['fitted-slow'], true],
        ['a cropped picture whose size is still loading', ['slow'], false],
    ])('the button for %s', async (_, ids, disabled) => {
        if (ids[0] === 'fitted-slow') await change('slow', { crop: '', objectFit: 'contain' });
        await select(ids.map((id) => (id === 'fitted-slow' ? 'slow' : id)));
        expect(panelButton('Crop image')?.disabled).toBe(disabled);
    });

    test('a double-click on a fitted picture opens it, and presses its button, once its size is known', async () => {
        await change('slow', { crop: '', objectFit: 'contain' });
        await select(['slow']);
        await doubleClick('slow');
        expect(cropOverlay()).toBeNull();
        expect(panelButton('Crop image')?.getAttribute('aria-pressed')).toBe('false');
        await act(async () => slow.resolve());
        expect(cropOverlay()).not.toBeNull();
        expect(panelButton('Crop image')?.getAttribute('aria-pressed')).toBe('true');
    });

    test('a picture whose file is gone does not open, nor does one a viewer double-clicks', async () => {
        await select(['gone']);
        await doubleClick('gone');
        expect(cropOverlay()).toBeNull();
        await unmount();
        await select([], false);
        await doubleClick('wide');
        expect(cropOverlay()).toBeNull();
    });

    // The whole picture is 400 × 160 around its 200 × 160 frame. It is flipped vertically.
    test('each drop is one write and one undo step, and undo stays in crop mode', async () => {
        const before = stored('tall');
        await select(['tall']);
        await doubleClick('tall');
        await drag(cropHandle('e'), 60, 0);
        expect(stored('tall')).toEqual({ ...before, width: 260, crop: '0.25 0 0.1 0' });
        await drag(cropOverlay(), 40, 0);
        expect(stored('tall')).toEqual({ ...before, width: 260, crop: '0.15 0 0.2 0' });
        expect(undoManager.undoStack).toHaveLength(2);
        await act(async () => undoManager.undo());
        expect(stored('tall')).toEqual({ ...before, width: 260, crop: '0.25 0 0.1 0' });
        await act(async () => undoManager.undo());
        expect(stored('tall')).toEqual(before);
        expect(cropOverlay()).not.toBeNull();
    });

    // The picture grows from its top left to 500 × 200, so its right and lower side are cut off as seen.
    test('a zoom writes the crop alone, once, in one undo step', async () => {
        const before = stored('tall');
        await select(['tall']);
        await doubleClick('tall');
        await drag(zoomGrip('se'), 100, 0);
        expect(stored('tall')).toEqual({ ...before, crop: '0.2 0.2 0.4 0' });
        expect(undoManager.undoStack).toHaveLength(1);
        await act(async () => undoManager.undo());
        expect(stored('tall')).toEqual(before);
        expect(cropOverlay()).not.toBeNull();
    });

    test('a handle dragged to the edge of the picture snaps, and a whole picture stores no crop', async () => {
        await select(['tall']);
        await doubleClick('tall');
        await drag(cropHandle('w'), -96, 0);
        await drag(cropHandle('e'), 104, 0);
        expect(stored('tall')).toEqual({ x: 200, y: 0, width: 400, height: 160, crop: '', objectFit: 'fill' });
    });

    test('Shift on a corner keeps the shape of the frame', async () => {
        await select(['tall']);
        await doubleClick('tall');
        await pointer('pointerdown', cropHandle('se'), 0, 0);
        await act(async () => {
            const at = { pointerId: 1, clientX: -50, clientY: 0, shiftKey: true };
            document.dispatchEvent(new PointerEvent('pointermove', at));
            document.dispatchEvent(new PointerEvent('pointerup', at));
        });
        expect(stored('tall')).toMatchObject({ width: 150, height: 120 });
    });

    // 400 × 100 in a 200 × 160 box: drawn 200 × 50, so 55 is empty above and below.
    test('the first change of a fitted picture starts from how it is drawn', async () => {
        await select(['whole']);
        await doubleClick('whole');
        await drag(cropHandle('s'), 0, -55);
        expect(stored('whole')).toEqual({
            x: 600,
            y: 0,
            width: 200,
            height: 105,
            crop: '0 -1.1 0 0',
            objectFit: 'fill',
        });
        await act(async () => undoManager.undo());
        expect(stored('whole')).toMatchObject({ height: 160, crop: '', objectFit: 'contain' });
    });

    test('a drag of a fitted picture that snaps back writes nothing', async () => {
        await select(['whole']);
        await doubleClick('whole');
        await drag(cropOverlay(), 6, 0);
        expect(undoManager.undoStack).toHaveLength(0);
        expect(stored('whole').objectFit).toBe('contain');
    });

    test('a drag shows on the picture before it is stored, and Escape takes back that drag only', async () => {
        await select(['tall']);
        await doubleClick('tall');
        const layer = () => container.querySelector('[data-element-id="tall"]')?.innerHTML;
        const [drawn, before] = [layer(), stored('tall')];
        await drag(cropOverlay(), 40, 0, false);
        expect(layer()).not.toBe(drawn);
        expect(stored('tall')).toEqual(before);
        await press('Escape');
        expect(layer()).toBe(drawn);
        await pointer('pointerup', document, 40, 0);
        expect(stored('tall')).toEqual(before);
        expect(cropOverlay()).not.toBeNull();
    });

    test('arrow keys move the picture under its frame, a run of them one undo step', async () => {
        const before = stored('tall');
        await select(['tall']);
        await doubleClick('tall');
        await press('ArrowRight');
        await press('ArrowRight', { shiftKey: true });
        await press('ArrowUp');
        expect(stored('tall')).toEqual({ ...before, crop: '0.235 -0.00625 0.265 0.00625' });
        expect(undoManager.undoStack).toHaveLength(1);
        await press('Escape');
        await press('ArrowRight');
        expect(stored('tall').x).toBe(before.x + 1);
    });

    test("a peer's move is followed, and a peer's delete ends a drag without a write", async () => {
        await select(['tall']);
        await doubleClick('tall');
        await change('tall', { x: 340 });
        await drag(cropHandle('e'), 60, 0);
        expect(stored('tall')).toMatchObject({ x: 340, width: 260 });
        await drag(cropHandle('e'), 20, 0, false);
        await act(async () => doc.transact(() => doc.getMap('elements').delete('tall'), 'peer'));
        await pointer('pointerup', document, 20, 0);
        expect(cropOverlay()).toBeNull();
        expect(doc.getMap('elements').has('tall')).toBe(false);
        expect(undoManager.undoStack).toHaveLength(1);
    });

    test('a handle drop lands whole over a crop a peer made during the drag', async () => {
        const before = stored('tall');
        await select(['tall']);
        await doubleClick('tall');
        await drag(cropHandle('e'), 60, 0, false);
        await change('tall', { height: 80, crop: '0.25 0.5 0.25 0' });
        await pointer('pointerup', document, 60, 0);
        expect(stored('tall')).toEqual({ ...before, width: 260, crop: '0.25 0 0.1 0' });
    });

    test.each([
        ['a drag of the picture moves', cropOverlay, 40, '0.15 0 0.2 0'],
        ['a zoom scales', () => zoomGrip('se'), 100, '0.2 0.2 0.28 0'],
    ] as const)('%s it as a peer left it during the drag', async (_, target, dx, crop) => {
        const before = stored('tall');
        await select(['tall']);
        await doubleClick('tall');
        await drag(target(), dx, 0, false);
        await change('tall', { width: 260, crop: '0.25 0 0.1 0' });
        await pointer('pointerup', document, dx, 0);
        expect(stored('tall')).toEqual({ ...before, width: 260, crop });
    });

    // The picture's faded part starts at 200, left of its frame, and the shape in front of it covers its right part.
    test.each([
        ['its frame', 400],
        ['its faded part', 220],
        ['a shape in front of its faded part', 580],
    ])('a right-click on %s keeps it and opens its menu', async (_, clientX) => {
        await change('shape', { x: 520 });
        await select(['tall']);
        await doubleClick('tall');
        const at = { bubbles: true, cancelable: true, button: 2, clientX, clientY: 80 };
        await pointer('pointerdown', cropOverlay(), clientX, 80, { button: 2 });
        await act(async () => {
            cropOverlay()?.dispatchEvent(new MouseEvent('mousedown', at));
            cropOverlay()?.dispatchEvent(new MouseEvent('contextmenu', at));
        });
        expect(cropOverlay()).not.toBeNull();
        expect(menuRows()).toContain('Crop image');
    });

    // The browser sends a tap's mouse events after its release, to what lies there by then.
    test.each([
        ['the picture', () => cropOverlay()],
        ['a handle', () => cropHandle('e')],
    ])('a double-tap opens it, and its own mouse press on %s leaves it open', async (_, landed) => {
        await select([]);
        for (const type of ['pointerdown', 'pointerup', 'pointerdown', 'pointerup'])
            await pointer(type, scene(), 400, 80, { pointerType: 'touch' });
        await act(async () => landed()?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, detail: 2 })));
        expect(cropOverlay()).not.toBeNull();
    });

    test('Delete deletes the picture', async () => {
        await select(['tall']);
        await doubleClick('tall');
        await press('Delete');
        expect(doc.getMap('elements').has('tall')).toBe(false);
        expect(cropOverlay()).toBeNull();
    });

    test('a double-click outside only closes it, and the next one places a text box again', async () => {
        const count = () => doc.getMap('elements').size;
        const twice = async () => {
            await click(5, 900);
            await click(5, 900, 2);
            await act(async () => {
                scene()?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 5, clientY: 900 }));
            });
        };
        await select(['whole']);
        await doubleClick('whole');
        await twice();
        expect(cropOverlay()).toBeNull();
        expect(count()).toBe(ELEMENTS.length);
        await twice();
        expect(count()).toBe(ELEMENTS.length + 1);
    });

    test('a double-click on the picture leaves it open', async () => {
        await select(['whole']);
        await doubleClick('whole');
        await doubleClick('whole');
        expect(cropOverlay()).not.toBeNull();
    });

    test('the wheel moves the page, except during a drag', async () => {
        const wheel = async () => {
            const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 40 });
            await act(async () => {
                scene()?.dispatchEvent(event);
                await new Promise(requestAnimationFrame);
            });
            const layer = scene();
            return layer instanceof HTMLElement ? layer.style.transform : '';
        };
        await select(['tall']);
        await doubleClick('tall');
        const moved = await wheel();
        expect(await wheel()).not.toBe(moved);
        for (const target of [cropOverlay(), cropHandle('e'), zoomGrip('se')]) {
            const before = scene()?.getAttribute('style');
            await drag(target, 30, 0, false);
            await wheel();
            expect(scene()?.getAttribute('style')).toBe(before ?? '');
            await press('Escape');
            await wheel();
            expect(scene()?.getAttribute('style')).not.toBe(before ?? '');
            await pointer('pointerup', document, 30, 0);
        }
    });

    test('a press on it takes the focus off a panel field, so the arrow keys move the picture', async () => {
        await select(['tall']);
        await doubleClick('tall');
        const before = stored('tall');
        for (const target of [cropOverlay(), cropHandle('e')]) {
            const input = container.querySelector('input');
            await act(async () => input?.focus());
            expect(document.activeElement).toBe(input);
            await pointer('pointerdown', target, 0, 0);
            await pointer('pointerup', document, 0, 0);
            expect(document.activeElement?.contains(scene())).toBe(true);
        }
        await press('ArrowRight');
        expect(stored('tall').crop).not.toBe(before.crop);
    });

    test('a fitted picture without a size of its own is cropped from its box', async () => {
        await change('broken', { crop: '', objectFit: 'contain' });
        await select(['broken']);
        await doubleClick('broken');
        await drag(cropHandle('e'), -50, 0);
        expect(stored('broken')).toMatchObject({ width: 150, crop: '0 0 0.25 0' });
    });

    test('the panel starts it with another tool picked, which gives way to Select', async () => {
        await select(['tall']);
        await act(async () => pickTool('rectangle'));
        await act(async () => panelButton('Crop image')?.click());
        expect(cropOverlay()).not.toBeNull();
        expect(pickedTool).toBe('select');
    });

    test('a picture selected again later is not in crop mode', async () => {
        await select(['tall']);
        await doubleClick('tall');
        await act(async () => setSelection(['wide']));
        await act(async () => setSelection(['tall']));
        expect(cropOverlay()).toBeNull();
    });

    test('it ends when the right to edit goes, and stays ended when it returns', async () => {
        await select(['tall']);
        await doubleClick('tall');
        await act(async () => allowEdit(false));
        expect(cropOverlay()).toBeNull();
        await act(async () => allowEdit(true));
        expect(cropOverlay()).toBeNull();
    });

    // The shape's edge is 140 from the frame, far from the picture's own at 100.
    test('a handle snaps to another element too', async () => {
        await change('shape', { x: 640, y: 300 });
        await change('whole', { x: 2400 });
        await select(['tall']);
        await doubleClick('tall');
        await drag(cropHandle('e'), 137, 0);
        expect(stored('tall').width).toBe(340);
    });
});
