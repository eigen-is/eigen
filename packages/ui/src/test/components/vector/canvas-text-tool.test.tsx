// The Text tool places a text box: a rectangle that fits its text. An empty one is gone once its editor closes, where an
// empty rectangle the user drew stays, painted or not. The host hears when an editor opens and closes. A deck that goes
// to another slide closes the editor too.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { stubCanvasMeasure } from '../../canvas-measure';
import { CANVAS_PROPS } from '../../canvas-props';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();
stubCanvasMeasure((line) => line.length * 10);

const Y = await import('yjs');
const { WebsocketProvider } = await import('y-websocket');
const { act, createElement, useEffect, useRef, useState } = await import('react');
const realCollab = await import('@workspace/lib/collab');
const { MediaResolverProvider } = await import('@workspace/lib/drive');
const { NEW_TEXT_BOX_SIZE, readVectorFromDoc, VECTOR_STYLE_DEFAULTS, writeElementInDoc, writeFrameInDoc } =
    await import('@workspace/lib/vector');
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

const { CanvasEditor, useActiveFrame, useCanvasDoc } = await import('../../../components/vector');

beforeEach(() => {
    provider.destroy();
    doc = new Y.Doc();
    provider = new WebsocketProvider('ws://localhost:1', 'test', doc, { connect: false });
});

let unmount = async () => {};
afterEach(() => unmount());

let container: HTMLElement;
let selection: string[] = [];
// The host going to another slide, as a click on a thumbnail or Follow does, with no press on the canvas.
let goToSlide = async (_id: string) => {};

async function render(tool: VectorTool, onTextEditingChange: (textEditing: boolean) => void = () => {}) {
    function Host() {
        const canvas = useCanvasDoc('owner', 'mount', 'drawing', VECTOR_STYLE_DEFAULTS);
        const [selectedIds, setSelectedIds] = useState<string[]>([]);
        const { frameId, setFrameId } = useActiveFrame(canvas.frames, canvas.elements, setSelectedIds);
        selection = selectedIds;
        goToSlide = (id) => act(async () => setFrameId(id));
        return createElement(CanvasEditor, {
            ...CANVAS_PROPS,
            viewport: frameId ? 'frame' : 'infinite',
            frameId,
            doc: canvas,
            tool,
            selectedIds,
            setSelectedIds,
            onTextEditingChange,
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
    container = rendered.container;
    await act(async () => {});
}

function surface(): HTMLElement {
    const found = container.querySelector('.origin-top-left')?.parentElement;
    if (!found) throw new Error('no canvas');
    return found;
}

async function pointer(type: string, clientX: number, clientY: number) {
    await act(async () =>
        surface().dispatchEvent(
            new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX, clientY }),
        ),
    );
}

async function click(clientX: number, clientY: number) {
    await pointer('pointerdown', clientX, clientY);
    await pointer('pointerup', clientX, clientY);
}

async function doubleClick(clientX: number, clientY: number) {
    await act(async () =>
        surface().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX, clientY })),
    );
}

const editorOpen = () => container.querySelector('[contenteditable="true"]') !== null;
const elements = () => readVectorFromDoc(doc).elements;

test('a click with the Text tool places an empty text box and opens its editor', async () => {
    await render('text');
    await click(200, 200);
    expect(elements()).toEqual([
        expect.objectContaining({
            type: 'rectangle',
            autoFit: true,
            ...NEW_TEXT_BOX_SIZE,
            html: '',
            textAlign: 'left',
            verticalAlign: 'top',
            padding: 0,
            strokeColor: 'transparent',
        }),
    ]);
    expect(editorOpen()).toBe(true);

    // A press outside the box closes the editor, and the box with no text is gone.
    await click(900, 900);
    expect(elements()).toEqual([]);
});

test('a drag with the Text tool commits a text box of the dragged size and opens its editor', async () => {
    await render('text');
    await pointer('pointerdown', 200, 200);
    await pointer('pointermove', 400, 260);
    await pointer('pointermove', 500, 350);
    await pointer('pointerup', 500, 350);
    expect(elements()).toEqual([
        expect.objectContaining({
            type: 'rectangle',
            autoFit: true,
            width: 300,
            height: 150,
            strokeColor: 'transparent',
        }),
    ]);
    expect(editorOpen()).toBe(true);
});

test('a double-click on empty canvas opens a new text box there', async () => {
    await render('select');
    await doubleClick(200, 200);
    expect(elements()).toEqual([
        expect.objectContaining({ type: 'rectangle', autoFit: true, ...NEW_TEXT_BOX_SIZE, html: '' }),
    ]);
    expect(editorOpen()).toBe(true);
});

test('an empty rectangle without fill or border stays when its editor closes', async () => {
    writeElementInDoc(
        doc,
        { type: 'rectangle', x: 0, y: 0, width: 100, height: 100, strokeColor: 'transparent' },
        'a0',
        VECTOR_STYLE_DEFAULTS,
        'box',
    );
    await render('select');
    await doubleClick(50, 50);
    expect(editorOpen()).toBe(true);

    await click(900, 900);
    expect(elements().map((el) => el.id)).toEqual(['box']);
});

// The host's toolbar greys its Edit rows from this, as the canvas's keys stand down.
test('the canvas tells its host while a text editor is open', async () => {
    const reports: boolean[] = [];
    await render('select', (textEditing) => reports.push(textEditing));
    await doubleClick(200, 200);
    expect(reports).toEqual([true]);
    await click(900, 900);
    expect(reports).toEqual([true, false]);
});

// Two slides, with a rectangle at the same place on each.
async function renderDeck() {
    for (const [index, id] of ['one', 'two'].entries()) {
        writeFrameInDoc(doc, { id, index: `a${index}` });
        writeElementInDoc(
            doc,
            { type: 'rectangle', x: 0, y: 0, width: 100, height: 100, frameId: id },
            `a${index}`,
            VECTOR_STYLE_DEFAULTS,
            `box-${id}`,
        );
    }
    await render('select');
}

test('another slide closes the text editor, and the first press there selects', async () => {
    await renderDeck();
    await doubleClick(50, 50);
    expect(editorOpen()).toBe(true);
    await goToSlide('two');
    expect(editorOpen()).toBe(false);
    await click(50, 50);
    expect(selection).toEqual(['box-two']);
    await goToSlide('one');
    expect(editorOpen()).toBe(false);
});

test('another slide drops an empty text box the user left open', async () => {
    await renderDeck();
    await doubleClick(500, 500);
    expect(elements()).toHaveLength(3);
    await goToSlide('two');
    expect(elements().map((el) => el.id)).toEqual(['box-one', 'box-two']);
});

test("another slide keeps what was typed in an arrow's label", async () => {
    await renderDeck();
    writeElementInDoc(
        doc,
        { type: 'arrow', x: 200, y: 200, width: 200, height: 0, points: '[[0,0],[200,0]]', frameId: 'one' },
        'a5',
        VECTOR_STYLE_DEFAULTS,
        'arrow',
    );
    await act(async () => {});
    await doubleClick(300, 200);
    const label = container.querySelector('textarea');
    if (!label) throw new Error('no label editor');
    await act(async () => {
        label.value = 'Yes';
        label.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await goToSlide('two');
    expect(container.querySelectorAll('textarea').length).toBe(0);
    expect(elements().find((el) => el.id === 'arrow')).toMatchObject({ text: 'Yes' });
    expect(selection).toEqual([]);
});
