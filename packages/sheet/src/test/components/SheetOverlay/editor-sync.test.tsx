import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import { SHEET_DEFAULT_ROW_HEIGHT } from '@workspace/lib/sheets';
import type { CellContent, Op } from '@workspace/lib/sheets/ops';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import type { Hooks } from '../../../state';
import type { Context } from '../../../state/context';

installHappyDom();

const { act } = await import('react');
const { CELL_EDITOR, EDITORS, FORMULA_BAR, lines, mountWorkbook } = await import('../mounted-workbook');
const { selectionTextOffsets, selectTextOffsets } = await import('../../../state/modules/cursor');
const { autosum } = await import('../../../state/writers/cells');
const { toast } = await import('sonner');

const toastError = spyOn(toast, 'error');
afterAll(() => {
    toastError.mockRestore();
});
afterEach(() => {
    toastError.mockClear();
});

const RICH: CellContent = { s: [{ v: 'Hello ' }, { v: 'World', bl: 1 }] };

// D5 selected, and F8 holds 8.
async function mount(d5: CellContent | null = null, hooks: Hooks = {}) {
    const cells = { F8: 8, ...(d5 && { D5: d5 }) };
    const grid = await mountWorkbook([{ id: 's1', name: 'One', cells }], () => null, hooks);
    await grid.pressCell(4, 3);
    const text = (selector: string) => grid.find(selector).textContent;
    const enter = (selector: string) => grid.key(selector, { key: 'Enter', keyCode: 13 });
    // One change the browser makes in the field, and the input that reports it.
    const change = (selector: string, make: (field: HTMLElement) => void, init?: InputEventInit) =>
        act(async () => {
            const field = grid.find(selector);
            field.focus();
            make(field);
            field.dispatchEvent(new InputEvent('input', { bubbles: true, ...init }));
        });
    // An input that leaves the field holding `text`, with the caret after what it typed.
    const input = (selector: string, text: string, caret = text.length) =>
        change(selector, (field) => {
            field.textContent = text;
            selectTextOffsets(field, caret, caret);
        });
    const stored = () => grid.book().sheet('s1')?.content(4, 3);
    return { ...grid, text, enter, change, input, stored };
}

test('the formula bar shows the cell pressed after a text was typed in another', async () => {
    const grid = await mount();
    await grid.type(CELL_EDITOR, 'hello');
    await grid.pressCell(7, 5);
    expect(grid.book().sheet('s1')?.value(4, 3)).toBe('hello');
    expect(grid.text(FORMULA_BAR)).toBe('8');
});

test('the formula bar follows a text typed again in the next cell', async () => {
    const grid = await mount();
    await grid.type(CELL_EDITOR, '5');
    await grid.enter(CELL_EDITOR);
    await grid.type(CELL_EDITOR, '5');
    expect(grid.text(FORMULA_BAR)).toBe('5');
});

type Grid = Awaited<ReturnType<typeof mount>>;

test.each<[string, (grid: Grid) => Promise<unknown>]>([
    ['Enter', (grid) => grid.enter(CELL_EDITOR)],
    ['Tab', (grid) => grid.key(CELL_EDITOR, { key: 'Tab', keyCode: 9 })],
    ['a press on another cell', (grid) => grid.pressCell(7, 5)],
    ['a press on the corner', (grid) => grid.send('.sheet-left-top', 'click', {})],
])('a code a file holds as text, opened and left by %s, stays that text', async (_, leave) => {
    const grid = await mount({ v: '007' });
    await grid.key(CELL_EDITOR, { key: 'F2', keyCode: 113 });
    expect(grid.text(CELL_EDITOR)).toBe('007');
    await leave(grid);
    expect([grid.context().editingCellPosition, grid.batches, grid.stored()]).toEqual([[], [], { v: '007' }]);
});

test.each(EDITORS.flatMap(([name, selector]) => [{ v: '007' }, RICH].map((held) => [name, selector, held] as const)))(
    'a text changed and typed back in the %s is no edit',
    async (_, selector, held) => {
        const grid = await mount(held);
        await grid.key(selector, { key: 'F2', keyCode: 113 });
        const text = grid.text(selector) ?? '';
        // The bar's text is taken over in the cell's editor, which is the one read.
        await grid.change(selector, (field) => {
            field.append('8');
            selectTextOffsets(field, text.length + 1, text.length + 1);
        });
        await grid.change(selector, (field) => {
            field.lastChild?.remove();
            selectTextOffsets(field, text.length, text.length);
        });
        await grid.enter(selector);
        expect([grid.context().editingCellPosition, grid.batches, grid.stored()]).toEqual([[], [], held]);
    },
);

test('a styled text that ends in a comma takes no reference from the cell pressed next', async () => {
    const grid = await mount(RICH);
    await grid.key(CELL_EDITOR, { key: 'F2', keyCode: 113 });
    await grid.change(CELL_EDITOR, (field) => {
        field.querySelector('span:last-child')?.append(',');
        field.normalize();
        selectTextOffsets(field, 12, 12);
    });
    await grid.pressCell(7, 5);
    expect(grid.stored()).toEqual({ s: [{ v: 'Hello ' }, { v: 'World,', bl: 1 }] });
});

test('a press on the corner saves the open edit and selects the whole sheet', async () => {
    const grid = await mount();
    await grid.type(CELL_EDITOR, 'hello');
    await grid.send('.sheet-left-top', 'click', {});
    expect(grid.book().sheet('s1')?.value(4, 3)).toBe('hello');
    expect(grid.context().editingCellPosition).toEqual([]);
    expect(grid.context().selections?.[0].row_select).toBe(true);
});

test("a press on the open editor's border leaves the focus in the editor", async () => {
    const grid = await mount();
    await grid.type(CELL_EDITOR, 'hello');
    await grid.send('.sheet-input-box-inner', 'mousedown', {});
    expect(`#${document.activeElement?.id}`).toBe(CELL_EDITOR);
});

test.each(EDITORS)('a function picked from the list in the %s is stored whole', async (_, selector) => {
    const grid = await mount();
    await grid.type(selector, '=PI');
    await grid.enter(selector);
    expect([grid.text(CELL_EDITOR), grid.text(FORMULA_BAR)]).toEqual(['=PI(', '=PI(']);
    await grid.enter(selector);
    expect(grid.book().sheet('s1')?.formula(4, 3)).toBe('=PI(');
});

test.each(EDITORS)('a function picked from the list in the %s takes the cell pressed next', async (_, selector) => {
    const grid = await mount();
    await grid.type(selector, '=SUM(A1,SUM');
    await grid.enter(selector);
    await grid.pressCell(7, 5);
    expect([grid.text(CELL_EDITOR), grid.text(FORMULA_BAR)]).toEqual(['=SUM(A1,SUM(F8', '=SUM(A1,SUM(F8']);
});

test.each(EDITORS)("a press on the function's hint leaves the focus in the %s", async (_, selector) => {
    const grid = await mount();
    await grid.type(selector, '=SUM(');
    const hint = document.querySelector('[data-slot="popover-content"]');
    if (!hint) throw new Error('no hint');
    await grid.send(hint, 'mousedown', {});
    expect(`#${document.activeElement?.id}`).toBe(selector);
});

test.each<[string, string, number, CellContent | null]>([
    ['at the end', 'Hello WorldX', 12, { s: [{ v: 'Hello ' }, { v: 'WorldX', bl: 1 }] }],
    ['with a W before the bold W', 'Hello WWorld', 7, { s: [{ v: 'Hello W' }, { v: 'World', bl: 1 }] }],
    ['with a W after the bold W', 'Hello WWorld', 8, { s: [{ v: 'Hello ' }, { v: 'WWorld', bl: 1 }] }],
    ['over the bold word', 'Hello X', 7, { s: [{ v: 'Hello ' }, { v: 'X', bl: 1 }] }],
    ['over a selection across two styles', 'HelXrld', 4, { s: [{ v: 'HelX' }, { v: 'rld', bl: 1 }] }],
    ['over all of it', '', 0, null],
])('a styled text typed in the formula bar %s keeps its styles', async (_, text, caret, content) => {
    const grid = await mount(RICH);
    await grid.key(FORMULA_BAR, { key: 'X', keyCode: 88 });
    await grid.input(FORMULA_BAR, text, caret);
    await grid.enter(FORMULA_BAR);
    expect(grid.stored()).toEqual(content);
});

// The two emoji start with the same half of a surrogate pair.
test('an emoji deleted in front of another in the formula bar leaves that one whole', async () => {
    const grid = await mount({ s: [{ v: '😀' }, { v: '😁', bl: 1 }] });
    await grid.key(FORMULA_BAR, { key: 'Backspace', keyCode: 8 });
    await grid.input(FORMULA_BAR, '😁', 0);
    await grid.enter(FORMULA_BAR);
    expect(grid.stored()).toEqual({ s: [{ v: '😁', bl: 1 }] });
});

test('Escape in the formula bar leaves a styled text as it was', async () => {
    const grid = await mount(RICH);
    await grid.key(FORMULA_BAR, { key: 'X', keyCode: 88 });
    await grid.input(FORMULA_BAR, 'Hello WorldX');
    expect(grid.text(CELL_EDITOR)).toBe('Hello WorldX');
    await grid.key(FORMULA_BAR, { key: 'Escape', keyCode: 27 });
    expect(grid.stored()).toEqual(RICH);
    expect(grid.text(FORMULA_BAR)).toBe('Hello World');
});

test('a styled text that starts with an apostrophe shows one more in the formula bar and keeps its own', async () => {
    const grid = await mount({ s: [{ v: "'s-Her", bl: 1 }, { v: 'togen' }] });
    expect(grid.text(FORMULA_BAR)).toBe("''s-Hertogen");
    await grid.key(FORMULA_BAR, { key: 'X', keyCode: 88 });
    await grid.input(FORMULA_BAR, "''s-HertogenX");
    await grid.enter(FORMULA_BAR);
    expect(grid.stored()).toEqual({ s: [{ v: "'s-Her", bl: 1 }, { v: 'togenX' }] });
});

test.each([
    ['cell editor', CELL_EDITOR, FORMULA_BAR],
    ['formula bar', FORMULA_BAR, CELL_EDITOR],
])('text a menu or an Option key puts in the %s shows in both editors and is stored', async (_, selector, other) => {
    const grid = await mount();
    await grid.key(selector, { key: 'F2', keyCode: 113 });
    await grid.input(selector, 'me');
    expect(grid.text(other)).toBe('me');
    await grid.key(selector, { key: '@', keyCode: 50, altKey: true });
    await grid.input(selector, 'me@');
    expect(grid.text(other)).toBe('me@');
    await grid.enter(selector);
    expect(grid.stored()).toEqual({ v: 'me@' });
});

// What the browser fires as it composes a text, and as a drag takes the text from where it was.
const HALF_INPUTS: [string, InputEventInit][] = [
    ['a composition', { inputType: 'insertCompositionText', isComposing: true }],
    ['the delete of a drag', { inputType: 'deleteByDrag' }],
];
const HALVES = EDITORS.flatMap(([name, selector]) =>
    HALF_INPUTS.map(([half, init]) => [half, name, selector, init] as const),
);

test.each(HALVES)('%s in a formula in the %s leaves its spans to the browser', async (_, __, selector, init) => {
    const grid = await mount();
    await grid.type(selector, '=A1+B2');
    const field = grid.find(selector);
    // The browser goes on in the spans it began in.
    const [equals, , , dragged] = field.children;
    await grid.change(selector, () => dragged.remove(), init);
    expect([grid.text(CELL_EDITOR), grid.text(FORMULA_BAR)]).toEqual(['=A1+', '=A1+']);
    await grid.change(selector, () => equals.after(dragged));
    expect([grid.text(CELL_EDITOR), grid.text(FORMULA_BAR)]).toEqual(['=B2A1+', '=B2A1+']);
});

test.each(EDITORS)('a text composed over a formula in the %s is stored without its colors', async (_, selector) => {
    const grid = await mount();
    await grid.type(selector, '=A1');
    const field = grid.find(selector);
    // The browser composes into the span of the reference.
    const [equals, reference] = field.children;
    equals.remove();
    for (const text of ['に', '日本']) {
        const compose = () => {
            reference.textContent = text;
        };
        await grid.change(selector, compose, { inputType: 'insertCompositionText', isComposing: true });
    }
    await act(async () => {
        field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '日本' }));
    });
    await grid.enter(selector);
    expect(grid.stored()).toEqual({ v: '日本' });
});

test('a press on the cell editor that ends a composition in the formula bar keeps the caret it placed', async () => {
    const grid = await mount();
    await grid.type(FORMULA_BAR, 'ab');
    const compose = (field: HTMLElement) => {
        field.textContent = 'abに';
    };
    await grid.change(FORMULA_BAR, compose, { inputType: 'insertCompositionText', isComposing: true });
    const editor = grid.find(CELL_EDITOR);
    // The browser places the caret first and ends the composition after it.
    selectTextOffsets(editor, 1, 1);
    await act(async () => {
        const end = new CompositionEvent('compositionend', { bubbles: true, data: 'に' });
        grid.find(FORMULA_BAR).dispatchEvent(end);
    });
    expect(selectionTextOffsets(editor)).toEqual({ start: 1, end: 1 });
});

test.each(EDITORS)('a text typed over =SU in the %s is stored as typed on Enter', async (_, selector) => {
    const grid = await mount();
    await grid.type(selector, '=SU');
    // The browser types on in the color of what the text replaced.
    const typeOver = () => {
        grid.find(selector).innerHTML = '<span style="color: rgb(193, 35, 43)">h</span>';
    };
    await grid.change(selector, typeOver, { inputType: 'insertText', data: 'h' });
    await grid.enter(selector);
    expect(grid.stored()).toEqual({ v: 'h' });
});

test('a reference taken out with Delete takes its box off the grid', async () => {
    const grid = await mount();
    await grid.type(CELL_EDITOR, '=A1+B2');
    await grid.key(CELL_EDITOR, { key: 'Delete', keyCode: 46 });
    await grid.input(CELL_EDITOR, '=A1+');
    expect(grid.context().formulaRangeHighlight.length).toBe(1);
});

const EURO: InputEventInit = { inputType: 'insertText', data: '€' };

test('a character typed with Option on a closed cell opens it with that character alone', async () => {
    const grid = await mount({ f: '=1+1' });
    await grid.key(CELL_EDITOR, { key: '€', keyCode: 50, altKey: true });
    await grid.change(CELL_EDITOR, (field) => field.append('€'), EURO);
    expect([grid.text(CELL_EDITOR), grid.text(FORMULA_BAR)]).toEqual(['€', '€']);
    await grid.enter(CELL_EDITOR);
    expect(grid.stored()).toEqual({ v: '€' });
});

// After Enter the focus stays in the bar, which shows the next cell.
test('an emoji picked in the formula bar after Enter opens the next cell with it', async () => {
    const grid = await mount();
    await grid.pressCell(6, 5);
    await grid.type(FORMULA_BAR, 'x');
    await grid.enter(FORMULA_BAR);
    await grid.change(FORMULA_BAR, (field) => field.append('😀'), { inputType: 'insertText', data: '😀' });
    expect([grid.text(CELL_EDITOR), grid.text(FORMULA_BAR)]).toEqual(['😀', '😀']);
    expect(`#${document.activeElement?.id}`).toBe(CELL_EDITOR);
});

test.each<[string, (ctx: Context) => void, InputEventInit]>([
    [
        'the last input of a composition the press on it ended',
        () => {},
        { inputType: 'insertCompositionText', data: 'に' },
    ],
    ['a character typed while a field picks a range', (ctx) => void (ctx.pickingRange = true), EURO],
    ['a character typed with the keys released to the page', (ctx) => void (ctx.sheetFocused = false), EURO],
])('%s opens no cell', async (_, setUp, init) => {
    const grid = await mount();
    await grid.step(setUp);
    await grid.change(CELL_EDITOR, (field) => field.append('x'), init);
    expect(grid.context().editingCellPosition).toEqual([]);
});

// The selection stays where it is when a peer hides its row or column.
test.each(
    EDITORS.flatMap(([name, selector]) =>
        (['rows', 'columns'] as const).map((lines) => [name, lines, selector] as const),
    ),
)('a text typed in the %s on a cell a peer hid with its %s is stored', async (_, lines, selector) => {
    const grid = await mount({ v: 'old' });
    const span: [number, number] = lines === 'rows' ? [4, 4] : [3, 3];
    const hide: Op = { kind: 'format', sheet: 's1', lines, spans: [span], set: { hidden: 1 } };
    await grid.peers(hide);
    await grid.type(selector, 'new');
    await grid.enter(selector);
    expect(grid.stored()).toEqual({ v: 'new' });
});

test.each(EDITORS)('typing goes on behind a cell pressed after a pasted reference in the %s', async (_, selector) => {
    const grid = await mount();
    await grid.type(selector, '=');
    await grid.input(selector, '=A1+');
    await grid.pressCell(1, 1);
    expect(grid.text(selector)).toBe('=A1+B2');
    expect(document.getSelection()?.anchorNode?.parentElement?.closest('span')?.textContent).toBe('B2');
});

test.each<[string, Op, [row: number, column: number]]>([
    ['a row inserted above', lines(true, true, 0), [5, 3]],
    ['a row deleted above', lines(true, false, 0), [3, 3]],
    ['a column inserted before', lines(false, true, 0), [4, 4]],
    ['a column deleted before', lines(false, false, 0), [4, 2]],
    ['a row inserted below', lines(true, true, 5), [4, 3]],
])("Enter types into the open cell where %s by a peer moved it, beside the peer's text", async (_, op, to) => {
    const picked: [number | undefined, number | undefined][] = [];
    const hooks: Hooks = {
        afterSelectionChange: (_id, { row_focus, column_focus }) => picked.push([row_focus, column_focus]),
    };
    const grid = await mount({ v: 'old' }, hooks);
    await grid.type(CELL_EDITOR, '=A1+typed');
    const field = grid.find(CELL_EDITOR);
    selectTextOffsets(field, 2, 2);
    const nodes = [...field.childNodes];
    const beside: Op = { kind: 'input', sheet: 's1', cells: [[to[0] + 1, to[1], { v: 'theirs' }]] };
    await grid.peers(op, beside);
    expect(grid.context().editingCellPosition).toEqual(to);
    // A peer's ring stands on the cell this hook hears of.
    expect(picked.at(-1)).toEqual(to);
    // The browser would lose the caret and its own undo if a node of the text were made again.
    expect([field.childNodes.length, ...nodes.map((node, at) => node === field.childNodes[at])]).toEqual([
        nodes.length,
        ...nodes.map(() => true),
    ]);
    expect(selectionTextOffsets(field)).toEqual({ start: 2, end: 2 });
    await grid.input(CELL_EDITOR, 'mine');
    await grid.enter(CELL_EDITOR);
    const sheet = grid.book().sheet('s1');
    expect([sheet?.value(...to), sheet?.value(to[0] + 1, to[1])]).toEqual(['mine', 'theirs']);
});

test("the editor is drawn over the row a peer's sort took its cell to, past the rows laid out", async () => {
    const grid = await mount();
    // The sheet opened empty, on a hundred rows.
    const names = Array.from({ length: 200 }, (_, row): [number, number, { v: string }] => [
        row,
        3,
        { v: `name ${row}` },
    ]);
    await grid.type(CELL_EDITOR, 'mine');
    const order = [...names.keys()].reverse();
    const sort: Op = { kind: 'reorder', sheet: 's1', rect: [0, 3, 199, 3], rows: true, order };
    await grid.peers({ kind: 'input', sheet: 's1', cells: names }, sort);
    expect(grid.find('.sheet-input-box').style.top).toBe(`${195 * SHEET_DEFAULT_ROW_HEIGHT}px`);
});

test('Delete clears the selected cell where a row a peer inserted moved it', async () => {
    const grid = await mount({ v: 'mine' });
    await grid.peers(lines(true, true, 0), { kind: 'input', sheet: 's1', cells: [[4, 3, { v: 'theirs' }]] });
    await grid.key(CELL_EDITOR, { key: 'Delete', keyCode: 46 });
    const sheet = grid.book().sheet('s1');
    expect([sheet?.value(4, 3), sheet?.value(5, 3)]).toEqual(['theirs', null]);
});

test.each([
    ['row', lines(true, false, 4)],
    ['column', lines(false, false, 3)],
])('a text whose %s a peer deleted stays open and is typed nowhere, until Escape', async (_, op) => {
    const grid = await mount({ v: 'old' });
    await grid.type(CELL_EDITOR, 'mine');
    await grid.peers(op);
    await grid.enter(CELL_EDITOR);
    expect(toastError.mock.calls).toEqual([
        ['The cell you were typing in is gone. Copy your text, then clear it and press Enter, or press Escape.'],
    ]);
    // A press on another cell saves the text first too, and selects nothing while it is refused.
    await grid.pressCell(7, 5);
    expect([grid.text(CELL_EDITOR), grid.context().editingCellPosition, grid.batches]).toEqual(['mine', [4, 3], []]);
    await grid.key(CELL_EDITOR, { key: 'Escape', keyCode: 27 });
    expect([grid.text(CELL_EDITOR), grid.context().editingCellPosition]).toEqual(['', []]);
    await grid.type(CELL_EDITOR, 'next');
    await grid.enter(CELL_EDITOR);
    expect(grid.stored()).toEqual({ v: 'next' });
});

test('a cell whose row is gone closes once its text is cleared, and types nothing', async () => {
    const grid = await mount({ v: 'old' });
    await grid.type(CELL_EDITOR, 'mine');
    await grid.peers(lines(true, false, 4));
    await grid.input(CELL_EDITOR, '');
    await grid.enter(CELL_EDITOR);
    expect([grid.context().editingCellPosition, grid.batches, toastError.mock.calls]).toEqual([[], [], []]);
    // Enter went a row down, as over any cleared cell, and the next text is typed as ever.
    await grid.type(CELL_EDITOR, 'next');
    await grid.enter(CELL_EDITOR);
    expect(grid.book().sheet('s1')?.value(5, 3)).toBe('next');
});

// F9 stands under the 8 a sum would read.
test.each<[string, Op]>([
    ['whose row is gone', lines(true, false, 8)],
    ['under a merge', { kind: 'record', sheet: 's1', type: 'merge', id: 'm', set: { rect: [7, 4, 8, 5] }, whole: 1 }],
])('a sum takes no place of a text %s', async (_, op) => {
    const grid = await mount();
    await grid.pressCell(8, 5);
    await grid.type(CELL_EDITOR, 'mine');
    await grid.peers(op);
    await grid.step((ctx, apply) => autosum(ctx, apply, 'sum'));
    await grid.enter(CELL_EDITOR);
    expect([grid.text(CELL_EDITOR), grid.batches]).toEqual(['mine', []]);
    const { picker, formulaRangeHighlight } = grid.context();
    expect([picker.picking, formulaRangeHighlight]).toEqual([undefined, []]);
    expect(toastError).toHaveBeenCalledTimes(2);
});
