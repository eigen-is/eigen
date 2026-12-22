// A rule's range field on a real grid: while it is active it takes each new selection and keeps the focus and what it
// holds through everything that is no pick, such as a peer's edit, a sheet that opens or a panel that hides.

import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { tickBox } from '../../state/factories/validations';

installHappyDom();

const { act, createElement, useContext, useState } = await import('react');
const { DetailColumn, LayoutContext } = await import('@workspace/ui/components/layout/app');
const { mountWorkbook } = await import('../mounted-workbook');
const { RangeField } = await import('../../../components/RulesPanel/range-field');
const { LinkEditDialog } = await import('../../../components/LinkEditCard/LinkEditDialog');
const { useDialog } = await import('../../../hooks/useDialog');
const { changeSheet, revealSearchMatch } = await import('../../../state');

type SheetSpec = import('../../book').SheetSpec;

const SPECS: SheetSpec[] = [
    {
        id: 's1',
        name: 'One',
        cells: { A1: false, A2: 'x' },
        records: {
            validation: {
                v1: {
                    ranges: [[0, 0, 0, 0] as const].map(([a, b, c, d]): [number, number, number, number] => [
                        a,
                        b,
                        c,
                        d,
                    ]),
                    order: 'a0',
                    rule: tickBox(),
                },
            },
        },
    },
    { id: 's2', name: 'Two' },
];

type Options = { several?: boolean; isMobile?: boolean };

const NEW_LINK = createElement(LinkEditDialog, {
    link: {
        sheetId: 's1',
        r: 0,
        c: 0,
        rc: '0_0',
        originText: '',
        originType: 'range',
        originAddress: '',
        position: { left: 0, top: 0, right: 74, bottom: 20 },
        isEditing: true,
    },
});

type Host = { hide?: (hidden: boolean) => void; openLink?: () => void };

// A rule's two range fields in a panel's column with a button after them, and a find bar outside the column.
function Form({ options, host }: { options: Options; host: Host }) {
    const layout = useContext(LayoutContext);
    const { isMobile = false, several = true } = options;
    const [text, setText] = useState('D4');
    const [source, setSource] = useState('');
    const [hidden, setHidden] = useState(false);
    const { showDialog } = useDialog();
    host.hide = setHidden;
    host.openLink = () => showDialog(NEW_LINK);
    const shared = { sheetId: 's1', hidden };
    const column = createElement(
        DetailColumn,
        { width: 'panel', children: null },
        createElement(RangeField, {
            ...shared,
            label: 'Apply to',
            value: text,
            onChange: setText,
            several,
        }),
        createElement(RangeField, {
            ...shared,
            label: 'Source',
            value: source,
            onChange: setSource,
            several: false,
        }),
        createElement('button', { type: 'button' }, 'Done'),
    );
    const findBar = createElement('input', { 'aria-label': 'Find' });
    return createElement(LayoutContext.Provider, { value: { ...layout, isMobile } }, column, findBar);
}

// Compared here, as a failed toBe on elements prints the whole document.
const focused = (element: Element | null) => document.activeElement === element;

async function mount(options: Options = {}) {
    const host: Host = {};
    const grid = await mountWorkbook(SPECS, () => createElement(Form, { options, host }));
    const [field, source] = grid.container.querySelectorAll<HTMLInputElement>('[data-slot="detail-column"] input');
    const done = [...grid.container.querySelectorAll('button')].find(({ textContent }) => textContent === 'Done');
    return {
        ...grid,
        field,
        source,
        done,
        hide: (hidden: boolean) => act(async () => host.hide?.(hidden)),
        openLink: () => act(async () => host.openLink?.()),
        // A button of the dialog that is open.
        clickInDialog: (name: string) =>
            act(async () => {
                const buttons = [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')];
                buttons.find((each) => (each.getAttribute('aria-label') ?? each.textContent) === name)?.click();
            }),
        pressPointer: (selector: string) =>
            act(async () => {
                grid.find(selector).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
            }),
        focus: (element?: HTMLElement) => act(async () => element?.focus()),
        open: (sheetId: string) => grid.step((ctx) => changeSheet(ctx, sheetId)),
    };
}

test('a press fills the active field, which keeps the focus, and ticks no box', async () => {
    const grid = await mount();
    await grid.focus(grid.field);
    expect(grid.field.value).toBe('D4');
    await grid.pressCell(2, 1);
    expect(grid.field.value).toBe('B3');
    await grid.dragCells([0, 0], [3, 1]);
    expect(grid.field.value).toBe('A1:B4');
    await grid.pressCell(6, 3, { metaKey: true });
    expect(grid.field.value).toBe('A1:B4, D7');
    expect(focused(grid.field)).toBe(true);
    expect(grid.source.value).toBe('');
    expect(grid.batches).toEqual([]);
});

test('a press on the cell that is already selected fills the active field too', async () => {
    const grid = await mount();
    await grid.pressCell(2, 1);
    await grid.focus(grid.field);
    expect(grid.field.value).toBe('D4');
    await grid.pressCell(2, 1);
    expect(grid.field.value).toBe('B3');
    await grid.focus(grid.source);
    await grid.open('s2');
    expect(grid.source.value).toBe('');
    // The sheet opens on A1.
    await grid.pressCell(0, 0);
    expect(grid.source.value).toBe('Two!A1');
});

test('a press leaves a field that is not active as it is', async () => {
    const grid = await mount();
    await grid.pressCell(2, 1);
    expect(grid.field.value).toBe('D4');
    expect(grid.context().pickingRange).toBeUndefined();
});

test('a press on a header picks its whole line', async () => {
    const grid = await mount();
    await grid.focus(grid.field);
    expect(grid.field.value).toBe('D4');
    await grid.pressColumn(1);
    expect(grid.field.value).toBe('B:B');
});

test('a field of one range takes the last, and names another sheet', async () => {
    const grid = await mount();
    await grid.focus(grid.source);
    await grid.pressCell(2, 1);
    await grid.pressCell(4, 1, { metaKey: true });
    expect(grid.source.value).toBe('B5');
    await grid.open('s2');
    // The sheet opens on its own old selection, which nobody picked.
    expect(grid.source.value).toBe('B5');
    await grid.pressCell(2, 2);
    expect(grid.source.value).toBe('Two!C3');
});

test('a field of several ranges ignores another sheet', async () => {
    const grid = await mount();
    await grid.focus(grid.field);
    await grid.pressCell(2, 1);
    await grid.open('s2');
    await grid.pressCell(4, 4);
    await grid.open('s1');
    expect(grid.field.value).toBe('B3');
    await grid.pressCell(3, 1);
    expect(grid.field.value).toBe('B4');
});

test('another control of the panel ends the pick, and a second range field takes it over', async () => {
    const grid = await mount();
    await grid.focus(grid.field);
    await grid.focus(grid.source);
    expect(grid.context().pickingRange).toBe(true);
    await grid.pressCell(2, 1);
    expect([grid.field.value, grid.source.value]).toEqual(['D4', 'B3']);
    await act(async () => {
        grid.done?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    expect(grid.context().pickingRange).toBeUndefined();
    await grid.pressCell(3, 1);
    expect(grid.source.value).toBe('B3');
});

test('a press on the field picks again after one elsewhere that left it the focus, such as on a scrollbar', async () => {
    const grid = await mount();
    await grid.focus(grid.field);
    await grid.pressPointer('[data-slot="detail-column"]');
    expect(grid.context().pickingRange).toBeUndefined();
    expect(focused(grid.field)).toBe(true);
    await grid.pressPointer('[data-slot="detail-column"] input');
    await grid.pressCell(2, 1);
    expect(grid.field.value).toBe('B3');
});

test('a match the find bar selects leaves the range, as the pick ended with the focus in the bar', async () => {
    const grid = await mount();
    await grid.focus(grid.field);
    await grid.focus(grid.find('[aria-label="Find"]'));
    await grid.step((ctx, apply) => revealSearchMatch(ctx, apply, { sheetId: 's1', r: 1, c: 0 }));
    expect(grid.context().selections).toMatchObject([{ row: [1, 1], column: [0, 0] }]);
    expect(grid.field.value).toBe('D4');
});

test.each([
    ['the formula bar', '#sheet-functionbox-cell'],
    ['a menu', '[role="menubar"] [role="menuitem"]'],
    ['the find bar', '[aria-label="Find"]'],
])('a press on %s ends the pick', async (_what, selector) => {
    const grid = await mount();
    await grid.focus(grid.field);
    await grid.pressPointer(selector);
    expect(grid.context().pickingRange).toBeUndefined();
});

test('the pick goes on while the focus or a press is on the grid, its headers or the sheet tabs', async () => {
    const grid = await mount();
    await grid.focus(grid.field);
    await grid.focus(grid.find('#sheet-rich-text-editor'));
    const tab = '.app-statusbar [role="button"]';
    for (const place of ['.sheet-cell-table', '.sheet-col-header', '.sheet-row-header', tab]) {
        await grid.pressPointer(place);
    }
    await grid.focus(grid.find(tab));
    expect(grid.context().pickingRange).toBe(true);
    await grid.pressCell(2, 1);
    expect(grid.field.value).toBe('B3');
});

test("a link's range picker that closes leaves a field the next focus picks in again", async () => {
    const grid = await mount();
    await grid.focus(grid.field);
    await grid.openLink();
    await grid.clickInDialog('Select cell range');
    expect(grid.context().pickingRange).toBe(true);
    await grid.clickInDialog('Cancel');
    await grid.clickInDialog('Cancel');
    expect(grid.context().pickingRange).toBeUndefined();
    await grid.focus(grid.field);
    expect(grid.context().pickingRange).toBe(true);
    await grid.pressCell(2, 1);
    expect(grid.field.value).toBe('B3');
});

test('the hint and every field stay in their place as the pick ends, or the press that ends it would miss', async () => {
    const grid = await mount();
    await grid.focus(grid.field);
    const column = grid.find('[data-slot="detail-column"]');
    const drawn = () => [...column.querySelectorAll('[data-slot]')].map((part) => part.getAttribute('data-slot'));
    const before = drawn();
    const hints = () => [...column.querySelectorAll('[data-slot="field-description"]')].map((each) => each.textContent);
    expect(hints()).toEqual(['Click here, then drag on the grid', 'Click here, then drag on the grid']);
    await act(async () => {
        grid.done?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    expect(grid.context().pickingRange).toBeUndefined();
    expect(drawn()).toEqual(before);
    expect(hints()).toHaveLength(2);
});

test("a peer's row resize leaves a typed range", async () => {
    const grid = await mount();
    await grid.pressCell(2, 1);
    await grid.focus(grid.field);
    const before = grid.context().selections;
    await grid.peers({
        g: 0,
        now: 45_000,
        seed: 1,
        ops: [{ kind: 'format', sheet: 's1', lines: 'rows', spans: [[0, 0]], set: { size: 60 } }],
    });
    expect(grid.context().selections).not.toBe(before);
    expect(grid.field.value).toBe('D4');
});

test('a hidden field picks nothing, and goes on with what it held once it is back', async () => {
    const grid = await mount();
    await grid.focus(grid.field);
    await grid.pressCell(2, 1);
    await grid.hide(true);
    expect(grid.context().pickingRange).toBeUndefined();
    await grid.pressCell(4, 1);
    expect(grid.field.value).toBe('B3');
    await grid.hide(false);
    expect(grid.field.value).toBe('B3');
    await grid.pressCell(5, 1);
    expect(grid.field.value).toBe('B6');
});

test('a phone field only types', async () => {
    const grid = await mount({ isMobile: true });
    await grid.focus(grid.field);
    expect(grid.context().pickingRange).toBeUndefined();
    expect(grid.container.querySelector('[aria-label="Select cell range"]')).toBeNull();
    expect(grid.container.querySelector('[data-slot="field-description"]')).toBeNull();
});
