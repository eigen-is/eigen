// Crop mode in Docs: a double-click or Enter on a selected picture starts it, for a writer with a mouse. A black handle
// moves the frame, a drag or an arrow key the picture under it, and a grip zooms that picture. Nothing is written until
// a drop, which writes the frame and the crop at once, within the column or the paper, and the edges a handle leaves
// alone stay where they are.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { NodeSelection } from '@tiptap/pm/state';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import { zoomGrip } from '@workspace/ui/test/crop-gestures';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

const window = installHappyDom();

const { act, createElement } = await import('react');
const { Editor, EditorContent } = await import('@tiptap/react');
const { DEFAULT_PAGE_SETUP, getDocExtensions } = await import('@workspace/lib/docs/eigendoc');
const { Figure } = await import('../../../../components/docs/extensions/figure');
const { PositionedFigures } = await import('../../../../components/docs/extensions/positioned-figure');
// happy-dom has no pointer capture.
Object.defineProperty(window.HTMLElement.prototype, 'setPointerCapture', { configurable: true, value: () => {} });

let unmount = async () => {};
afterEach(() => unmount());
// Every picture is 400 × 200 px of its own, as a loaded <img> reports.
const sizes = { naturalWidth: 400, naturalHeight: 200 };
beforeEach(() => {
    for (const [side, value] of Object.entries(sizes))
        Object.defineProperty(window.HTMLImageElement.prototype, side, { configurable: true, value });
});

type Mounted = InstanceType<typeof Editor>;

const PICTURE = 'data:image/png;base64,';

// "a" at 1 and a figure drawn 200 × 100 px at 2, or at 1 where it lies over the text, on an 800 px paper with 100 px margins,
// whose column starts at x 100 and whose paragraph at y 100.
async function mount(attrs: object = {}, { crop = true, editable = true } = {}) {
    const letter = { type: 'text', text: 'a' };
    const figure = { type: 'figure', attrs: { src: PICTURE, width: 200, ...attrs } };
    const editor = new Editor({
        editable,
        extensions: [
            ...getDocExtensions({ exclude: ['figure', 'comment'] }),
            Figure,
            PositionedFigures.configure({
                page: () => ({
                    ...DEFAULT_PAGE_SETUP,
                    width: 800,
                    margin: { top: 100, right: 100, bottom: 100, left: 100 },
                }),
            }),
        ],
        content: {
            type: 'doc',
            content: [
                {
                    type: 'paragraph',
                    content: 'offsetX' in attrs ? [figure, letter] : [letter, figure],
                },
            ],
        },
    });
    editor.storage.figure.crop = crop;
    const rendered = await renderInDocument(
        createElement('div', { 'data-document': '', style: { padding: 0 } }, createElement(EditorContent, { editor })),
    );
    const page = document.querySelector('[data-document]');
    if (page) Object.defineProperty(page, 'clientWidth', { value: 600 });
    unmount = async () => {
        await rendered.unmount();
        editor.destroy();
    };
    await load();
    editor.view.dom.getBoundingClientRect = () => DOMRect.fromRect({ x: 100, y: 100, width: 600, height: 300 });
    const paragraph = editor.view.nodeDOM(0);
    if (paragraph instanceof Element)
        paragraph.getBoundingClientRect = () => DOMRect.fromRect({ x: 100, y: 100, width: 600, height: 100 });
    let writes = 0;
    editor.on('transaction', ({ transaction }) => {
        if (transaction.docChanged) writes++;
    });
    return { editor, writes: () => writes };
}

const load = () => act(async () => void document.querySelector('.figure img')?.dispatchEvent(new Event('load')));

const attrsAt = (editor: Mounted, pos = 2) => {
    const { width, height, crop, offsetX, offsetY } = editor.state.doc.nodeAt(pos)?.attrs ?? {};
    return { width, height, crop, offsetX, offsetY };
};

const overlay = () => document.querySelector('[data-crop-overlay]');
const cropping = () => overlay() !== null;
const content = () => document.querySelector<HTMLElement>('.figure > div');

const doubleClick = () =>
    act(async () => void content()?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })));

const press = (editor: Mounted, key: string, init: KeyboardEventInit = {}) =>
    act(async () => {
        editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    });

const pointer = (type: string, target: EventTarget | null | undefined, clientX = 0, clientY = 0) =>
    act(async () => {
        target?.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, clientX, clientY }));
    });

const HANDLES = ['nw', 'ne', 'sw', 'se', 'n', 's', 'w', 'e'];
const handle = (side: string) => document.querySelectorAll('.eigen-crop-handle')[HANDLES.indexOf(side)];

async function drag(target: Element | null | undefined, dx: number, dy: number) {
    await pointer('pointerdown', target);
    await pointer('pointermove', document, dx, dy);
    await pointer('pointerup', document, dx, dy);
}

async function mountCropping(attrs: object = {}) {
    const mounted = await mount(attrs);
    await doubleClick();
    expect(cropping()).toBe(true);
    return mounted;
}

test('a double-click crops the picture, which draws no grips but the zoom ones and keeps its room on the page', async () => {
    const { editor } = await mountCropping();
    expect(editor.state.selection.toJSON()).toEqual({ type: 'node', anchor: 2 });
    expect(document.querySelectorAll('.eigen-selection-handle').length).toBe(4);
    expect(overlay()?.parentElement?.querySelectorAll('.eigen-selection-handle').length).toBe(4);
    expect(document.querySelectorAll('.eigen-crop-handle').length).toBe(8);
    // Paper has no overlay, so the picture prints from its own place.
    expect(content()?.querySelector('img')?.className).toContain('invisible print:visible');
    expect(overlay()?.closest('.print\\:hidden')).not.toBeNull();
    expect(content()?.closest('.figure')?.getAttribute('draggable')).not.toBe('true');
});

test('Enter crops a selected picture and ends the crop, and a caret beside a picture keeps its Enter', async () => {
    const { editor } = await mount();
    await act(async () => void editor.commands.setTextSelection(2));
    await press(editor, 'Enter');
    expect(cropping()).toBe(false);
    expect(editor.state.doc.childCount).toBe(2);

    // The split moved the picture into a paragraph of its own.
    await load();
    await act(async () => void editor.commands.setNodeSelection(4));
    await press(editor, 'Enter');
    expect(cropping()).toBe(true);
    await press(editor, 'Enter');
    expect(cropping()).toBe(false);
    expect(editor.state.selection.toJSON()).toEqual({ type: 'node', anchor: 4 });
});

test.each([
    ['a viewer', {}, { editable: false }],
    ['a phone', {}, { crop: false }],
])('%s crops nothing', async (_who, attrs, options) => {
    const { editor } = await mount(attrs, options);
    await doubleClick();
    await act(async () => void editor.commands.setNodeSelection(2));
    await press(editor, 'Enter');
    expect(cropping()).toBe(false);
});

test('a picture that has not loaded is not cropped', async () => {
    Object.defineProperty(window.HTMLImageElement.prototype, 'naturalWidth', { configurable: true, value: 0 });
    await mount();
    await doubleClick();
    expect(cropping()).toBe(false);
});

test('a drag of the west handle moves nothing on the page until the drop, which writes once', async () => {
    const { editor, writes } = await mountCropping();
    await pointer('pointerdown', handle('w'));
    await pointer('pointermove', document, 50);
    expect(content()?.querySelector('img')?.style.width).toBe('200px');
    expect(overlay()?.getAttribute('style')).toContain('left: 25%');
    expect(writes()).toBe(0);

    await pointer('pointerup', document, 50);
    expect(writes()).toBe(1);
    expect(attrsAt(editor)).toMatchObject({ width: 150, height: 100, crop: '0.25 0 0 0' });
    expect(cropping()).toBe(true);
});

test('a mirrored picture loses the side its handle is on', async () => {
    const { editor } = await mountCropping({ flipH: true });
    await drag(handle('w'), 50, 0);
    expect(attrsAt(editor)).toMatchObject({ width: 150, crop: '0 0 0.25 0' });
});

test('a frame dragged back to the whole picture stores no crop', async () => {
    const { editor } = await mountCropping({ width: 150, height: 100, crop: '0.25 0 0 0' });
    await drag(handle('w'), -48, 0);
    expect(attrsAt(editor)).toMatchObject({ width: 200, height: 100, crop: null });
});

// The column is 600 px and the paper 800, and a wrapped figure keeps half the column. The new room is on the side of the
// handle.
test.each([
    ['block', 'e', 900, 600, '0 0 -2 0'],
    ['block', 'w', -900, 600, '-2 0 0 0'],
    ['wrap-left', 'e', 900, 300, '0 0 -0.5 0'],
])('a %s frame dragged %s by %d stops at %d px', async (layout, side, dx, width, crop) => {
    const { editor } = await mountCropping({ layout });
    await drag(handle(side), dx, 0);
    expect(attrsAt(editor)).toMatchObject({ width, height: 100, crop });
});

// The largest paper is 2112 px, and the picture's bottom stays where it is.
test('a north handle dragged past the largest paper stops there', async () => {
    const { editor } = await mountCropping();
    await drag(handle('n'), 0, -3000);
    const { width, height, crop } = attrsAt(editor);
    expect([width, Math.round(height)]).toEqual([200, 2112]);
    expect(crop).toMatch(/^0 -20\.\d+ 0 0$/);
});

test('a south handle leaves the width of a picture wider than its column alone', async () => {
    const { editor } = await mountCropping({ width: 700 });
    await drag(handle('s'), 0, -50);
    expect(attrsAt(editor)).toMatchObject({ width: 700, height: 300 });
});

// A figure stores no side past the largest paper, 2112 px.
test('a picture taller than the largest paper is stored cut there, never squeezed', async () => {
    Object.defineProperty(window.HTMLImageElement.prototype, 'naturalHeight', { configurable: true, value: 4000 });
    const { editor } = await mountCropping({ width: 300 });
    await press(editor, 'ArrowUp');
    const { height, crop } = attrsAt(editor);
    expect(height).toBeLessThanOrEqual(2112);
    const [, top, , bottom] = String(crop).split(' ').map(Number);
    expect(height / (1 - top - bottom)).toBeCloseTo(3000, 0);
});

test('a drag on the picture moves it under a frame that stays', async () => {
    const { editor, writes } = await mountCropping({ width: 100, height: 100, crop: '0.25 0 0.25 0' });
    await drag(overlay(), 20, 0);
    expect(attrsAt(editor)).toMatchObject({ width: 100, height: 100, crop: '0.15 0 0.35 0' });
    expect(writes()).toBe(1);
});

// The picture grows from its top left, from 200 × 100 to 260 × 130.
test('a zoom writes the crop alone, once', async () => {
    const { editor, writes } = await mountCropping({ width: 100, height: 100, crop: '0.25 0 0.25 0' });
    const before = attrsAt(editor);
    await drag(zoomGrip('se'), 60, 0);
    expect(attrsAt(editor)).toEqual({ ...before, crop: '0.19231 0 0.42308 0.23077' });
    expect(writes()).toBe(1);
    expect(cropping()).toBe(true);
});

// The drag's 20 px are a tenth of the picture before and a thirtieth after. The zoom's 60 px make it 1.3 times as large
// and move its middle by 30 and 15.
test.each([
    ['a drag on the picture', overlay, 20, '0.21667 0 0.28333 0'],
    ['a zoom', () => zoomGrip('se'), 60, '0.26923 0.07692 0.34615 0.15385'],
] as const)("%s keeps a peer's resize done meanwhile", async (_what, target, dx, crop) => {
    const { editor } = await mountCropping({ width: 100, height: 100, crop: '0.25 0 0.25 0' });
    await pointer('pointerdown', target());
    await pointer('pointermove', document, dx);
    await act(async () => void editor.commands.updateFigure({ width: 300, height: 300 }));
    await pointer('pointerup', document, dx);
    expect(attrsAt(editor)).toMatchObject({ width: 300, height: 300, crop });
});

// The frame and its crop belong together, so the last of two people who crop at once leaves no squashed picture.
test('a drop of a handle writes both sides of its frame with the crop', async () => {
    const { editor } = await mountCropping({ width: 200, height: 100, crop: '0 0 0.5 0' });
    await pointer('pointerdown', handle('w'));
    await pointer('pointermove', document, 50);
    await act(async () => void editor.commands.updateFigure({ width: 200, height: 40, crop: '0 0.6 0.5 0' }));
    await pointer('pointerup', document, 50);
    expect(attrsAt(editor)).toMatchObject({ width: 150, height: 100, crop: '0.125 0 0.5 0' });
});

test("a drag on the picture moves it under a peer's crop done meanwhile", async () => {
    const { editor } = await mountCropping({ width: 100, height: 100, crop: '0.25 0 0.25 0' });
    await pointer('pointerdown', overlay());
    await pointer('pointermove', document, 20);
    await act(async () => void editor.commands.updateFigure({ width: 50, crop: '0.5 0 0.25 0' }));
    await pointer('pointerup', document, 20);
    expect(attrsAt(editor)).toMatchObject({ width: 50, height: 100, crop: '0.4 0 0.35 0' });
});

// The picture snaps back within 5 px or so, and the frame has no room past the column.
test.each([
    ['a drag on the picture that snaps back', 200, () => overlay(), 5],
    ['a handle with no room left', 600, () => handle('e'), 40],
    ['the other handle with no room left', 600, () => handle('w'), -40],
])('%s writes nothing', async (_what, width, target, dx) => {
    const { writes } = await mountCropping({ width });
    await drag(target(), dx, 0);
    expect(writes()).toBe(0);
});

test.each([
    ['ArrowRight', {}, '0.245 0 0.255 0'],
    ['ArrowLeft', { shiftKey: true }, '0.275 0 0.225 0'],
])('%s moves the picture under its frame', async (key, init, crop) => {
    const { editor } = await mountCropping({ width: 100, height: 100, crop: '0.25 0 0.25 0' });
    await press(editor, key, init);
    expect(attrsAt(editor)).toMatchObject({ width: 100, height: 100, crop });
    expect(cropping()).toBe(true);
});

test.each([
    ['a handle', () => handle('w')],
    ['a zoom grip', () => zoomGrip('nw')],
])('Escape during a drag of %s drops that drag alone, and the next one ends the crop', async (_what, target) => {
    const { editor, writes } = await mountCropping();
    await pointer('pointerdown', target());
    await pointer('pointermove', document, 50);
    await press(editor, 'Escape');
    await pointer('pointerup', document, 50);
    expect(writes()).toBe(0);
    expect(overlay()?.getAttribute('style')).toContain('left: 0%');

    await press(editor, 'Escape');
    expect(cropping()).toBe(false);
    expect(editor.state.selection.toJSON()).toEqual({ type: 'node', anchor: 2 });
});

test('a selection elsewhere ends the crop, and a drag it interrupts writes nothing', async () => {
    const { editor, writes } = await mountCropping();
    await pointer('pointerdown', handle('w'));
    await pointer('pointermove', document, 50);
    await act(async () => void editor.commands.setTextSelection(1));
    expect(cropping()).toBe(false);
    await pointer('pointerup', document, 50);
    expect(writes()).toBe(0);
});

test('a press on the picture takes the focus back to the editor, which has the keys', async () => {
    const { editor } = await mountCropping();
    const button = document.body.appendChild(document.createElement('button'));
    button.focus();
    await pointer('pointerdown', overlay());
    await pointer('pointerup', document);
    expect(document.activeElement === editor.view.dom).toBe(true);
    button.remove();
});

const replaceWith = (editor: Mounted, mediaName: string) => editor.state.tr.setNodeAttribute(2, 'mediaName', mediaName);

test('another picture in its place ends the crop, and an edit of the same one does not', async () => {
    const { editor } = await mountCropping();
    const peer = { isChangeOrigin: true };
    await act(async () => {
        editor.view.dispatch(editor.state.tr.setNodeAttribute(2, 'alt', 'A cat').setMeta(ySyncPluginKey, peer));
    });
    expect(cropping()).toBe(true);
    await act(async () => editor.view.dispatch(replaceWith(editor, 'dog.png').setMeta(ySyncPluginKey, peer)));
    expect(cropping()).toBe(false);
    expect(editor.state.selection instanceof NodeSelection).toBe(true);
});

const FRONT = { layout: 'front', offsetX: 50, offsetY: 40, height: 100 };

// The offsets follow a west or a north edge, so the opposite one stays put.
test.each([
    ['w', 50, 0, { width: 150, height: 100, offsetX: 100, offsetY: 40, crop: '0.25 0 0 0' }],
    ['n', 0, 25, { width: 200, height: 75, offsetX: 50, offsetY: 65, crop: '0 0.25 0 0' }],
    ['e', -50, 0, { width: 150, height: 100, offsetX: 50, offsetY: 40, crop: '0 0 0.25 0' }],
    // Its paragraph starts 100 px from the paper's edge.
    ['w', -400, 0, { width: 350, height: 100, offsetX: -100, offsetY: 40, crop: '-0.75 0 0 0' }],
])('the %s handle of a picture over the text, dragged %d by %d, keeps the edge across', async (side, dx, dy, attrs) => {
    const { editor } = await mount(FRONT);
    await doubleClick();
    const chrome = document.querySelector<HTMLElement>('[data-figure-chrome]');
    await pointer('pointerdown', handle(side));
    await pointer('pointermove', document, dx, dy);
    expect(chrome?.style.getPropertyValue('--figure-left')).toBe('50px');
    await pointer('pointerup', document, dx, dy);
    expect(attrsAt(editor, 1)).toEqual(attrs);
});

test('a drag of its caption moves no picture that is being cropped', async () => {
    const { editor, writes } = await mount({ ...FRONT, caption: 'A cat' });
    await doubleClick();
    await drag(document.querySelector('.figcaption'), 30, 30);
    expect(writes()).toBe(0);
    expect(attrsAt(editor, 1)).toMatchObject({ offsetX: 50, offsetY: 40 });
});

test('Escape and the arrows of a picture over the text go to its crop before they leave the picture', async () => {
    const { editor } = await mount({ ...FRONT, width: 100, crop: '0.25 0 0.25 0' });
    await doubleClick();
    await press(editor, 'ArrowRight');
    expect(attrsAt(editor, 1)).toMatchObject({ crop: '0.245 0 0.255 0', offsetX: 50 });
    await press(editor, 'Escape');
    expect(cropping()).toBe(false);
    expect(editor.state.selection instanceof NodeSelection).toBe(true);
    await press(editor, 'Escape');
    expect(editor.state.selection instanceof NodeSelection).toBe(false);
});
