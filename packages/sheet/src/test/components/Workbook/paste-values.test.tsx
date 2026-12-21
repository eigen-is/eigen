// Paste values only, through the real Workbook: the browser's plain paste and the two menus' rows land the values of a
// copy as one undo step, and leave the look of the cells they land on. An open cell editor takes the text, and a grid
// that picks a range takes nothing, as on ⌘V.
import { afterEach, expect, spyOn, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act } = await import('react');
const { mountWorkbook } = await import('../mounted-workbook');
const { normalizeSelection } = await import('../../../state/modules/selection');

let unmount = async () => {};
afterEach(async () => {
    await unmount();
    unmount = async () => {};
});

const nextFrame = () => act(() => new Promise((resolve) => setTimeout(resolve, 30)));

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
    // The load opens the grid for edits in a frame after the mount.
    await nextFrame();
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
    return { ...grid, input, held, key, c1, pasteText };
}

const VALUE = { value: 1 / 3, formula: null, look: { it: 1 } } as const;

test("the browser's plain paste lands the value of the copy as one undo step", async () => {
    const { batches, c1, pasteText } = await copied();
    await pasteText();
    expect(c1()).toEqual(VALUE);
    expect(batches).toHaveLength(1);
});

test.each(['Edit menu', "cell's menu"])(
    'Paste values only in the %s lands what the plain paste lands',
    async (menu) => {
        const { container, find, held, at, c1, batches } = await copied();
        const read = spyOn(navigator.clipboard, 'read').mockResolvedValue([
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
        await nextFrame();
        read.mockRestore();
        expect(c1()).toEqual(VALUE);
        expect(batches).toHaveLength(1);
    },
);

test('an open cell editor takes the text of a plain paste, and the grid none', async () => {
    const { batches, key, pasteText } = await copied();
    const typed: (string | undefined)[] = [];
    // happy-dom has no execCommand, through which the editor types what it takes.
    document.execCommand = (_command, _showUI, text) => typed.push(text) > 0;
    await key({ key: 'F2', code: 'F2' });
    await pasteText();
    Reflect.deleteProperty(document, 'execCommand');
    expect([typed, batches]).toEqual([['0.33'], []]);
});

test('a grid that picks a range takes no plain paste', async () => {
    const { batches, input, step, pasteText } = await copied();
    await step((ctx) => {
        ctx.pickingRange = true;
    });
    await pasteText();
    expect([batches, input.textContent]).toEqual([[], '']);
});
