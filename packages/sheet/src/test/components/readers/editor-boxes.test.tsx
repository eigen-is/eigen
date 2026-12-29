import { afterEach, beforeEach, expect, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { workers } from '../../workers';

installHappyDom();

afterEach(() => {
    workers.keep(false);
    workers.deliver();
});

const loads: [string, string | undefined][] = [];
beforeEach(() => {
    loads.length = 0;
    Object.defineProperty(document, 'fonts', {
        configurable: true,
        value: {
            load: async (font: string, text?: string) => {
                loads.push([font, text]);
                return [];
            },
            // A mounted grid watches the faces on the page, of which there are none.
            [Symbol.iterator]: () => [].values(),
        },
    });
});

const { act, createElement } = await import('react');
const { renderSheetDialog } = await import('../sheet-dialog');
const { NameBox } = await import('../../../components/FxEditor/NameBox');
const { FxEditor } = await import('../../../components/FxEditor');
const { InputBox } = await import('../../../components/SheetOverlay/InputBox');
const { SheetOverlay } = await import('../../../components/SheetOverlay');
const { useEditorSelectionStyle } = await import('../../../hooks/useEditorSelectionStyle');
const { getFontSet } = await import('../../../state');
const { mountWorkbook } = await import('../mounted-workbook');
const { workbookOf } = await import('../../book');
const { bookParams } = await import('./book-params');
type SheetSpec = import('../../book').SheetSpec;
type Selection = import('../../../state').Selection;
type RunStyle = import('../../../state').RunStyle;
type ReactNode = import('react').ReactNode;

const B3_C4: Selection = { row: [2, 3], column: [1, 2], row_focus: 2, column_focus: 1 };
const A1: Selection = { row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 };
const SERIF = { ff: 'Source Serif 4', bl: 1 as const, fs: 14 };

const render = (spec: SheetSpec, selection: Selection, box: ReactNode, editing = false) =>
    renderSheetDialog(
        () => {},
        {
            ...bookParams(workbookOf(spec)),
            selections: [selection],
            editingCellPosition: editing ? [selection.row[0], selection.column[0]] : [],
            allowEdit: true,
        },
        () => box,
    );

const nameBox = () => document.querySelector('[dir="ltr"]')?.textContent;

test("the name box names a merge's top-left cell alone", async () => {
    await render({ merges: ['B3:C4'] }, B3_C4, createElement(NameBox));
    expect(nameBox()).toBe('B3');
});

test('the name box names a whole column whose first cell starts a merge, not that cell', async () => {
    const columns: Selection = { row: [0, 99], column: [3, 4], row_focus: 0, column_focus: 3, column_select: true };
    await render({ merges: ['D1:E1'] }, columns, createElement(NameBox));
    expect(nameBox()).toBe('D:E');
});

// A whole line's end moves as the grid grows under a scroll, and a screen reader would read each new name.
test('the name box names a whole column by its letter, without the row it ends at', async () => {
    const column: Selection = { row: [0, 99], column: [3, 3], row_focus: 0, column_focus: 3, column_select: true };
    await render({}, column, createElement(NameBox));
    expect(nameBox()).toBe('D:D');
});

test('the name box names rows a header selected across a merge in their first cell by their numbers', async () => {
    const rows: Selection = { row: [2, 3], column: [0, 25], row_focus: 2, column_focus: 0, row_select: true };
    await render({ merges: ['A3:B4'] }, rows, createElement(NameBox));
    expect(nameBox()).toBe('3:4');
});

test('the name box names the whole sheet by the columns of the grid', async () => {
    const all: Selection = { row: [0, 99], column: [0, 25], row_focus: 0, column_focus: 0 };
    await render({}, { ...all, row_select: true, column_select: true }, createElement(NameBox));
    expect(nameBox()).toBe('A:XFD');
});

test('the name box names the selection where the book holds no merge', async () => {
    await render({}, B3_C4, createElement(NameBox));
    expect(nameBox()).toBe('B3:C4');
});

// The last box of an id: the harness mounts a stand-in cell editor ahead of the grid.
function type(id: string, text: string) {
    const input = [...document.querySelectorAll(`#${id}`)].at(-1);
    if (!input) throw new Error(`no ${id}`);
    input.innerHTML = text;
    act(() => {
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

test("typing into the cell editor loads the font of the cell's look", async () => {
    await render({ looks: [['A1', SERIF]] }, A1, createElement(InputBox), true);
    type('sheet-rich-text-editor', '你好');
    expect(loads).toContainEqual([getFontSet(SERIF), '你好']);
});

test("typing into the fx box loads the font of the cell's look", async () => {
    await render({ looks: [['A1', SERIF]] }, A1, createElement(FxEditor), true);
    type('sheet-functionbox-cell', '你好');
    expect(loads).toContainEqual([getFontSet(SERIF), '你好']);
});

// The editor opens while the worker's posts are kept back, so the rule's answer lands only once they are delivered.
test("the open cell editor takes a formula rule's color once its answer lands", async () => {
    const grid = await mountWorkbook(
        [
            {
                cells: { A1: 1 },
                records: {
                    conditionalFormat: {
                        r: {
                            type: 'default',
                            order: 'a0',
                            look: { fc: '#ff0000' },
                            conditionName: 'formula',
                            conditionValue: ['=RC>0'],
                            ranges: [[0, 0, 0, 0]],
                        },
                    },
                },
            },
        ],
        () => null,
    );
    await waitUntil(() => !grid.context().loading && !grid.context().computing, 'the book settled');
    workers.keep(true);
    await act(async () => {
        grid.find('.sheet-overlay').dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }));
    });
    const color = () => grid.find('.sheet-input-box-inner').style.color;
    expect(color()).toBe('');
    await act(async () => {
        workers.keep(false);
        workers.deliver();
    });
    await waitUntil(() => color() === '#ff0000', "the rule's color");
});

let caret: RunStyle | null = null;
function CaretProbe() {
    caret = useEditorSelectionStyle();
    return null;
}

test("the caret style in an open plain cell is the cell's look", async () => {
    await render({ looks: [['A1', SERIF]] }, A1, createElement(CaretProbe), true);
    const input = document.getElementById('sheet-rich-text-editor');
    if (!input) throw new Error('no editor');
    await act(async () => {
        input.textContent = 'abc';
        const range = document.createRange();
        range.setStart(input.firstChild ?? input, 1);
        range.collapse(true);
        document.getSelection()?.removeAllRanges();
        document.getSelection()?.addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
    });
    expect(caret).toMatchObject({ bl: 1, ff: 'Source Serif 4', fs: 14 });
});

test('the screen reader hears the focus cell as the book shows it', async () => {
    await render({ cells: { A1: 0.25 }, looks: [['A1', { fa: '0%' }]] }, A1, createElement(SheetOverlay));
    expect(document.getElementById('sr-selection')?.textContent).toBe('A. 1 25%');
});

const heard = () => document.getElementById('sr-selection')?.textContent;

test('the screen reader names a selected merge by its top-left cell, as the name box does', async () => {
    await render({ merges: ['B3:C4'] }, B3_C4, createElement(SheetOverlay));
    expect(heard()).toBe('B. 3 ');
});

test('the screen reader names rows selected across a merge in their first cell by their numbers', async () => {
    const rows: Selection = { row: [2, 3], column: [0, 25], row_focus: 2, column_focus: 0, row_select: true };
    await render({ merges: ['A3:B4'] }, rows, createElement(SheetOverlay));
    expect(heard()).toBe('Rows 3 to 4 ');
});

test.each([
    ['grew', 1],
    ['shrank', 5],
])('the dashed frame of a copied column ends with the grid that %s since', async (_, rowAtCopy) => {
    await renderSheetDialog(
        () => {},
        {
            ...bookParams(workbookOf({})),
            visibledatarow: [20, 40, 60],
            visibledatacolumn: [70, 140],
            formulaRangeSelections: [{ row: [0, rowAtCopy], column: [1, 1], column_select: true }],
        },
        () => createElement(SheetOverlay),
    );
    const frame = document.querySelector<HTMLElement>('.sheet-selection-copy');
    expect([frame?.style.top, frame?.style.height]).toEqual(['0px', '59px']);
});
