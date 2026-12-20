// Every canvas key acts on the selection and the tools of the latest render, and is taken from the browser, whose ⌘A
// selects the page and ⌘D adds a bookmark. A text field keeps ⌘A and ⌘D for itself.
import { afterEach, expect, test } from 'bun:test';
import type { VectorElement } from '@workspace/lib/vector';
import { DEFAULT_ELEMENT_PROPS, ELEMENT_KINDS, VECTOR_STYLE_DEFAULTS } from '@workspace/lib/vector';
import { installHappyDom } from '../../../happy-dom';
import { renderInDocument } from '../../../render-in-document';

installHappyDom();

const { act, createElement, useState } = await import('react');
const { detectPlatform } = await import('@tanstack/react-hotkeys');
const { useCanvasKeyboard } = await import('../../../../components/vector/hooks/use-canvas-keyboard');

const rectangle = (id: string): VectorElement => ({
    ...DEFAULT_ELEMENT_PROPS,
    ...ELEMENT_KINDS.rectangle.defaults(VECTOR_STYLE_DEFAULTS),
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    angle: 0,
    index: 'a0',
    seed: 3,
    id,
    type: 'rectangle',
});
const MOD = detectPlatform() === 'mac' ? { metaKey: true } : { ctrlKey: true };

const calls: unknown[][] = [];
let unmount = async () => {};
afterEach(async () => {
    calls.length = 0;
    await unmount();
});

// A canvas of two elements, the first selected, that renders again after each write, as the document's does.
async function mount({ selected = ['e1'], imageTool = true } = {}) {
    function Canvas() {
        const [elements, setElements] = useState([rectangle('e1'), rectangle('e2')]);
        const [selectedIds, setSelectedIds] = useState(selected);
        const [toolLocked, setToolLocked] = useState(false);
        useCanvasKeyboard({
            enabled: true,
            menuOpen: false,
            elements,
            selectedIds,
            setTool: (tool) => calls.push(['tool', tool]),
            toolLocked,
            setToolLocked: (locked) => {
                calls.push(['lock', locked]);
                setToolLocked(locked);
            },
            setSelection: (ids) => {
                calls.push(['select', ids]);
                setSelectedIds(ids);
            },
            undoManager: null,
            deleteElements: (ids) => calls.push(['delete', ids]),
            updateElements: (patches) => {
                calls.push(...patches.map(({ id, fields }) => ['move', id, fields.x, fields.y]));
                setElements((prev) =>
                    prev.map((el) => {
                        const patch = patches.find(({ id }) => id === el.id);
                        return patch ? { ...el, x: patch.fields.x ?? el.x, y: patch.fields.y ?? el.y } : el;
                    }),
                );
            },
            reorderElements: (_ids, ids, op) => calls.push(['order', ids, op]),
            duplicateElements: (ids) => {
                calls.push(['duplicate', ids]);
                return ['copy'];
            },
            onInsertImage: imageTool ? () => calls.push(['image']) : undefined,
            containerRef: { current: null },
            onEdit: () => false,
        });
        return createElement('input');
    }
    ({ unmount } = await renderInDocument(createElement(Canvas)));
}

// Presses a key where the focus is, and returns whether the canvas took it from the browser.
async function press(key: string, init: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    await act(async () => {
        (document.activeElement ?? document.body).dispatchEvent(event);
    });
    return event.defaultPrevented;
}

test.each([
    ['r', {}, [['tool', 'rectangle']]],
    ['1', {}, [['tool', 'select']]],
    ['9', {}, [['image']]],
    [
        'Delete',
        {},
        [
            ['delete', ['e1']],
            ['select', []],
        ],
    ],
    [
        'Backspace',
        {},
        [
            ['delete', ['e1']],
            ['select', []],
        ],
    ],
    ['a', MOD, [['select', ['e1', 'e2']]]],
    [
        'd',
        MOD,
        [
            ['duplicate', ['e1']],
            ['select', ['copy']],
        ],
    ],
    ['ArrowLeft', {}, [['move', 'e1', -1, 0]]],
    ['ArrowDown', { shiftKey: true }, [['move', 'e1', 0, 5]]],
    [']', { ...MOD, code: 'BracketRight' }, [['order', ['e1'], 'forward']]],
] as const)('%s with %j acts once and is taken from the browser', async (key, init, expected) => {
    await mount();
    expect(await press(key, init)).toBe(true);
    expect<unknown>(calls).toEqual(expected);
});

test('a key pressed again acts on what the last press left', async () => {
    await mount();
    await press('ArrowRight');
    await press('ArrowRight');
    await press('q');
    await press('q');
    await press('a', MOD);
    await press('Delete');
    expect(calls).toEqual([
        ['move', 'e1', 1, 0],
        ['move', 'e1', 2, 0],
        ['lock', true],
        ['lock', false],
        ['select', ['e1', 'e2']],
        ['delete', ['e1', 'e2']],
        ['select', []],
    ]);
});

test('the keys that need a selection, or the image tool, stay with the browser without one', async () => {
    await mount({ selected: [], imageTool: false });
    for (const key of ['Delete', 'ArrowLeft', '9']) expect(await press(key)).toBe(false);
    expect(await press('d', MOD)).toBe(false);
    expect(calls).toEqual([]);
});

test('a text field keeps the keys, the Mod ones included', async () => {
    await mount();
    document.querySelector('input')?.focus();
    for (const key of ['a', 'd']) expect(await press(key, MOD)).toBe(false);
    for (const key of ['r', 'Delete', 'ArrowLeft']) expect(await press(key)).toBe(false);
    expect(calls).toEqual([]);
});
