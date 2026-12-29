import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { stubCanvasMeasure } from '../../../canvas-measure';
import { installHappyDom } from '../../../happy-dom';

// ⌘C/⌘X leave the clipboard to a live text selection outside the canvas — the user is copying that
// run, not the shapes behind it. The canvas surface is `select-none`, so nothing on it ever collapses
// a selection made elsewhere: the pointerdown that selects an element drops it instead. ⌘V places
// another app's chart item as a chart element, another app's text item at its size in pt, and a canvas copy's own
// elements item as itself.
installHappyDom();
// A pasted text box is measured on a 2d canvas, which happy-dom does not implement.
stubCanvasMeasure(() => 40);

const { createElement } = await import('react');
const { newChartSpecParts, sampleChartSpec } = await import('@workspace/lib/charts');
const { writeEigenClipboard } = await import('@workspace/lib/clipboard');
const { MediaResolverProvider } = await import('@workspace/lib/drive');
const {
    buildElementsClipboardItem,
    DEFAULT_ELEMENT_PROPS,
    DEFAULT_SCENE_META,
    ELEMENT_KINDS,
    readVectorFromDoc,
    slideExtent,
    solidFill,
    VECTOR_STYLE_DEFAULTS,
    writeElementInDoc,
} = await import('@workspace/lib/vector');
const { toast } = await import('sonner');
const Y = await import('yjs');
const { renderInDocument } = await import('../../../render-in-document');
const { dropOutsideTextSelection, useCanvasClipboard } = await import(
    '../../../../components/vector/hooks/use-canvas-clipboard'
);
type ChartLook = import('@workspace/lib/types/chart').ChartLook;
type EigenClipboardItem = import('@workspace/lib/types/clipboard').EigenClipboardItem;
type CanvasClipboardParams = Parameters<typeof useCanvasClipboard>[0];
type NewVectorElement = import('@workspace/lib/vector').NewVectorElement;
type Point = import('@workspace/lib/vector').Point;
type VectorElement = import('@workspace/lib/vector').VectorElement;
type VectorFrame = import('@workspace/lib/vector').VectorFrame;

const SLIDE: VectorFrame = {
    id: 'f1',
    index: 'a0',
    name: '',
    ...slideExtent(DEFAULT_SCENE_META),
    background: '',
    notes: '',
};

function selectContents(node: Node): Selection {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = document.getSelection();
    if (!selection) throw new Error('the document has no selection');
    selection.removeAllRanges();
    selection.addRange(range);
    return selection;
}

function surfaces(): { canvas: HTMLElement; comment: HTMLElement } {
    document.body.innerHTML = '<div id="comment">a comment run</div><div id="canvas"><p>element text</p></div>';
    const comment = document.getElementById('comment');
    const canvas = document.getElementById('canvas');
    if (!comment || !canvas) throw new Error('the fixture lost a surface');
    return { canvas, comment };
}

describe('dropOutsideTextSelection', () => {
    test('drops a run selected outside the canvas, so the next copy is the element', () => {
        const { canvas, comment } = surfaces();
        const selection = selectContents(comment);
        expect(selection.isCollapsed).toBe(false);

        dropOutsideTextSelection(canvas);
        expect(document.getSelection()?.rangeCount).toBe(0);
    });

    test('keeps a selection made inside the canvas', () => {
        const { canvas } = surfaces();
        selectContents(canvas);

        dropOutsideTextSelection(canvas);
        expect(document.getSelection()?.toString()).toBe('element text');
    });

    test('leaves a collapsed selection alone: a caret is not a copy', () => {
        const { canvas, comment } = surfaces();
        const selection = selectContents(comment);
        selection.collapseToStart();

        dropOutsideTextSelection(canvas);
        expect(document.getSelection()?.rangeCount).toBe(1);
    });

    test('a canvas that never mounted is a no-op', () => {
        surfaces();
        expect(() => dropOutsideTextSelection(null)).not.toThrow();
    });
});

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
    await unmount?.();
    unmount = undefined;
    mock.restore();
});

// The canvas's clipboard on an empty scene, and the elements it adds. A deck at DEFAULT_SCENE_META's 960 pt unless a
// drawing is asked for, with no media folder unless the test names one, which is empty.
async function renderClipboard(overrides: Partial<CanvasClipboardParams> = {}, mediaFolderId: string | null = null) {
    spyOn(globalThis, 'fetch').mockResolvedValue(Response.json([]));
    const added: NewVectorElement[] = [];
    const noop = () => {};
    const params: CanvasClipboardParams = {
        canEdit: true,
        keysEnabled: true,
        containerRef: { current: null },
        frame: SLIDE,
        styleDefaults: VECTOR_STYLE_DEFAULTS,
        ordered: [],
        meta: DEFAULT_SCENE_META,
        selectedIds: [],
        setSelectedIds: noop,
        addElements: (partials) => {
            added.push(...partials);
            return partials.map((_, i) => `new-${i}`);
        },
        updateElements: noop,
        updateElementsUntracked: noop,
        deleteElements: noop,
        deleteImagesUntracked: noop,
        undoManager: null,
        viewportCenterScene: () => ({ x: 960, y: 540 }),
        insertImageFiles: async () => {},
        ...overrides,
    };
    function Host() {
        const { onMenuPaste } = useCanvasClipboard(params);
        return createElement('button', { type: 'button', onClick: onMenuPaste });
    }
    const rendered = await renderInDocument(
        createElement(MediaResolverProvider, {
            ownerId: 'owner',
            mountId: 'mount',
            mediaFolderId,
            chatFolderId: null,
            children: createElement(Host),
        }),
    );
    unmount = rendered.unmount;
    return { added, menuPaste: () => rendered.container.querySelector('button')?.click() };
}

describe("⌘V of another app's items", () => {
    async function pasteOnCanvas(
        items: EigenClipboardItem[],
        overrides: Partial<CanvasClipboardParams> = {},
    ): Promise<NewVectorElement[]> {
        const { added } = await renderClipboard(overrides);
        const event = new ClipboardEvent('paste', {
            clipboardData: new DataTransfer(),
            bubbles: true,
            cancelable: true,
        });
        writeEigenClipboard(event, { version: 1, items });
        document.dispatchEvent(event);
        return added;
    }

    const parts = newChartSpecParts(sampleChartSpec('bar'));

    const look: ChartLook = {
        fill: solidFill('#ffeeaa', 'zigzag'),
        strokeColor: '#336699',
        strokeWidth: 4,
        strokeStyle: 'dotted',
        corners: 'curved',
        roughness: 2,
        seed: 77,
        color: '#ffffff',
        axisColor: '#445566',
        axisWidth: 3,
        axisStyle: 'dashed',
        seriesFillStyle: 'none',
        seriesStrokeWidth: 5,
    };

    test("another app's chart lands as a chart element at its size, centered, its spec and look as they came", async () => {
        const added = await pasteOnCanvas([{ type: 'chart', parts, width: 600.5, height: 371, look }]);
        expect(added).toEqual([
            {
                type: 'chart',
                x: 960 - 600.5 / 2,
                y: 540 - 371 / 2,
                width: 600.5,
                height: 371,
                angle: 0,
                ...newChartSpecParts(sampleChartSpec('bar')),
                ...look,
            },
        ]);
    });

    // Each part as the text it came as: one that doesn't parse stays as it is, and one the item lacks lands empty.
    test("another app's chart keeps every part it carries, and a part it lacks lands empty", async () => {
        const { specPoints, ...rest } = parts;
        const carried = { ...rest, specTitle: '{"text":' };
        const added = await pasteOnCanvas([{ type: 'chart', parts: carried, width: 600, height: 371, look }]);
        expect(added).toEqual([expect.objectContaining({ ...carried, specPoints: '' })]);
    });

    // A 10 pt cell copied from Sheets: the wire's size is pt, so it lands in a drawing as 10 pt at 96 dpi, not as 10 px.
    test("another app's text item lands in a drawing at its size in pt", async () => {
        const added = await pasteOnCanvas(
            [{ type: 'text', text: 'cell', width: 100, height: 20, typography: { fontSize: 10 } }],
            { frame: undefined },
        );
        expect(added).toHaveLength(1);
        expect(added[0]).toMatchObject({ type: 'rectangle', autoFit: true, fontSize: 40 / 3 });
    });

    // A 960 pt deck is 2 px a pt, so a 44 pt title lands at 88 px.
    test("another app's text item lands on a deck at its size in the deck's pt", async () => {
        const added = await pasteOnCanvas([
            { type: 'text', text: 'title', width: 100, height: 20, typography: { fontSize: 44 } },
        ]);
        expect(added).toHaveLength(1);
        expect(added[0]).toMatchObject({ type: 'rectangle', autoFit: true, fontSize: 88 });
    });

    // A text box that names no color takes the host's ink, as one the T tool places does.
    test("another app's text item with no color takes the host's", async () => {
        const [partial] = await pasteOnCanvas([{ type: 'text', text: 'cell', width: 1, height: 1 }]);
        if (!partial) throw new Error('nothing was pasted');
        const doc = new Y.Doc();
        writeElementInDoc(doc, partial, 'a0', { ...VECTOR_STYLE_DEFAULTS, color: '#336699' }, 'box');
        expect(readVectorFromDoc(doc).elements[0]).toMatchObject({ type: 'rectangle', color: '#336699' });
    });

    test("a canvas copy's chart pastes from its elements item, not as a second chart", async () => {
        const record: VectorElement = {
            ...DEFAULT_ELEMENT_PROPS,
            ...ELEMENT_KINDS.chart.defaults(VECTOR_STYLE_DEFAULTS),
            id: 'c1',
            type: 'chart',
            index: 'a0',
            x: 10,
            y: 20,
            width: 640,
            height: 400,
            angle: 0,
            ...newChartSpecParts(sampleChartSpec('bar')),
        };
        const elements = buildElementsClipboardItem([record], 'f2');
        if (!elements) throw new Error('no elements item');
        const added = await pasteOnCanvas([elements, { type: 'chart', parts, width: 640, height: 400, look }]);
        expect(added).toHaveLength(1);
        expect(added[0]).toMatchObject({
            type: 'chart',
            x: 10,
            y: 20,
            width: 640,
            height: 400,
            ...newChartSpecParts(sampleChartSpec('bar')),
        });
    });

    // A deck in A4 portrait is 2715 px tall and this one 1080.
    test("a shape from below this deck's page lands at the center of the view", async () => {
        const source = new Y.Doc();
        const shape: NewVectorElement = { type: 'rectangle', x: 100, y: 2000, width: 400, height: 200 };
        writeElementInDoc(source, shape, 'a0', VECTOR_STYLE_DEFAULTS, 'low');
        const elements = buildElementsClipboardItem(readVectorFromDoc(source).elements, 'poster');
        if (!elements) throw new Error('no elements item');
        expect(await pasteOnCanvas([elements])).toEqual([
            expect.objectContaining({ type: 'rectangle', x: 760, y: 440 }),
        ]);
    });
});

test("⌘V claims the text it places and leaves a file to the container's paste target", async () => {
    const insertImageFiles = mock(async (_files: File[], _anchor: Point) => {});
    const { added } = await renderClipboard({ insertImageFiles }, 'media');
    const pasted = (fill: (data: DataTransfer) => void) => {
        const clipboardData = new DataTransfer();
        fill(clipboardData);
        const event = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true });
        document.dispatchEvent(event);
        return event.defaultPrevented;
    };
    const picture = new window.File(['pixels'], 'ada.png', { type: 'image/png' });
    expect(pasted((data) => data.items.add(picture))).toBe(false);
    expect(insertImageFiles).not.toHaveBeenCalled();
    expect(pasted((data) => data.setData('text/plain', 'a note'))).toBe(true);
    expect(added).toHaveLength(1);
});

describe('Paste from a canvas menu', () => {
    // happy-dom's clipboard takes only its own files.
    const bunFile = globalThis.File;
    beforeEach(() => {
        globalThis.File = window.File;
    });
    afterEach(() => {
        globalThis.File = bunFile;
    });

    const holds = (type: string, content: string): ClipboardItem => ({
        presentationStyle: 'unspecified',
        types: [type],
        getType: async () => new Blob([content], { type }),
    });

    test('a refused read places nothing and says to press the key', async () => {
        const toastError = spyOn(toast, 'error');
        spyOn(navigator.clipboard, 'read').mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
        const { added, menuPaste } = await renderClipboard();
        menuPaste();
        await waitUntil(() => toastError.mock.calls.length > 0, 'the notice');
        expect(String(toastError.mock.calls[0][0])).toStartWith('Your browser blocks Paste from a menu. Press ');
        expect(added).toEqual([]);
    });

    test('a copied picture goes through the image insert, at the center of the view', async () => {
        spyOn(navigator.clipboard, 'read').mockResolvedValue([holds('image/png', 'pixels')]);
        const insertImageFiles = mock(async (_files: File[], _anchor: Point) => {});
        const { menuPaste } = await renderClipboard({ insertImageFiles }, 'media');
        menuPaste();
        await waitUntil(() => insertImageFiles.mock.calls.length > 0, 'the image insert');
        const [files, anchor] = insertImageFiles.mock.calls[0];
        expect(files.map((file) => file.type)).toEqual(['image/png']);
        expect(anchor).toEqual({ x: 960, y: 540 });
    });

    test('copied text lands as a text box', async () => {
        spyOn(navigator.clipboard, 'read').mockResolvedValue([holds('text/plain', 'a note')]);
        const { added, menuPaste } = await renderClipboard();
        menuPaste();
        await waitUntil(() => added.length > 0, 'the text box');
        expect(added).toEqual([expect.objectContaining({ type: 'rectangle', html: '<p>a note</p>' })]);
    });
});
