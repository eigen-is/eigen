// A canvas beside a detail column, such as a comment thread: while the focus sits in the column, the canvas's keys stand
// down, so Delete on its button keeps the selected element or point, ⌘Z in its reply box undoes nothing on the canvas,
// and Esc closes the column at once. Otherwise Esc goes to the canvas first: one it uses to deselect leaves the column
// open for the next, and with nothing to cancel the column closes at once. A dialog over the canvas has the keys too. A
// press on a grip brings them back to the canvas, and one on a comment's mark leaves the focus in the reply box.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import type { CommentCard } from '@workspace/lib/types/comments';
import { CANVAS_PROPS } from '../../canvas-props';
import { pointer } from '../../crop-gestures';
import { installHappyDom } from '../../happy-dom';
import { pressKeyAtFocus } from '../../pointer-press';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const Y = await import('yjs');
const { WebsocketProvider } = await import('y-websocket');
const { act, createElement, Fragment, useEffect, useRef, useState } = await import('react');
const realCollab = await import('@workspace/lib/collab');
const { MediaResolverProvider } = await import('@workspace/lib/drive');
const { generateNKeysBetween, parsePoints, VECTOR_STYLE_DEFAULTS, writeElementInDoc } = await import(
    '@workspace/lib/vector'
);
type UseCollabDocOptions = Parameters<typeof realCollab.useCollabDoc>[0];

let doc = new Y.Doc();
let provider = new WebsocketProvider('ws://localhost:1', 'test', doc, { connect: false });
let undoManager = new Y.UndoManager(doc.getMap('elements'));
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
afterAll(() => {
    mock.module('@workspace/lib/collab', () => realCollab);
    provider.destroy();
});

const { CanvasEditor, useCanvasDoc } = await import('../../../components/vector');
const { DetailColumn } = await import('../../../components/layout/app/detail-column');

const MOD = /Mac|iP(hone|[oa]d)/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };

beforeEach(() => {
    provider.destroy();
    doc = new Y.Doc();
    provider = new WebsocketProvider('ws://localhost:1', 'test', doc, { connect: false });
    undoManager = new Y.UndoManager(doc.getMap('elements'));
    const [key] = generateNKeysBetween(null, null, 1);
    writeElementInDoc(
        doc,
        { type: 'rectangle', x: 0, y: 0, width: 100, height: 100, commentCardIds: '["card-1"]' },
        key,
        VECTOR_STYLE_DEFAULTS,
        'box',
    );
    // Each write its own step, and the seed none.
    undoManager.captureTimeout = 0;
    undoManager.clear();
    closes = 0;
});

let unmount = async () => {};
afterEach(async () => {
    dialog.remove();
    await unmount();
});

const dialog = document.createElement('div');
dialog.setAttribute('role', 'dialog');

const COMMENT: CommentCard = {
    id: 'card-1',
    title: 'Round these corners',
    description: '',
    chatName: 'thread-1.eigenchat',
};

let selection: string[] = [];
let closes = 0;

async function render(selected: string[]) {
    function Host() {
        const canvas = useCanvasDoc('owner', 'mount', 'drawing', VECTOR_STYLE_DEFAULTS);
        const [selectedIds, setSelectedIds] = useState(selected);
        selection = selectedIds;
        return createElement(
            Fragment,
            null,
            createElement(CanvasEditor, {
                ...CANVAS_PROPS,
                doc: canvas,
                selectedIds,
                setSelectedIds,
                commentCards: { 'card-1': COMMENT },
                onOpenCard: () => {},
            }),
            createElement(DetailColumn, {
                width: 'detail',
                actions: createElement('button', { type: 'button' }, 'Resolve'),
                onClose: () => closes++,
                children: createElement('textarea', { 'aria-label': 'Reply' }),
            }),
        );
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
    await act(async () => {});
}

const elementCount = () => doc.getMap('elements').size;

async function press(target: EventTarget, init: KeyboardEventInit) {
    await act(async () => {
        target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
    });
}

async function focus(selector: string) {
    const element = [...document.querySelectorAll<HTMLElement>(selector)].at(-1);
    if (!element) throw new Error(`nothing matches ${selector}`);
    await act(async () => element.focus());
    return element;
}

test("Delete on the column's button keeps the selected element", async () => {
    await render(['box']);
    const resolve = await focus('[data-slot="detail-column"] button');
    await press(resolve, { key: 'Delete', code: 'Delete' });
    expect(elementCount()).toBe(1);
});

const cut = () => new ClipboardEvent('cut', { bubbles: true, cancelable: true, clipboardData: new DataTransfer() });

test("⌘X on the column's button keeps the selected element, and on the canvas cuts it", async () => {
    await render(['box']);
    const resolve = await focus('[data-slot="detail-column"] button');
    await act(async () => resolve.dispatchEvent(cut()));
    expect(elementCount()).toBe(1);
    await act(async () => resolve.blur());
    await act(async () => document.body.dispatchEvent(cut()));
    expect(elementCount()).toBe(0);
});

test('⌘X in a dialog over the canvas keeps the selected element', async () => {
    await render(['box']);
    await act(async () => document.body.append(dialog));
    await act(async () => dialog.dispatchEvent(cut()));
    expect(elementCount()).toBe(1);
});

test('a press on a grip of the selected element takes the focus from the reply box, so Delete acts on the element', async () => {
    await render(['box']);
    await focus('textarea[aria-label="Reply"]');
    await pointer('pointerdown', document.querySelector('.eigen-selection-handle'));
    await pointer('pointerup', document);
    await pressKeyAtFocus('Delete', { code: 'Delete' });
    expect(elementCount()).toBe(0);
});

test("a press on the open comment's mark leaves the focus in the reply box, so Backspace keeps the element", async () => {
    await render(['box']);
    const reply = await focus('textarea[aria-label="Reply"]');
    await pointer('pointerdown', document.querySelector('[aria-label="Open comment"]'));
    expect(document.activeElement === reply).toBe(true);
    await pressKeyAtFocus('Backspace', { code: 'Backspace' });
    expect(elementCount()).toBe(1);
});

// A line through three points, its middle one selected by a press on its handle.
async function renderLineWithPointSelected() {
    const [, key] = generateNKeysBetween(null, null, 2);
    writeElementInDoc(
        doc,
        { type: 'line', x: 0, y: 0, width: 100, height: 50, points: '[[0,0],[50,50],[100,0]]' },
        key,
        VECTOR_STYLE_DEFAULTS,
        'line',
    );
    await render(['line']);
    const middle = document.querySelectorAll<HTMLElement>('.eigen-vertex-handle')[1];
    await act(async () => {
        middle.dispatchEvent(
            new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 1, button: 0 }),
        );
        document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, button: 0 }));
    });
    expect(middle.classList.contains('eigen-vertex-handle-selected')).toBe(true);
}

const linePointCount = () => {
    const line = doc.getMap('elements').get('line');
    return line instanceof Y.Map ? parsePoints(String(line.get('points'))).length : 0;
};

test("Delete on the column's button keeps a selected point of a line", async () => {
    await renderLineWithPointSelected();
    const resolve = await focus('[data-slot="detail-column"] button');
    await press(resolve, { key: 'Delete', code: 'Delete' });
    expect(linePointCount()).toBe(3);
    await act(async () => resolve.blur());
    await press(document.body, { key: 'Delete', code: 'Delete' });
    expect(linePointCount()).toBe(2);
});

test('Delete and Esc in a dialog over the canvas leave a selected point of a line alone', async () => {
    await renderLineWithPointSelected();
    await act(async () => document.body.append(dialog));
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await act(async () => dialog.dispatchEvent(esc));
    expect(esc.defaultPrevented).toBe(false);
    await press(dialog, { key: 'Delete', code: 'Delete' });
    expect(linePointCount()).toBe(3);
});

test('⌘Z in the reply box undoes nothing on the canvas', async () => {
    await render([]);
    await act(async () => doc.getMap('elements').delete('box'));
    expect(elementCount()).toBe(0);
    const reply = await focus('textarea[aria-label="Reply"]');
    await press(reply, { key: 'z', code: 'KeyZ', ...MOD });
    expect(elementCount()).toBe(0);
});

test('an Esc that deselects keeps the column open, and the next one closes it', async () => {
    await render(['box']);
    await press(document.body, { key: 'Escape' });
    expect(selection).toEqual([]);
    expect(closes).toBe(0);
    await press(document.body, { key: 'Escape' });
    expect(closes).toBe(1);
});

test('with the focus in the column Esc closes it at once and keeps the selection', async () => {
    await render(['box']);
    // Resolve, which has no tooltip to take the Esc first.
    const resolve = await focus('[data-slot="detail-column"] button:not([data-slot="tooltip-trigger"])');
    await press(resolve, { key: 'Escape' });
    expect(closes).toBe(1);
    expect(selection).toEqual(['box']);
});

test('with nothing selected Esc closes the column at once', async () => {
    await render([]);
    await press(document.body, { key: 'Escape' });
    expect(closes).toBe(1);
});
