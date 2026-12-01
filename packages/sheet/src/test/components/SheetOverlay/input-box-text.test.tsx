// The open cell editor's own text: what is typed or pasted over a styled word takes that word's style, a paste is its
// plain text, and an IME keeps the Escape of its composition.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act, createElement, createRef } = await import('react');
const { createRoot } = await import('react-dom/client');
const { WorkbookContext } = await import('../../../context');

import type { Recipe } from '../../../state/session';

const { InputBox } = await import('../../../components/SheetOverlay/InputBox');
const { defaultContext, committedRuns, RangePicker } = await import('../../../state');
type Context = import('../../../state').Context;

const refs = {
    globalCache: {
        scrollLeft: 0,
        scrollTop: 0,
        scrollListeners: new Set<() => void>(),
    },
    cellInput: createRef<HTMLDivElement | null>(),
    fxInput: createRef<HTMLDivElement | null>(),
    canvas: createRef<HTMLCanvasElement | null>(),
    cellArea: createRef<HTMLDivElement | null>(),
    workbookContainer: createRef<HTMLDivElement | null>(),
    hooks: { current: {} },
};

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

// An InputBox editing A1 of an empty sheet, its recipes applied the way the Workbook applies them.
async function openEditor(text: string) {
    let context: Context = {
        ...defaultContext(refs),
        currentSheetId: 'id_1',
        allowEdit: true,
        selections: [{ row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 }],
        editingCellPosition: [0, 0],
        picker: new RangePicker(),
    };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const render = () =>
        root.render(
            createElement(
                WorkbookContext.Provider,
                {
                    value: {
                        context,
                        getContext: () => context,
                        setContext: (recipe: Recipe) => {
                            const next = { ...context };
                            recipe(
                                next,
                                () => true,
                                () => {},
                            );
                            context = next;
                            render();
                        },
                        aspectLocked: false,
                        refs,
                        handleUndo: () => {},
                        handleRedo: () => {},
                        pasteClipboard: () => {},
                    },
                },
                createElement(InputBox),
            ),
        );
    await act(async () => render());
    cleanup = async () => {
        await act(async () => root.unmount());
        container.remove();
    };
    const input = container.querySelector<HTMLDivElement>('#sheet-rich-text-editor');
    if (!input) throw new Error('the cell editor did not render');
    input.innerHTML = text;
    const update = (recipe: (ctx: Context) => void) =>
        act(() => {
            const next = { ...context };
            recipe(next);
            context = next;
            render();
        });
    return { input, update };
}

function select(input: HTMLElement, start: number, end = start) {
    const text = input.firstChild;
    if (!text) throw new Error('the editor holds no text');
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, end);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
}

function selectWord(word: Node | null | undefined) {
    if (!word?.textContent) throw new Error('no word to select');
    const range = document.createRange();
    range.setStart(word, 0);
    range.setEnd(word, word.textContent.length);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
}

test('text typed over a selected bold word is bold', async () => {
    const { input } = await openEditor('hello <span style="font-weight: bold">big</span> world');
    selectWord(input.querySelector('span')?.firstChild);
    const typing = new InputEvent('beforeinput', { inputType: 'insertText', data: 'Z', cancelable: true });
    act(() => {
        input.dispatchEvent(typing);
    });
    expect(typing.defaultPrevented).toBe(true);
    expect(committedRuns(input, {})).toEqual([{ v: 'hello ' }, { v: 'Z', bl: 1 }, { v: ' world' }]);
});

test("Escape during a composition is the IME's, and the next one closes the cell", async () => {
    const { input, update } = await openEditor('日本語');
    const pressEscape = (init: KeyboardEventInit) =>
        act(() => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, ...init }));
        });
    const isOpen = () => {
        let open = false;
        update((ctx) => {
            open = ctx.editingCellPosition.length > 0;
        });
        return open;
    };
    pressEscape({ keyCode: 229, isComposing: true });
    expect(isOpen()).toBe(true);
    expect(input.textContent).toBe('日本語');
    pressEscape({ keyCode: 27 });
    expect(isOpen()).toBe(false);
});

// As in Google Sheets: a paste into the open editor is its plain text, typed in the style at the caret.
describe('paste while a cell is open', () => {
    const inserted: string[] = [];
    beforeEach(() => {
        inserted.length = 0;
        document.execCommand = (command, _showUI, value) => {
            if (command === 'insertText' && value !== undefined) inserted.push(value);
            return true;
        };
    });
    afterEach(() => {
        Reflect.deleteProperty(document, 'execCommand');
    });

    function paste(input: HTMLElement, html: string, text: string) {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/html', html);
        clipboardData.setData('text/plain', text);
        const event = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true });
        act(() => {
            input.dispatchEvent(event);
        });
        return event;
    }

    test('inserts the plain text, not the markup', async () => {
        const { input } = await openEditor('hello ');
        select(input, 6);
        expect(paste(input, '<div><font color="red"><b>big</b></font><br></div>', 'big').defaultPrevented).toBe(true);
        expect(inserted).toEqual(['big']);
    });

    test('over a selected bold word is bold', async () => {
        const { input } = await openEditor('hello <span style="font-weight: bold">big</span> world');
        selectWord(input.querySelector('span')?.firstChild);
        paste(input, '<i>Z</i>', 'Z');
        expect(inserted).toEqual([]);
        expect(committedRuns(input, {})).toEqual([{ v: 'hello ' }, { v: 'Z', bl: 1 }, { v: ' world' }]);
    });
});
