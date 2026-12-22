// Paste values only, through the real Workbook: the keys of the browser's plain paste and the two menus' rows land the
// values of a copy as one undo step, and leave the look of the cells they land on. The same text on ⌘V is typed. An
// open cell editor takes the text, and a grid that picks a range takes nothing, as on ⌘V.
import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act } = await import('react');
const { mountWorkbook } = await import('../mounted-workbook');
const { normalizeSelection } = await import('../../../state/modules/selection');

let unmount = async () => {};
afterEach(async () => {
    await unmount();
    unmount = async () => {};
    mock.restore();
    Reflect.deleteProperty(document, 'execCommand');
    Reflect.deleteProperty(navigator, 'platform');
});

async function until(holds: () => boolean) {
    while (!holds()) await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
}

// A third shown as 0.33 in bold in A1, copied, and C1 in italic selected.
async function copied() {
    const grid = await mountWorkbook(
        [
            {
                cells: { A1: '=1/3' },
                looks: [
                    ['A1', { fa: '0.00', bl: 1 }],
                    ['C1', { it: 1 }],
                ],
            },
        ],
        () => null,
    );
    unmount = grid.unmount;
    await until(() => grid.context().allowEdit);
    const input = grid.find('#sheet-rich-text-editor');
    const select = (column: number) =>
        grid.step((ctx) => {
            ctx.selections = normalizeSelection(ctx, [
                { row: [0, 0], column: [column, column], row_focus: 0, column_focus: column },
            ]);
        });
    const key = (init: KeyboardEventInit) =>
        act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
        });
    const clipboard = async (type: 'copy' | 'paste', clipboardData: DataTransfer) => {
        await act(async () => {
            input.dispatchEvent(new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true }));
        });
        return clipboardData;
    };
    await select(0);
    input.focus();
    await key({ key: 'c', code: 'KeyC', ctrlKey: true });
    const held = await clipboard('copy', new DataTransfer());
    await select(2);
    const c1 = () => {
        const sheet = grid.book().sheets()[0];
        return { value: sheet.value(0, 2), formula: sheet.formula(0, 2), look: sheet.look(0, 2) };
    };
    const pasteText = () => {
        const text = new DataTransfer();
        text.setData('text/plain', held.getData('text/plain'));
        return clipboard('paste', text);
    };
    const pasted = () => until(() => c1().value !== null);
    return { ...grid, input, held, key, c1, pasteText, pasted };
}

const VALUE = { value: 1 / 3, formula: null, look: { it: 1 } } as const;
const PASTE = { key: 'v', code: 'KeyV', ctrlKey: true };
const PASTE_VALUES = { ...PASTE, shiftKey: true };

// Safari's key is a Mac's: on Linux Ctrl with Alt is AltGr, which types a character.
test.each([
    ['⇧⌘V', false],
    ["Safari's ⌥⇧⌘V", true],
])('%s lands the value of the copy as one undo step', async (_, altKey) => {
    const { batches, c1, key, pasteText, pasted } = await copied();
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
    await key({ ...PASTE_VALUES, ctrlKey: false, metaKey: true, altKey });
    await pasteText();
    await pasted();
    expect(c1()).toEqual(VALUE);
    expect(batches).toHaveLength(1);
});

// Safari fires no paste on ⇧⌘V, so nothing but the next key takes the wish for values back.
test('⌘V after a values key that pasted nothing types the text of the copy', async () => {
    const { c1, key, pasteText, pasted } = await copied();
    await key(PASTE_VALUES);
    await key(PASTE);
    await pasteText();
    await pasted();
    expect(c1().value).toBe(0.33);
});

test.each(['Edit menu', "cell's menu"])('Paste values only in the %s lands what its key lands', async (menu) => {
    const { container, find, held, at, c1, batches, pasted } = await copied();
    spyOn(navigator.clipboard, 'read').mockResolvedValue([
        {
            presentationStyle: 'unspecified',
            types: ['text/html', 'text/plain'],
            getType: async (type) => new Blob([held.getData(type)], { type }),
        },
    ]);
    await act(async () => {
        if (menu === 'Edit menu')
            [...container.querySelectorAll('button[aria-haspopup="menu"]')]
                .find((button) => button.textContent === 'Edit')
                ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        else
            find('.sheet-cell-area').dispatchEvent(
                new MouseEvent('contextmenu', { bubbles: true, cancelable: true, ...at(0, 2) }),
            );
    });
    const row = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
        item.textContent?.trim().startsWith('Paste values only'),
    );
    await act(async () => row?.click());
    await pasted();
    expect(c1()).toEqual(VALUE);
    expect(batches).toHaveLength(1);
});

test('an open cell editor takes the text of a plain paste, and the grid none', async () => {
    const { batches, key, pasteText } = await copied();
    const typed: (string | undefined)[] = [];
    // happy-dom has no execCommand, through which the editor types what it takes.
    document.execCommand = (_command, _showUI, text) => typed.push(text) > 0;
    await key({ key: 'F2', code: 'F2' });
    await key(PASTE_VALUES);
    await pasteText();
    expect([typed, batches]).toEqual([['0.33'], []]);
});

test('a grid that picks a range takes no plain paste', async () => {
    const { batches, input, key, step, pasteText } = await copied();
    await step((ctx) => {
        ctx.pickingRange = true;
    });
    await key(PASTE_VALUES);
    await pasteText();
    expect([batches, input.textContent]).toEqual([[], '']);
});
