// Flip and Reset image on canvas pictures, from the right-click menu and the panel's Image section, over a real doc:
// one picture, several, a selection with something else in it, and each command one undo step. Reset waits for the
// picture's own size.
import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { installHappyDom } from '../../../happy-dom';
import { clickRow, menuRows } from '../../../menu-rows';
import { renderInDocument } from '../../../render-in-document';

const window = installHappyDom();

const Y = await import('yjs');
const { WebsocketProvider } = await import('y-websocket');
const { act, createElement, Fragment, useEffect, useRef, useState } = await import('react');
const realCollab = await import('@workspace/lib/collab');
const { MediaResolverProvider } = await import('@workspace/lib/drive');
const { generateNKeysBetween, readVectorFromDoc, VECTOR_STYLE_DEFAULTS, writeElementInDoc } = await import(
    '@workspace/lib/vector'
);
const { drivePath } = await import('../../../drive-path');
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

// The browser's own loader, which happy-dom has none of: `slow` arrives when the test says so, and `broken` fails.
const SIZES: Record<string, [number, number]> = { wide: [400, 100], tall: [100, 200], slow: [300, 100] };
let arriveSlow = () => {};
class LoadedImage {
    public onload = () => {};
    public onerror = () => {};
    public naturalWidth = 0;
    public naturalHeight = 0;
    public set src(url: string) {
        const id = Object.keys(SIZES).find((name) => url.includes(name));
        if (!id) {
            queueMicrotask(() => this.onerror());
            return;
        }
        [this.naturalWidth, this.naturalHeight] = SIZES[id];
        if (id === 'slow') arriveSlow = () => this.onload();
        else queueMicrotask(() => this.onload());
    }
}
const realImage = Object.getOwnPropertyDescriptor(window, 'Image');
Object.defineProperty(window, 'Image', { configurable: true, writable: true, value: LoadedImage });
afterAll(() => {
    mock.module('@workspace/lib/collab', () => realCollab);
    if (realImage) Object.defineProperty(window, 'Image', realImage);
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
];

beforeEach(() => {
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

async function select(ids: string[], canEdit = true) {
    function Host() {
        const canvas = useCanvasDoc('owner', 'mount', 'drawing', VECTOR_STYLE_DEFAULTS);
        const [selectedIds, setSelectedIds] = useState(ids);
        return createElement(
            Fragment,
            null,
            createElement(CanvasEditor, {
                onCommentHover: () => {},
                doc: canvas,
                viewport: 'infinite',
                styleDefaults: VECTOR_STYLE_DEFAULTS,
                tool: 'select',
                setTool: () => {},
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

    test("Reset image takes each crop off at the picture's own ratio about its middle, in one undo step", async () => {
        const before = [field('wide'), field('tall'), field('whole')];
        await select(['wide', 'tall', 'whole']);
        await editBefore();
        await run(['wide', 'tall', 'whole'], 'Reset image');
        expect([field('wide'), field('tall'), field('whole')]).toEqual([
            { ...before[0], crop: '', height: 50, y: 55 },
            { ...before[1], crop: '', height: 400, y: -120 },
            before[2],
        ]);
        expect([field('wide'), field('tall')].map(centre)).toEqual(before.slice(0, 2).map(centre));
        expect(undoManager.undoStack).toHaveLength(2);
        await act(async () => undoManager.undo());
        expect([field('wide'), field('tall'), field('whole')]).toEqual(before);
    });

    test.each([
        ['is off for a picture with no crop', ['whole'], true],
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
    await act(async () => arriveSlow());
    expect(panelButton('Reset image')?.disabled).toBe(false);
});

const IMAGE_ROWS = ['Flip horizontally', 'Flip vertically', 'Reset image'];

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
