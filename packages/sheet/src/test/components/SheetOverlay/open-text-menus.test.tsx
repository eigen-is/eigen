import { afterEach, expect, jest, mock, spyOn, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { clickRow, menuRows, openSubmenu, rowLabel } from '@workspace/ui/test/menu-rows';
import type { Hooks } from '../../../state';
import type { SheetSpec } from '../../book';
import { stubMeasuringCanvas } from '../../state/factories/measuring-canvas';
import { listRule } from '../../state/factories/validations';
import { workers } from '../../workers';

stubMeasuringCanvas(installHappyDom());

const { act } = await import('react');
const { CELL_EDITOR, EDITORS, mountWorkbook } = await import('../mounted-workbook');
const { selectionTextOffsets } = await import('../../../state/modules/cursor');

let unmount = async () => {};
afterEach(async () => {
    await unmount();
    mock.restore();
    Reflect.deleteProperty(navigator, 'platform');
    Reflect.deleteProperty(document, 'execCommand');
});

const CELLS = '.sheet-cell-table';

// A1 open with the text typed in it, beside B1 with "keep".
async function mount(
    text: string,
    { editor = CELL_EDITOR, hooks, ...spec }: Partial<SheetSpec> & { editor?: string; hooks?: Hooks } = {},
) {
    const cells = { B1: 'keep' };
    const sheets = [
        { id: 's1', name: 'One', cells, ...spec },
        { id: 's2', name: 'Two' },
    ];
    const grid = await mountWorkbook(sheets, () => null, hooks);
    unmount = grid.unmount;
    await grid.pressCell(0, 0);
    await grid.type(editor, text);
    // A right press as the browser sends it, with the menu it opens.
    const rightPress = async (selector: string, at: MouseEventInit) => {
        const init = { button: 2, ...at };
        for (const type of ['mousedown', 'mouseup', 'contextmenu']) await grid.send(selector, type, init);
    };
    // A still finger, past the half second that opens a menu, with none of a mouse's events.
    const longPress = async (at: MouseEventInit) => {
        const init = { ...at, bubbles: true, pointerType: 'touch' };
        jest.useFakeTimers();
        try {
            await act(async () => grid.find(CELLS).dispatchEvent(new PointerEvent('pointerdown', init)));
            await act(async () => void jest.advanceTimersByTime(600));
            await act(async () => grid.find(CELLS).dispatchEvent(new PointerEvent('pointerup', init)));
        } finally {
            jest.useRealTimers();
        }
    };
    const openMenu = async (label: string) => {
        const menu = [...grid.container.querySelectorAll('button[aria-haspopup="menu"]')].find(
            (button) => button.textContent === label,
        );
        await act(async () => {
            menu?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        });
    };
    return {
        ...grid,
        rightPress,
        longPress,
        openMenu,
        enter: () => grid.key(CELL_EDITOR, { key: 'Enter', keyCode: 13 }),
        open: () => grid.context().editingCellPosition,
        text: () => grid.find(CELL_EDITOR).textContent,
        selected: () => grid.context().selections?.map(({ row, column }) => [row[0], column[0]]),
        value: (row: number, column: number) => grid.book().sheet('s1')?.value(row, column) ?? null,
    };
}

type Grid = Awaited<ReturnType<typeof mount>>;

// A row by its label alone, as the clipboard rows show their key too.
async function clickLabel(label: string) {
    const rows = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const row = rows.find((entry) => rowLabel(entry) === label);
    if (!row) throw new Error(`no ${label} row`);
    await act(async () => row.click());
}

test.each<[string, (grid: Grid) => Promise<void>, [number, number]]>([
    ['another cell', (grid) => grid.rightPress(CELLS, grid.at(4, 2)), [4, 2]],
    ['another cell with a finger', (grid) => grid.longPress(grid.at(4, 2)), [4, 2]],
    ['the corner', (grid) => grid.rightPress('.sheet-left-top', {}), [0, 0]],
])('a right press on %s types the open text into its own cell first', async (_, press, selected) => {
    const grid = await mount('mine');
    await press(grid);
    expect([grid.open(), grid.value(0, 0), grid.selected()]).toEqual([[], 'mine', [selected]]);
});

// A menu would act on the cell selected before, as Delete row then deletes another row than the pressed one.
test.each<[string, (grid: Grid) => Promise<void>]>([
    ['a cell', (grid) => grid.rightPress(CELLS, grid.at(4, 2))],
    ['a cell with a finger', (grid) => grid.longPress(grid.at(4, 2))],
    ['a row header', (grid) => grid.rightPress('.sheet-row-header', { ...grid.at(4, 0), clientX: -5 })],
])('a right press on %s while a formula waits for its cells opens no menu and leaves the formula', async (_, press) => {
    const grid = await mount('=SUM(');
    await press(grid);
    expect([grid.text(), grid.open(), grid.batches, grid.selected(), menuRows()]).toEqual([
        '=SUM(',
        [0, 0],
        [],
        [[0, 0]],
        [],
    ]);
});

// WebKit takes the caret out of the formula on the way to the contextmenu event.
test.each(EDITORS)('a right press that takes the caret out of a formula in the %s puts it back', async (_, editor) => {
    const grid = await mount('=SUM(', { editor });
    const field = grid.find(editor);
    await grid.send(CELLS, 'mousedown', { ...grid.at(4, 2), button: 2 });
    document.getSelection()?.removeAllRanges();
    await grid.send(CELLS, 'contextmenu', { ...grid.at(4, 2), button: 2 });
    expect([grid.text(), grid.open(), grid.batches, menuRows()]).toEqual(['=SUM(', [0, 0], [], []]);
    expect([document.activeElement === field, selectionTextOffsets(field)]).toEqual([true, { start: 5, end: 5 }]);
});

test('a right press on the list of functions opens no menu and leaves the formula open', async () => {
    const grid = await mount('=SU');
    const row = document.querySelector('[data-radix-popper-content-wrapper] li');
    if (!row) throw new Error('no list of functions');
    await grid.send(row, 'contextmenu', { button: 2 });
    expect([grid.text(), grid.open(), grid.batches, menuRows()]).toEqual(['=SU', [0, 0], [], []]);
});

test('a right press beside a text its cell refuses opens no menu', async () => {
    const grid = await mount('mine', {
        records: {
            validation: { v: { ranges: [[0, 0, 0, 0]], order: 'a0', rule: { ...listRule(['yes', 'no']), reject: 1 } } },
        },
    });
    await grid.rightPress(CELLS, grid.at(4, 2));
    expect([grid.text(), grid.open(), grid.selected(), menuRows()]).toEqual(['mine', [0, 0], [[0, 0]], []]);
});

// The row of the text grows as it is stored, which moves the rows under the pointer.
test('a right press takes the row it was made on, also when storing the text moves it', async () => {
    const grid = await mount('one two three four five six seven', { looks: [['A1', { tb: '2' }]] });
    const before = grid.context().visibledatarow[0];
    await grid.rightPress(CELLS, grid.at(4, 2));
    expect(grid.context().visibledatarow[0]).toBeGreaterThan(before ?? 0);
    expect(grid.selected()).toEqual([[4, 2]]);
});

test("a right press in the open cell beside its text opens the open cell's menu", async () => {
    const grid = await mount('mine');
    await grid.rightPress('.sheet-input-box', grid.at(4, 2));
    expect([grid.open(), grid.selected(), menuRows().length > 0]).toEqual([[0, 0], [[0, 0]], true]);
});

test.each<[string, string, number[]]>([
    ['stores the text and selects that cell alone', 'mine', []],
    ['picks no cell for a waiting formula', '=SUM(', [0, 0]],
])("a Mac's Ctrl and a click on another cell %s", async (_, text, open) => {
    const grid = await mount(text);
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
    await grid.rightPress(CELLS, { ...grid.at(4, 2), button: 0, ctrlKey: true });
    const stored = open.length === 0;
    expect([grid.open(), grid.text(), grid.selected(), menuRows().length > 0]).toEqual([
        open,
        stored ? '' : text,
        [stored ? [4, 2] : [0, 0]],
        stored,
    ]);
});

test('Auto SUM after a right press elsewhere leaves the text typed before it', async () => {
    const grid = await mount('mine');
    await grid.rightPress(CELLS, grid.at(4, 2));
    await act(async () => {
        document
            .querySelector('[role="menu"]')
            ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await grid.openMenu('Insert');
    await openSubmenu('Auto SUM');
    await clickRow('Sum (SUM)');
    expect([grid.open(), grid.value(0, 0)]).toEqual([[4, 2], 'mine']);
});

test("Paste in the open cell's own menu lands the clipboard, and Enter types nothing over it", async () => {
    const grid = await mount('mine');
    spyOn(navigator.clipboard, 'read').mockResolvedValue([
        {
            presentationStyle: 'unspecified',
            types: ['text/plain'],
            getType: async (type) => new Blob(['pasted'], { type }),
        },
    ]);
    await grid.rightPress(CELL_EDITOR, grid.at(0, 0));
    await clickLabel('Paste');
    await waitUntil(() => grid.value(0, 0) === 'pasted', 'the paste landed');
    await grid.enter();
    expect(grid.value(0, 0)).toBe('pasted');
});

test('Split text stores the text just typed in the open cell first', async () => {
    const grid = await mount('a,b');
    await grid.openMenu('Data');
    await clickRow('Split text');
    expect([grid.open(), grid.value(0, 0)]).toEqual([[], 'a,b']);
});

const cellMenu = (grid: Grid) => grid.rightPress(CELL_EDITOR, grid.at(0, 0));
const editMenu = async (grid: Grid) => {
    await grid.openMenu('Edit');
    await openSubmenu('Delete');
};

// Enter on a cell with a tick box ticks it.
test.each<[string, string, (grid: Grid) => Promise<void>, string | boolean | null]>([
    ['Clear contents', "the open cell's own menu", cellMenu, null],
    ['Tick box', "the open cell's own menu", cellMenu, true],
    ['Clear contents', 'the Edit menu', editMenu, null],
    ['Tick box', 'the Insert menu', (grid) => grid.openMenu('Insert'), true],
    ['Copy', "the open cell's own menu", cellMenu, 'mine'],
    ['Cut', "the open cell's own menu", cellMenu, 'mine'],
    ['Cut', 'the Edit menu', (grid) => grid.openMenu('Edit'), 'mine'],
])('%s in %s stores the text first, and Enter leaves what it did', async (row, _, open, left) => {
    const grid = await mount('mine');
    Object.defineProperty(document, 'execCommand', { configurable: true, value: () => true });
    await open(grid);
    await clickLabel(row);
    await grid.shown();
    expect(grid.open()).toEqual([]);
    await grid.enter();
    expect(grid.value(0, 0)).toBe(left);
});

const fromMenu = (menu: string, row: string, submenu?: string) => async (grid: Grid) => {
    await grid.openMenu(menu);
    if (submenu) await openSubmenu(submenu);
    await clickLabel(row);
};
type Row = [string, (grid: Grid) => Promise<void>];
const fromCell = (row: string) => async (grid: Grid) => {
    await grid.rightPress(CELL_EDITOR, grid.at(0, 0));
    await clickLabel(row);
};
const fromTab = (row: string) => async (grid: Grid) => {
    await grid.send('[aria-current="true"][role="button"]', 'contextmenu', { button: 2 });
    await clickLabel(row);
};

// A press on the funnel opens the filter's menu and leaves the text open.
const fromFilter = (button: string) => async (grid: Grid) => {
    await grid.step((ctx) => {
        ctx.filterContextMenu = { x: 0, y: 0, col: 1 };
    });
    await act(async () =>
        [...document.querySelectorAll('button')].find(({ textContent }) => textContent === button)?.click(),
    );
};

const HOST_ROWS: Row[] = [
    ['Insert › Image', fromMenu('Insert', 'Image')],
    ['Insert › Comment', fromMenu('Insert', 'Comment')],
    ["Insert image in the open cell's own menu", fromCell('Insert image')],
    ['Data › Data validation', fromMenu('Data', 'Data validation')],
    ['Format › Conditional formatting', fromMenu('Format', 'Conditional formatting')],
];
const ROWS: Row[] = [
    ...HOST_ROWS,
    ['View › Freeze', fromMenu('View', 'Freeze to current row', 'Freeze')],
    ['Insert › Chart', fromMenu('Insert', 'Chart')],
    ['Edit › Paint format', fromMenu('Edit', 'Paint format')],
    ['Data › Clear filter', fromMenu('Data', 'Clear filter')],
];
const FILTER_ROWS: Row[] = [
    ["Apply in a filter's menu", fromFilter('Apply')],
    ["Clear filter in a filter's menu", fromFilter('Clear filter')],
];
// The right press that opens a tab's menu saves the text, so only a refused one is still open there.
const TAB_ROWS: Row[] = [
    ["Duplicate in a tab's menu", fromTab('Duplicate')],
    ["Hide in a tab's menu", fromTab('Hide')],
    ["Move right in a tab's menu", fromTab('Move right')],
    ["Delete in a tab's menu", fromTab('Delete')],
];
// A filter on column B, and a rule on A1 that takes only yes or no when `refused`.
async function mountRows(refused: boolean) {
    const asked = mock(() => {});
    const rule = { ...listRule(['yes', 'no']), reject: 1 as const };
    const grid = await mount('mine', {
        hooks: { onInsertImage: asked, onAddComment: asked, onOpenRules: asked },
        records: {
            filter: { f: { rect: [0, 1, 1, 1] } },
            ...(refused && { validation: { v: { ranges: [[0, 0, 0, 0]], order: 'a0', rule } } }),
        },
    });
    // A real worker answers in a later task, never within the click.
    const choose = async (row: Row[1]) => {
        workers.keep(true);
        await row(grid);
        await act(async () => workers.deliver());
        workers.keep(false);
        await grid.shown();
    };
    return { ...grid, asked, choose };
}

test.each([...ROWS, ...FILTER_ROWS])('%s stores the text being typed first', async (_, row) => {
    const grid = await mountRows(false);
    await grid.choose(row);
    expect([grid.open(), grid.value(0, 0)]).toEqual([[], 'mine']);
});

test.each(HOST_ROWS)('%s asks the host once the text is stored', async (_, row) => {
    const grid = await mountRows(false);
    let stored: unknown;
    grid.asked.mockImplementation(() => {
        stored = grid.value(0, 0);
    });
    await grid.choose(row);
    expect([grid.asked.mock.calls.length, stored]).toEqual([1, 'mine']);
});

test.each([...ROWS, ...FILTER_ROWS, ...TAB_ROWS])(
    '%s does nothing while a rule refuses the text, which stays open to fix',
    async (_, row) => {
        const grid = await mountRows(true);
        await grid.choose(row);
        expect([grid.text(), grid.open(), grid.batches]).toEqual(['mine', [0, 0], []]);
        // An open filter menu would take the grid's keys.
        const { painterSource, filterContextMenu } = grid.context();
        expect([painterSource, filterContextMenu, grid.asked.mock.calls.length]).toEqual([undefined, undefined, 0]);
        expect(document.querySelectorAll('[role="dialog"], [role="alertdialog"]').length).toBe(0);
    },
);

// Stored before its cell is text, 007 would be the number 7.
test('Plain text picked while a code is typed keeps its zeros', async () => {
    const grid = await mount('007');
    await grid.openMenu('Format');
    await openSubmenu('Number');
    await clickRow('Plain text');
    expect(grid.open()).toEqual([0, 0]);
    await grid.enter();
    expect(grid.value(0, 0)).toBe('007');
});
