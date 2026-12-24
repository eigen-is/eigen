// The rule panel's list on a real grid: the winner comes first, the rules on the selection are marked, pointing at a
// rule outlines it, and each button is one edit that leaves the focus on a row that is still there.

import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { DataValidationRule } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, Rect } from '@workspace/lib/sheets/ops';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { listRule, sourceRule, tickBox } from '../../state/factories/validations';

installHappyDom();

const { act, createElement, useContext, useState } = await import('react');
const { LayoutContext } = await import('@workspace/ui/components/layout/app');
const { useWorkbook } = await import('../../../context');
const { mountWorkbook } = await import('../mounted-workbook');
const { RulesPanel } = await import('../../../components');

type RulesKind = import('../../../state').RulesKind;
type SheetSpec = import('../../book').SheetSpec;

const greaterThan = (value: string, order: string, ...ranges: Rect[]): ConditionalFormatRecord => ({
    type: 'default',
    ranges,
    order,
    look: { bg: '#d0fae5' },
    conditionName: 'greaterThan',
    conditionValue: [value],
});

const FORMATS: SheetSpec = {
    id: 's1',
    name: 'One',
    cells: { A1: 1, A2: 2 },
    records: {
        conditionalFormat: {
            low: greaterThan('1', 'a0', [0, 0, 3, 0]),
            mid: greaterThan('2', 'a1', [0, 1, 3, 1], [6, 1, 6, 1]),
            top: greaterThan('3', 'a2', [0, 0, 1_048_575, 0]),
        },
    },
};

const scrolled: string[] = [];
const scroll = Element.prototype.scrollIntoView;
beforeEach(() => {
    scrolled.length = 0;
    Element.prototype.scrollIntoView = function recordScroll() {
        scrolled.push(this.textContent ?? '');
    };
});
afterEach(() => {
    Element.prototype.scrollIntoView = scroll;
});

type Shown = { hidden?: boolean; isMobile?: boolean };
type HostProps = { kind: RulesKind; shown: Shown; closed: unknown[]; host: { show?: (next: Shown) => void } };

function Host({ kind, shown, closed, host }: HostProps) {
    const layout = useContext(LayoutContext);
    const [{ hidden = false, isMobile = false }, setShown] = useState(shown);
    host.show = setShown;
    // A menu opens the panel, and there is none before the workbook has loaded.
    if (useWorkbook((c) => c.loading)) return null;
    const panel = createElement(RulesPanel, { kind, hidden, onKindChange: (next) => closed.push(next) });
    return createElement(LayoutContext.Provider, { value: { ...layout, isMobile } }, panel);
}

// Compared here, as a failed toBe on elements prints the whole document.
const focused = (element: Element | null) => document.activeElement === element;

async function mount(specs: SheetSpec[], kind: RulesKind, shown: Shown = {}) {
    const closed: unknown[] = [];
    const host: HostProps['host'] = {};
    const grid = await mountWorkbook(specs, () => createElement(Host, { kind, shown, closed, host }));
    const column = grid.find('[data-slot="detail-column"]');
    const rows = () => [...column.querySelectorAll('li')];
    const button = (name: string, row?: number) => {
        const within: ParentNode = row === undefined ? column : rows()[row];
        const found = [...within.querySelectorAll('button')].find(
            (each) => each.getAttribute('aria-label') === name || each.textContent === name,
        );
        if (!found) throw new Error(`no ${name} button`);
        return found;
    };
    return {
        ...grid,
        column,
        closed,
        show: (next: Shown) => act(async () => host.show?.(next)),
        rows,
        texts: () => rows().map((row) => [...row.querySelectorAll('.truncate')].map((line) => line.textContent)),
        button,
        click: (name: string, row?: number) =>
            act(async () => {
                button(name, row).focus();
                button(name, row).click();
            }),
        // React hears enter and leave through over and out.
        point: (row: number, type: 'mouseover' | 'mouseout') =>
            act(async () => {
                rows()[row].dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget: document.body }));
            }),
        outlines: () => grid.container.querySelectorAll('.sheet-selection-copy').length,
    };
}

test('the rule that wins is first, with what it says and its ranges', async () => {
    const panel = await mount([FORMATS], 'conditionalFormat');
    expect(panel.texts()).toEqual([
        ['Greater than 3', 'A:A'],
        ['Greater than 2', 'B1:B4, B7'],
        ['Greater than 1', 'A1:A4'],
    ]);
    // A cut-off line is read whole from its title.
    expect([...panel.rows()[1].querySelectorAll('[title]')].map((line) => line.getAttribute('title'))).toEqual([
        'Greater than 2',
        'B1:B4, B7',
    ]);
    expect(panel.find('p').textContent).toBe('The top rule wins. Marked rules are on the selected cells.');
});

test('a validation rule says its type and its condition, and has no order to change', async () => {
    const rules = {
        v1: listRule(['Open', 'Done']),
        v2: sourceRule('s2', [0, 0, 8, 0]),
        v3: tickBox(),
        v4: { type: 'number', condition: 'between', values: [1, 10] },
        v5: { type: 'text', match: 'notContains', text: 'spam' },
    } satisfies Record<string, DataValidationRule>;
    const records = Object.fromEntries(
        Object.entries(rules).map(([id, rule], at) => [
            id,
            { ranges: [[at, 0, at, 0] satisfies Rect], order: `a${at}`, rule },
        ]),
    );
    const panel = await mount(
        [
            { id: 's1', name: 'One', records: { validation: records } },
            { id: 's2', name: 'Data' },
        ],
        'validation',
    );
    expect(panel.texts().map(([summary]) => summary)).toEqual([
        'Text does not contain spam',
        'Number between 1 and 10',
        'Tick box',
        'Drop-down from Data!A1:A9',
        'Drop-down: Open, Done',
    ]);
    expect(() => panel.button('Move up', 0)).toThrow();
    expect(panel.find('p').textContent).toBe('Marked rules are on the selected cells.');
});

test.each<[RulesKind, boolean[]]>([
    ['conditionalFormat', [true, true, true]],
    ['validation', [false]],
])('the swatches of %s rules are on paper: %p', async (kind, expected) => {
    const ranges: Rect[] = [[0, 0, 3, 0]];
    const sheet: SheetSpec = {
        id: 's1',
        name: 'One',
        records: {
            conditionalFormat: {
                highlight: greaterThan('1', 'a0', ...ranges),
                scale: {
                    ranges,
                    type: 'colorGradation',
                    order: 'a1',
                    stops: [
                        { color: '#ffffff', at: 'min' },
                        { color: '#ff0000', at: 'max' },
                    ],
                },
                bar: { ranges, type: 'dataBar', order: 'a2', color: '#ff0000' },
            },
            validation: { v: { ranges, order: 'a0', rule: tickBox() } },
        },
    };
    const panel = await mount([sheet], kind);
    const swatches = panel.rows().map((row) => row.querySelector('button')?.firstElementChild);
    expect(swatches.map((swatch) => swatch?.matches('.eigen-paper.bg-background'))).toEqual(expected);
});

test('only the rows on the selection are marked, and a new selection scrolls the first into view', async () => {
    const panel = await mount([FORMATS], 'conditionalFormat');
    const marked = () => panel.rows().map((row) => row.querySelector('button')?.getAttribute('aria-current'));
    await panel.pressCell(1, 1);
    expect(marked()).toEqual([null, 'true', null]);
    expect(scrolled.at(-1)).toContain('Greater than 2');
    await panel.pressCell(1, 0);
    expect(marked()).toEqual(['true', null, 'true']);
    expect(scrolled.at(-1)).toContain('Greater than 3');
    const { length } = scrolled;
    await panel.pressCell(1, 3);
    expect(marked()).toEqual([null, null, null]);
    expect(scrolled).toHaveLength(length);
});

test('a move is one edit, and a row moved to an end keeps the focus', async () => {
    const panel = await mount([FORMATS], 'conditionalFormat');
    expect(panel.button('Move up', 0).disabled).toBe(true);
    expect(panel.button('Move down', 2).disabled).toBe(true);
    await panel.click('Move up', 1);
    expect(panel.texts().map(([summary]) => summary)).toEqual(['Greater than 2', 'Greater than 3', 'Greater than 1']);
    expect(panel.batches).toHaveLength(1);
    expect(focused(panel.rows()[0].querySelector('button'))).toBe(true);
});

test('a delete is one edit and hands the focus on: the next row, the one before, then Add rule', async () => {
    const panel = await mount([FORMATS], 'conditionalFormat');
    const summaries = () => panel.texts().map(([summary]) => summary);
    await panel.click('Delete rule', 1);
    expect(summaries()).toEqual(['Greater than 3', 'Greater than 1']);
    expect(panel.batches).toHaveLength(1);
    expect(focused(panel.rows()[1].querySelector('button'))).toBe(true);
    await panel.click('Delete rule', 1);
    expect(focused(panel.rows()[0].querySelector('button'))).toBe(true);
    await panel.click('Delete rule', 0);
    expect(panel.batches).toHaveLength(3);
    expect(panel.column.textContent).toContain('No rules on this sheet');
    expect(document.activeElement?.textContent).toBe('Add rule');
});

test('Remove all is one edit', async () => {
    const panel = await mount([FORMATS], 'conditionalFormat');
    await panel.click('Remove all');
    expect(panel.rows()).toHaveLength(0);
    expect(panel.batches).toHaveLength(1);
    expect(panel.batches[0]).toHaveLength(3);
});

test('pointing at a row outlines its ranges, a whole column too, and leaving clears them', async () => {
    const panel = await mount([FORMATS], 'conditionalFormat');
    expect(panel.outlines()).toBe(0);
    await panel.point(1, 'mouseover');
    expect(panel.context().ruleOutline).toEqual({
        sheetId: 's1',
        ranges: [
            [0, 1, 3, 1],
            [6, 1, 6, 1],
        ],
    });
    expect(panel.outlines()).toBe(2);
    await panel.point(1, 'mouseout');
    expect(panel.context().ruleOutline).toBeUndefined();
    // Past the last line laid out no box can be placed, so the outline stops there.
    await panel.point(0, 'mouseover');
    expect(panel.outlines()).toBe(1);
    await panel.click('Delete rule', 0);
    expect(panel.context().ruleOutline?.ranges).not.toContainEqual([0, 0, 1_048_575, 0]);
});

test('an outline is drawn on its own sheet alone, and up to 100 ranges', async () => {
    const many = Array.from({ length: 150 }, (_, at): Rect => [at % 25, at % 6, at % 25, at % 6]);
    const sheet: SheetSpec = {
        id: 's1',
        name: 'One',
        records: { conditionalFormat: { f: greaterThan('1', 'a0', ...many) } },
    };
    const panel = await mount([sheet, { id: 's2', name: 'Two' }], 'conditionalFormat');
    await panel.point(0, 'mouseover');
    expect(panel.outlines()).toBe(100);
    await panel.step((ctx) => {
        ctx.ruleOutline = { sheetId: 's2', ranges: [[0, 0, 0, 0]] };
    });
    expect(panel.outlines()).toBe(0);
});

test('a rule that names a range twice outlines it twice, and leaves none behind', async () => {
    const panel = await mount([FORMATS], 'conditionalFormat');
    const outline = (...ranges: Rect[]) =>
        panel.step((ctx) => {
            ctx.ruleOutline = { sheetId: 's1', ranges };
        });
    const counts: number[] = [];
    for (const ranges of [
        [
            [0, 0, 0, 0],
            [0, 0, 0, 0],
        ],
        [[1, 1, 1, 1]],
        [],
    ] satisfies Rect[][]) {
        await outline(...ranges);
        counts.push(panel.outlines());
    }
    expect(counts).toEqual([2, 1, 0]);
});

test('a click on a row leaves the selection alone', async () => {
    const panel = await mount([FORMATS], 'conditionalFormat');
    await panel.pressCell(2, 3);
    const { selections } = panel.context();
    await act(async () => panel.rows()[1].querySelector('button')?.click());
    expect(panel.context().selections?.map(({ row, column }) => [row, column])).toEqual(
        selections?.map(({ row, column }) => [row, column]),
    );
    expect(panel.batches).toEqual([]);
});

test('a hidden panel outlines nothing and leaves Esc alone, and closes on it once shown', async () => {
    const panel = await mount([FORMATS], 'conditionalFormat');
    const pressEscape = () =>
        act(async () => {
            document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        });
    await panel.point(1, 'mouseover');
    await panel.show({ hidden: true });
    expect(panel.context().ruleOutline).toBeUndefined();
    expect(panel.rows()).toHaveLength(0);
    await pressEscape();
    expect(panel.closed).toEqual([]);
    await panel.show({ hidden: false });
    await pressEscape();
    expect(panel.closed).toEqual([null]);
});

test('on a phone the panel lies over the workbook, with a back instead of the X', async () => {
    const panel = await mount([FORMATS], 'conditionalFormat', { isMobile: true });
    expect(panel.column.parentElement?.className).toBe('absolute inset-0');
    expect(() => panel.button('Close')).toThrow();
    await panel.click('Conditional formatting');
    expect(panel.closed).toEqual([null]);
});
