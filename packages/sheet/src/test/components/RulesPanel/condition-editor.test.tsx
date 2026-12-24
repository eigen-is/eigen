import { expect, mock, test } from 'bun:test';
import type { ScaleStop } from '@workspace/lib/sheets';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { Batch, ConditionalFormatRecord, Op, Rect } from '@workspace/lib/sheets/ops';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pressEnter } from '@workspace/ui/test/press-enter';
import { isMatch } from 'es-toolkit/compat';
import { BAR_PRESETS, STYLE_PRESETS } from '../../../state/modules/condition-draft';
import { workbookOf } from '../../book';
import { documentOf } from '../../document';
import { tickBox } from '../../state/factories/validations';

installHappyDom();

const { act, createElement, useContext, useState } = await import('react');
const { LayoutContext } = await import('@workspace/ui/components/layout/app');
const { useWorkbook } = await import('../../../context');
const { mountWorkbook } = await import('../mounted-workbook');
const { RulesPanel, Workbook } = await import('../../../components');
const { changeSheet } = await import('../../../state');
const { byCell } = await import('../../cell-styles');
const { conditionalStyles } = await import('../../../state/modules/condition-format');
const { nextRuleOrder } = await import('@workspace/lib/sheets');

type RulesKind = import('../../../state').RulesKind;
type Context = import('../../../state').Context;
type SheetSpec = import('../../book').SheetSpec;

// A three-stop scale's stops, the lowest value's color first.
const stopsOf = (min: string, middle: string, max: string): ScaleStop[] => [
    { color: min, at: 'min' },
    { color: middle, at: { percentile: 50 } },
    { color: max, at: 'max' },
];

// An imported rule: its value is a number and it names no text color.
const IMPORTED: ConditionalFormatRecord = {
    type: 'default',
    ranges: [[1, 1, 5, 1]],
    order: 'a0',
    look: { bg: '#d0fae5' },
    conditionName: 'greaterThanOrEqual',
    conditionValue: [5],
};
const SCALE: Extract<ConditionalFormatRecord, { type: 'colorGradation' }> = {
    type: 'colorGradation',
    ranges: [[0, 0, 3, 0]],
    order: 'a1',
    stops: stopsOf('#111111', '#222222', '#333333'),
};
const TICK_BOX = tickBox();

const sheetWith = (conditionalFormat: Record<string, ConditionalFormatRecord>): SheetSpec[] => [
    {
        id: 's1',
        name: 'One',
        cells: { B2: 5 },
        records: {
            conditionalFormat,
            // Later in order than every conditional format.
            validation: { v: { ranges: [[8, 8, 8, 8] satisfies Rect], order: 'a9', rule: TICK_BOX } },
        },
    },
    { id: 's2', name: 'Two' },
];

type HostState = { kind: RulesKind; hidden: boolean; isMobile: boolean; mounted: boolean };
type HostProps = {
    asked: (RulesKind | null)[];
    host: { set?: (next: Partial<HostState>) => void };
    // Every version the app drew, with the rules of the first sheet then, as a book reads later edits too.
    versions: { draftRule: Context['draftRule']; rules: number }[];
};

// The app around the panel: it opens it on a loaded workbook, and shows the kind it is told.
function Host({ asked, host, versions }: HostProps) {
    const layout = useContext(LayoutContext);
    // The whole Context, so the Host renders every version.
    const context = useWorkbook((c) => c);
    const rules = context.book.sheet('s1')?.records('conditionalFormat').size ?? 0;
    versions.push({ draftRule: context.draftRule, rules });
    const [{ kind, hidden, isMobile, mounted }, setState] = useState<HostState>({
        kind: 'conditionalFormat',
        hidden: false,
        isMobile: false,
        mounted: true,
    });
    const set = (next: Partial<HostState>) => setState((held) => ({ ...held, ...next }));
    host.set = set;
    if (context.loading || !mounted) return null;
    const onKindChange = (next: RulesKind | null) => {
        asked.push(next);
        set(next ? { kind: next } : { mounted: false });
    };
    const panel = createElement(RulesPanel, { kind, hidden, onKindChange });
    return createElement(LayoutContext.Provider, { value: { ...layout, isMobile } }, panel);
}

const labelOf = (element: Element) => element.getAttribute('aria-label') ?? element.textContent;

async function mount(rules: Record<string, ConditionalFormatRecord> = {}) {
    const asked: HostProps['asked'] = [];
    const host: HostProps['host'] = {};
    const versions: HostProps['versions'] = [];
    const grid = await mountWorkbook(sheetWith(rules), () => createElement(Host, { asked, host, versions }), {
        onOpenRules: (kind) => host.set?.({ kind, mounted: true }),
    });
    // The last one of its name, so a question over the panel is answered first.
    const button = (name: string) => {
        const found = [...document.querySelectorAll('button')].filter((each) => labelOf(each) === name).at(-1);
        if (!found) throw new Error(`no ${name} button`);
        return found;
    };
    const click = (name: string) =>
        act(async () => {
            button(name).focus();
            button(name).click();
        });
    const texts = (selector: string) => [...document.querySelectorAll(selector)].map((each) => each.textContent);
    return {
        ...grid,
        asked,
        versions,
        // Waits for the draft the grid paints to hold `part`, or for none.
        preview: (part: Partial<ConditionalFormatRecord> | undefined) =>
            waitUntil(
                () => {
                    const rule = grid.context().draftRule?.rule;
                    return part ? rule !== undefined && isMatch(rule, part) : rule === undefined;
                },
                `a preview of ${JSON.stringify(part)}`,
            ),
        set: (next: Partial<HostState>) => act(async () => host.set?.(next)),
        button,
        click,
        rows: () => texts('[data-slot="detail-column"] li .truncate'),
        // Opens the rule of a row by what the row says.
        open: (summary: string) =>
            act(async () => {
                const rows = [...grid.container.querySelectorAll<HTMLElement>('li button')];
                rows.find(({ textContent }) => textContent?.includes(summary))?.click();
            }),
        // Picks an option from the list a select opens, the condition's when it names none.
        choose: async (label: string, from = 'Format cells if') => {
            await act(async () => field(from).click());
            const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
            const option = options.find(({ textContent }) => textContent === label);
            if (!option) throw new Error(`no ${label} among ${options.map(({ textContent }) => textContent)}`);
            await act(async () => {
                option.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse' }));
                option.click();
            });
        },
        pickColor: async (label: string, color: string) => {
            await click(label);
            await act(async () => document.querySelector<HTMLElement>(`[title="${color}"]`)?.click());
        },
        escape: () =>
            act(async () => {
                const target = document.activeElement ?? document.body;
                target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            }),
        value: (label: string) => {
            const input = field(label);
            return input instanceof HTMLInputElement ? input.value : input.textContent;
        },
        errors: () => texts('[data-slot="field-error"]'),
        editing: () => document.querySelector('[data-slot="detail-column"] form') !== null,
        asking: () => texts('[role="dialog"] h2').includes('Discard changes?'),
        rule: (id: string) => grid.book().sheet('s1')?.records('conditionalFormat').get(id),
        peer: (...ops: Op[]) => grid.peers(batch(...ops)),
        focused: () => labelOf(document.activeElement ?? document.body),
    };
}

const batch = (...ops: Op[]): Batch => ({ g: 0, now: 45_000, seed: 1, ops });
const ROW_ABOVE: Op = { kind: 'lines', sheet: 's1', rows: true, insert: true, spans: [[0, 0]] };

test('the editor keeps the form contract', async () => {
    const onSubmit = mock(() => undefined);
    const render = () => {
        const { stored } = documentOf(encodeBook(workbookOf(...sheetWith({})).content()));
        const counted = {
            open: stored.open,
            append: (text: string) => {
                onSubmit();
                return stored.append(text);
            },
        };
        return createElement(Workbook, {
            stored: counted,
            rightSlot: createElement(Host, { asked: [], host: {}, versions: [] }),
        });
    };
    await expectFormContract({
        kind: 'card',
        render,
        submitLabel: 'Done',
        firstField: 'Apply to range',
        onSubmit,
        makeChanged: () => type('Value', '3'),
        makeInvalid: () => type('Value', 'abc'),
        invalidField: 'Value',
        savesAtOnce: true,
    });
});

test('with no rule on the selection it starts a new one there, and Done adds it as the winner in one edit', async () => {
    const panel = await mount({ old: IMPORTED });
    expect(panel.value('Apply to range')).toBe('A1');
    await panel.dragCells([1, 1], [5, 1]);
    expect(panel.value('Apply to range')).toBe('B2:B6');
    expect(panel.context().ruleOutline).toEqual({ sheetId: 's1', ranges: [[1, 1, 5, 1]] });
    await type('Value', '15');
    await panel.click('Done');
    expect(panel.batches).toEqual([
        [
            {
                kind: 'record',
                sheet: 's1',
                type: 'conditionalFormat',
                id: expect.any(String),
                set: {
                    type: 'default',
                    ranges: [[1, 1, 5, 1]],
                    // Right after the other conditional format, whatever order the validation rule holds.
                    order: nextRuleOrder({ old: IMPORTED }),
                    look: STYLE_PRESETS[0].look,
                    conditionName: 'greaterThan',
                    conditionValue: ['15'],
                },
                whole: 1,
            },
        ],
    ]);
    expect(panel.rows()).toEqual(['Greater than 15', 'B2:B6', 'Greater than or equal to 5', 'B2:B6']);
    expect(panel.focused()).toContain('Greater than 15');
});

test('opened from the Format menu, a new rule follows the grid at once', async () => {
    const panel = await mount();
    await panel.set({ mounted: false });
    const named = (name: string) =>
        [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
            (row) => row.textContent?.trim() === name,
        );
    await act(async () => {
        named('Format')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    await act(async () => {
        named('Conditional formatting')?.click();
        // The menu hands the focus back in a timer of its own, which runs before this later one.
        await new Promise((resolve) => setTimeout(resolve));
    });
    expect(panel.context().pickingRange).toBe(true);
    await panel.pressCell(2, 1);
    expect(panel.value('Apply to range')).toBe('B3');
});

test('with a rule on the selection it starts on the list', async () => {
    const panel = await mount({ scale: SCALE });
    expect(panel.editing()).toBe(false);
    await panel.click('Add rule');
    expect(panel.value('Apply to range')).toBe('A1');
});

test('a stored rule opens after its range, and a Done with nothing typed writes nothing', async () => {
    const panel = await mount({ old: IMPORTED, scale: SCALE });
    await panel.open('equal to 5');
    expect(panel.focused()).toBe('Highlight');
    expect(panel.context().pickingRange).toBeUndefined();
    await panel.pressCell(7, 3);
    expect(panel.value('Apply to range')).toBe('B2:B6');
    await panel.click('Done');
    expect(panel.batches).toEqual([]);
    expect(panel.focused()).toContain('equal to 5');
});

test('a new color on an imported rule leaves its value a number', async () => {
    const panel = await mount({ old: IMPORTED, scale: SCALE });
    await panel.open('equal to 5');
    await panel.click('Red text');
    await panel.click('Done');
    expect(panel.batches).toHaveLength(1);
    expect(panel.rule('old')).toEqual({ ...IMPORTED, look: { fc: '#e7000b' } });
});

test('a row a peer inserts above while only the color is typed moves the range Done writes', async () => {
    const panel = await mount({ old: IMPORTED, scale: SCALE });
    await panel.open('equal to 5');
    await panel.click('Red text');
    await panel.peer(ROW_ABOVE);
    expect(panel.value('Apply to range')).toBe('B3:B7');
    await panel.click('Done');
    expect(panel.batches).toHaveLength(1);
    expect(panel.rule('old')).toMatchObject({ ranges: [[2, 1, 6, 1]], conditionValue: [5] });
});

// Over B2:B6, each cell against 5.
const FORMULA: ConditionalFormatRecord = { ...IMPORTED, conditionName: 'formula', conditionValue: ['=RC>5'] };

test('a new range on a formula nobody typed keeps what each cell compares, and shows it at the new first cell', async () => {
    const panel = await mount({ old: FORMULA, scale: SCALE });
    await panel.open('Formula');
    expect(panel.value('Format cells if')).toBe('=B2>5');
    await type('Apply to range', 'B3:B6');
    expect(panel.value('Format cells if')).toBe('=B3>5');
    await panel.click('Done');
    expect(panel.rule('old')).toEqual({ ...FORMULA, ranges: [[2, 1, 5, 1]] });
});

test('a formula typed after a new range is read at that range, also one that reads as the old one did', async () => {
    const panel = await mount({ old: FORMULA, scale: SCALE });
    await panel.open('Formula');
    await type('Apply to range', 'B3:B6');
    await type('Format cells if', '=B2>5');
    expect(panel.value('Format cells if')).toBe('=B2>5');
    await panel.click('Done');
    expect(panel.rule('old')).toMatchObject({ ranges: [[2, 1, 5, 1]], conditionValue: ['=R[-1]C>5'] });
});

test.each<[string, ConditionalFormatRecord, string, string, string, (string | number)[]]>([
    ['a typed formula', FORMULA, 'Format cells if', '=B2>$D$1', 'B2:B6', ['=RC>R1C4']],
    ['a typed value that names a cell', IMPORTED, 'Value', '=D2', 'B2:B6', ['=RC>=RC[2]']],
    ['any other typed value', IMPORTED, 'Value', '8', 'B3:B7', ['8']],
])('with %s, a row a peer inserts above leaves the range where it belongs', async (...row) => {
    const [, rule, label, typed, ranges, conditionValue] = row;
    const panel = await mount({ old: rule, scale: SCALE });
    await panel.open(rule === FORMULA ? 'Formula' : 'equal to 5');
    await type(label, typed);
    await panel.peer(ROW_ABOVE);
    expect(panel.value('Apply to range')).toBe(ranges);
    await panel.click('Done');
    expect(panel.rule('old')).toMatchObject({ conditionValue });
});

test('a formula typed back to the stored one lets the range follow again', async () => {
    const panel = await mount({ old: FORMULA, scale: SCALE });
    await panel.open('Formula');
    await type('Format cells if', '=B2>6');
    await panel.peer(ROW_ABOVE);
    await type('Format cells if', '=B2>5');
    expect([panel.value('Apply to range'), panel.value('Format cells if')]).toEqual(['B3:B7', '=B3>5']);
    await panel.click('Done');
    expect(panel.batches).toEqual([]);
});

test.each<[string, Op]>([
    ['rule', { kind: 'record', sheet: 's1', type: 'conditionalFormat', id: 'old', whole: undefined }],
    ['sheet', { kind: 'sheet', delete: ['s1'] }],
])("a peer's delete of the %s closes the editor, and nothing is written", async (_what, gone) => {
    const panel = await mount({ old: IMPORTED, scale: SCALE });
    await panel.open('equal to 5');
    await panel.click('Red text');
    await panel.peer(gone);
    expect(panel.editing()).toBe(false);
    expect(panel.asking()).toBe(false);
    expect(panel.batches).toEqual([]);
    expect(panel.context().ruleOutline?.ranges).not.toEqual([[1, 1, 5, 1]]);
});

test('a refused value or range says why under its field and keeps the editor', async () => {
    const panel = await mount();
    await type('Value', 'abc');
    expect(panel.errors()).toEqual([]);
    await act(async () => pressEnter(field('Value')));
    expect(panel.errors()).toEqual(['Enter a number, or a cell such as =A1']);
    expect(field('Value').getAttribute('aria-invalid')).toBe('true');
    await type('Value', '3');
    expect(panel.errors()).toEqual([]);
    await type('Apply to range', 'nowhere');
    await panel.click('Done');
    expect(panel.errors()).toEqual(['Enter a cell range, such as A1:B10']);
    expect(panel.focused()).toBe(labelOf(field('Apply to range')));
    expect(panel.batches).toEqual([]);
});

test('of two values only the wrong one is marked and takes the focus', async () => {
    const panel = await mount();
    await panel.choose('Between');
    await type('Lower value', '1');
    await panel.click('Done');
    expect(panel.errors()).toEqual(['Enter a number, or a cell such as =A1']);
    const marked = ['Lower value', 'Upper value'].map((label) => field(label).getAttribute('aria-invalid'));
    expect(marked).toEqual([null, 'true']);
    expect(panel.focused()).toBe('Upper value');
});

test.each([
    ['Esc', 'Escape', []],
    ['the back', 'Conditional formatting', []],
    ['the X', 'Close', [null]],
])('%s asks once something is typed, and goes on Discard', async (_way, control, asked) => {
    const panel = await mount({ scale: SCALE });
    const leave = () => (control === 'Escape' ? panel.escape() : panel.click(control));
    await panel.click('Add rule');
    await type('Value', '3');
    await leave();
    expect(panel.asking()).toBe(true);
    await panel.click('Keep editing');
    expect(panel.value('Value')).toBe('3');
    expect(panel.asked).toEqual([]);
    await leave();
    await panel.click('Discard');
    expect(panel.asked).toEqual(asked);
    expect(panel.editing()).toBe(false);
    expect(panel.batches).toEqual([]);
});

test.each<[string, (panel: Panel) => Promise<void>]>([
    ['the X of the list', (panel) => panel.click('Close')],
    [
        'Esc on the list',
        async (panel) => {
            panel.button('Add rule').focus();
            await panel.escape();
        },
    ],
    [
        'the X of the editor',
        async (panel) => {
            await panel.click('Add rule');
            await panel.click('Close');
        },
    ],
    [
        'Discard after the X',
        async (panel) => {
            await panel.click('Add rule');
            await type('Value', '3');
            await panel.click('Close');
            await panel.click('Discard');
            // The question gives the focus back in a timer of its own, which runs before this later one.
            await act(async () => new Promise((resolve) => setTimeout(resolve)));
        },
    ],
])('%s closes the panel and hands the grid the focus, so a typed key lands in the cell', async (_how, close) => {
    const panel = await mount({ scale: SCALE });
    await close(panel);
    expect(panel.asked).toEqual([null]);
    expect(document.activeElement === panel.context().getRefs().cellInput.current).toBe(true);
});

test('Cancel drops what was typed without asking, and the focus stays in the list', async () => {
    const panel = await mount({ old: IMPORTED, scale: SCALE });
    await panel.open('equal to 5');
    await type('Value', '3');
    await panel.click('Cancel');
    expect(panel.focused()).toContain('equal to 5');
    expect(panel.asking()).toBe(false);
    expect(panel.editing()).toBe(false);
    expect(panel.batches).toEqual([]);
});

test('Esc with nothing typed goes back to the list, and one a color picker uses does not', async () => {
    const panel = await mount({ scale: SCALE });
    await panel.click('Add rule');
    await panel.click('Fill');
    await panel.escape();
    expect(panel.editing()).toBe(true);
    await panel.escape();
    expect(panel.editing()).toBe(false);
    expect(panel.asked).toEqual([]);
});

test('a menu that asks for the other kind waits for the answer over a typed draft', async () => {
    const panel = await mount();
    await type('Value', '3');
    await panel.set({ kind: 'validation' });
    expect(panel.asked).toEqual(['conditionalFormat']);
    expect(panel.asking()).toBe(true);
    await panel.click('Keep editing');
    expect(panel.value('Value')).toBe('3');
    await panel.set({ kind: 'validation' });
    await panel.click('Discard');
    expect(panel.asked).toEqual(['conditionalFormat', 'conditionalFormat', 'validation']);
    expect(panel.find('[data-slot="detail-column"]').textContent).toContain('Data validation');
});

test('a menu that asks for the other kind gets it at once with nothing typed', async () => {
    const panel = await mount();
    await panel.set({ kind: 'validation' });
    expect(panel.asking()).toBe(false);
    expect(panel.asked).not.toContain('conditionalFormat');
    expect(panel.find('[data-slot="detail-column"]').textContent).toContain('Data validation');
    await panel.set({ kind: 'conditionalFormat' });
    expect(panel.value('Apply to range')).toBe('A1');
});

test('a save the workbook refuses keeps the draft', async () => {
    const panel = await mount();
    await type('Value', '3');
    await panel.step((ctx) => {
        ctx.allowEdit = false;
    });
    await panel.preview({ conditionValue: ['3'] });
    await panel.click('Done');
    expect(panel.value('Value')).toBe('3');
    expect(panel.batches).toEqual([]);
    expect(panel.context().draftRule).toMatchObject({
        sheetId: 's1',
        rule: { conditionName: 'greaterThan', conditionValue: ['3'], ranges: [[0, 0, 0, 0]] },
    });
    await panel.step((ctx) => {
        ctx.allowEdit = true;
    });
    await panel.click('Done');
    expect(panel.batches).toHaveLength(1);
    expect(panel.editing()).toBe(false);
});

test('a draft outlives a panel over it, which outlines and picks nothing, and a list that returns takes no focus', async () => {
    const panel = await mount();
    await type('Value', '3');
    await panel.set({ hidden: true });
    expect(panel.context().ruleOutline).toBeUndefined();
    expect(panel.context().pickingRange).toBeUndefined();
    await panel.escape();
    await panel.set({ hidden: false });
    expect(panel.asking()).toBe(false);
    expect(panel.value('Value')).toBe('3');
    await panel.click('Done');
    expect(panel.focused()).toContain('Greater than 3');
    await panel.set({ hidden: true });
    await panel.set({ hidden: false });
    expect(document.activeElement === document.body).toBe(true);
});

test('the editor stays on its own sheet when another one opens', async () => {
    const panel = await mount();
    await type('Value', '3');
    await panel.step((ctx) => changeSheet(ctx, 's2'));
    await panel.pressCell(4, 4);
    expect(panel.value('Apply to range')).toBe('A1');
    await panel.click('Done');
    expect(panel.batches.flat()).toMatchObject([{ sheet: 's1', set: { ranges: [[0, 0, 0, 0]] } }]);
});

test('a condition keeps the typed value of its own sort, and duplicates and unique values store theirs', async () => {
    const panel = await mount();
    await type('Value', '3');
    await panel.choose('Between');
    expect(panel.value('Lower value')).toBe('3');
    await panel.choose('Date is');
    expect(panel.value('Date')).toBe('');
    await type('Date', '2026-01-05');
    await panel.choose('Text contains');
    expect(panel.value('Value')).toBe('');
    await panel.choose('Duplicate value');
    await panel.choose('Unique value');
    expect(panel.value('Format cells if')).toBe('Unique value');
    await panel.click('Done');
    expect(panel.batches.flat()).toMatchObject([{ set: { conditionName: 'duplicateValue', conditionValue: ['1'] } }]);
    await panel.open('Unique value');
    await panel.choose('Duplicate value');
    await panel.click('Done');
    expect(panel.batches[1]).toMatchObject([{ set: { conditionName: 'duplicateValue', conditionValue: ['0'] } }]);
});

test('top and bottom start at 10 and keep another count', async () => {
    const panel = await mount();
    await panel.click('Top and bottom');
    expect(panel.value('Number of cells')).toBe('10');
    await type('Number of cells', '5');
    await panel.choose('Bottom percent');
    expect(panel.value('Percent of cells')).toBe('5');
    await panel.choose('Above average');
    await panel.choose('Bottom');
    expect(panel.value('Number of cells')).toBe('10');
    await type('Number of cells', '1001');
    await panel.click('Done');
    expect(panel.errors()).toEqual(['Enter a whole number from 1 to 1000']);
});

test('a formula rule is one field', async () => {
    const panel = await mount();
    await panel.click('Formula');
    await type('Format cells if', 'A1>10');
    await panel.click('Done');
    expect(panel.errors()).toEqual(['Enter a formula, such as =$A1>10']);
    await type('Format cells if', '=$A1>10');
    await panel.click('Done');
    expect(panel.rows()).toEqual(['Formula =$A1>10', 'A1']);
});

test('the colors of a highlight may each be none', async () => {
    const panel = await mount({ old: IMPORTED, scale: SCALE });
    await panel.open('equal to 5');
    expect(panel.button('Red text').getAttribute('aria-checked')).toBe('false');
    await panel.pickColor('Fill', 'None');
    await panel.click('Done');
    expect(panel.rule('old')).toEqual({ ...IMPORTED, look: {} });
});

test('a ready style is drawn on paper, also once it is picked', async () => {
    const panel = await mount();
    await panel.click('Red text');
    const picked = panel.button('Red text');
    expect(picked.getAttribute('aria-checked')).toBe('true');
    // The toggle has a fill of its own for a picked item, so the paper's must name that state too.
    expect(picked.classList.contains('data-[state=on]:bg-background')).toBe(true);
    expect(picked.matches('.eigen-paper.bg-background')).toBe(true);
});

test('a scale names its points from the lowest, reverses them and takes a ready one, and a bar has one color', async () => {
    const panel = await mount({ scale: SCALE });
    await panel.open('Color scale');
    const colors = () =>
        ['Minpoint color', 'Midpoint color', 'Maxpoint color'].map(
            (label) => panel.button(label).style.backgroundColor,
        );
    expect(colors()).toEqual(['#111111', '#222222', '#333333']);
    expect(['Minpoint', 'Midpoint', 'Midpoint value', 'Maxpoint'].map(panel.value)).toEqual([
        'Min value',
        'Percentile',
        '50',
        'Max value',
    ]);
    await panel.click('Reverse');
    expect(colors()).toEqual(['#333333', '#222222', '#111111']);
    await panel.pickColor('Midpoint color', '#000000');
    await panel.click('Done');
    expect(panel.rule('scale')).toEqual({ ...SCALE, stops: stopsOf('#333333', '#000000', '#111111') });
    await panel.open('Color scale');
    await panel.click('Red to white');
    expect(() => panel.button('Midpoint color')).toThrow();
    expect(panel.value('Midpoint')).toBe('None');
    expect(panel.button('Maxpoint color').style.backgroundColor).toBe('#ffffff');
    await panel.click('Data bar');
    await panel.click('Green data bar');
    await panel.click('Done');
    expect(panel.rule('scale')).toEqual({
        type: 'dataBar',
        ranges: SCALE.ranges,
        order: SCALE.order,
        color: BAR_PRESETS[1].color,
    });
});

test("a scale's point takes a type and its value, and a value box refuses what is no number or cell", async () => {
    const panel = await mount({ scale: SCALE });
    await panel.open('Color scale');
    await panel.choose('Number', 'Minpoint');
    await panel.click('Done');
    expect(panel.errors()).toEqual(['Enter a number, or a cell such as =A1']);
    expect(field('Minpoint value').getAttribute('aria-invalid')).toBe('true');
    expect(panel.focused()).toBe('Minpoint value');
    await type('Minpoint value', '3');
    await panel.choose('Percent', 'Maxpoint');
    await type('Maxpoint value', '120');
    expect(panel.errors()).toEqual(['Enter a number from 0 to 100, or a cell such as =A1']);
    await type('Maxpoint value', '80');
    await panel.choose('None', 'Midpoint');
    expect(() => field('Midpoint value')).toThrow();
    await panel.click('Done');
    expect(panel.rule('scale')).toEqual({
        ...SCALE,
        stops: [
            { color: '#111111', at: { number: 3 } },
            { color: '#333333', at: { percent: 80 } },
        ],
    });
    expect(panel.batches).toHaveLength(1);
});

test("a scale point's wrong value shows under it at once, and an empty one waits for Done", async () => {
    const panel = await mount({ scale: SCALE });
    await panel.open('Color scale');
    const errorOf = (label: string) => {
        const box = field(label);
        const error = box.closest('[data-slot="field"]')?.querySelector('[data-slot="field-error"]');
        return error && box.getAttribute('aria-describedby') === error.id ? error.textContent : undefined;
    };
    await panel.choose('Percent', 'Maxpoint');
    expect(panel.errors()).toEqual([]);
    await type('Maxpoint value', '120');
    expect(errorOf('Maxpoint value')).toBe('Enter a number from 0 to 100, or a cell such as =A1');
    await type('Maxpoint value', '');
    expect(panel.errors()).toEqual([]);
    await panel.click('Done');
    expect(errorOf('Maxpoint value')).toBe('Enter a number from 0 to 100, or a cell such as =A1');
});

test('a scale point typed as a cell keeps the range where it was typed, and reads back as that cell', async () => {
    const panel = await mount({ scale: SCALE });
    await panel.open('Color scale');
    await panel.choose('Number', 'Maxpoint');
    const before = panel.value('Apply to range');
    await type('Maxpoint value', '=F1');
    expect([panel.value('Maxpoint value'), panel.errors()]).toEqual(['=F1', []]);
    await panel.peer(ROW_ABOVE);
    expect(panel.value('Apply to range')).toBe(before);
    await panel.click('Done');
    const [low, middle] = stopsOf('#111111', '#222222', '#333333');
    expect(panel.rule('scale')).toEqual({
        ...SCALE,
        stops: [low, middle, { color: '#333333', at: { number: '=R1C6' } }],
    });
    await panel.open('Color scale');
    expect(panel.value('Maxpoint value')).toBe('=$F$1');
});

// Its lowest color at F5 and its highest at the first cell of the other sheet.
const LIMITED: Extract<ConditionalFormatRecord, { type: 'colorGradation' }> = {
    ...SCALE,
    stops: [
        { color: '#111111', at: { number: '=R5C6' } },
        { color: '#333333', at: { number: '=[s2]!R1C1' } },
    ],
};

test.each<[string, Op, shown: string[], [low: string, high: string]]>([
    ['a row inserted above', ROW_ABOVE, ['=$F$6', '=Two!$A$1'], ['=R6C6', '=[s2]!R1C1']],
    [
        'a rename of the sheet it names',
        { kind: 'record', sheet: 's2', type: 'sheet', id: 's2', set: { name: 'Renamed' } },
        ['=$F$5', '=Renamed!$A$1'],
        ['=R5C6', '=[s2]!R1C1'],
    ],
    [
        'another limit',
        {
            kind: 'record',
            sheet: 's1',
            type: 'conditionalFormat',
            id: 'scale',
            set: { ...LIMITED, stops: [{ color: '#111111', at: { number: '=R9C6' } }, LIMITED.stops[1]] },
            whole: 1,
        },
        ['=$F$9', '=Two!$A$1'],
        ['=R9C6', '=[s2]!R1C1'],
    ],
])("with only a scale's color typed, its limits follow a peer: %s", async (_what, change, shown, [low, high]) => {
    const panel = await mount({ scale: LIMITED });
    await panel.open('Color scale');
    await panel.pickColor('Minpoint color', '#000000');
    await panel.peer(change);
    expect(['Minpoint value', 'Maxpoint value'].map(panel.value)).toEqual(shown);
    await panel.click('Done');
    expect(panel.rule('scale')).toMatchObject({
        stops: [
            { color: '#000000', at: { number: low } },
            { color: '#333333', at: { number: high } },
        ],
    });
});

test('a limit typed over one point leaves the others to follow a row a peer inserts, and stops the range', async () => {
    const panel = await mount({ scale: LIMITED });
    await panel.open('Color scale');
    await type('Maxpoint value', '=F1');
    await panel.peer(ROW_ABOVE);
    expect(['Apply to range', 'Minpoint value', 'Maxpoint value'].map(panel.value)).toEqual(['A1:A4', '=$F$6', '=F1']);
    await panel.click('Done');
    expect(panel.rule('scale')).toMatchObject({
        ranges: SCALE.ranges,
        stops: [{ at: { number: '=R6C6' } }, { at: { number: '=R1C6' } }],
    });
});

test("a scale point's new type clears its value, and a midpoint back from none stands at the median", async () => {
    const panel = await mount({ scale: SCALE });
    await panel.open('Color scale');
    await panel.choose('Number', 'Midpoint');
    expect(panel.value('Midpoint value')).toBe('');
    await panel.choose('None', 'Midpoint');
    await panel.choose('Percentile', 'Midpoint');
    expect(panel.value('Midpoint value')).toBe('50');
});

test('the text style and Stop if true are stored with the rule, and an edit reads them back', async () => {
    const panel = await mount({ old: IMPORTED, scale: SCALE });
    await panel.open('equal to 5');
    for (const style of ['Bold', 'Italic', 'Underline', 'Strikethrough']) await panel.click(style);
    await act(async () => field('Stop if true').click());
    await panel.click('Done');
    expect(panel.rule('old')).toEqual({ ...IMPORTED, look: { bg: '#d0fae5', bl: 1, it: 1, un: 1, cl: 1 }, stop: 1 });
    await panel.open('equal to 5');
    expect(panel.button('Bold').getAttribute('aria-pressed')).toBe('true');
    expect(field('Stop if true').getAttribute('aria-checked')).toBe('true');
    await panel.click('Italic');
    await act(async () => field('Stop if true').click());
    await panel.click('Done');
    expect(panel.rule('old')).toEqual({ ...IMPORTED, look: { bg: '#d0fae5', bl: 1, un: 1, cl: 1 } });
});

test('a ready style or a color leaves the text style as it is', async () => {
    const panel = await mount({ old: IMPORTED, scale: SCALE });
    await panel.open('equal to 5');
    await panel.click('Bold');
    await panel.click('Red fill with dark red text');
    await panel.pickColor('Text color', 'None');
    await panel.click('Done');
    expect(panel.rule('old')).toEqual({ ...IMPORTED, look: { bg: STYLE_PRESETS[2].look.bg, bl: 1 } });
});

test('a phone types its range, and its back goes to the list first', async () => {
    const panel = await mount();
    await panel.set({ isMobile: true });
    expect(panel.context().pickingRange).toBeUndefined();
    await type('Apply to range', 'C:C');
    await type('Value', '3');
    await panel.click('Done');
    expect(panel.rows()).toEqual(['Greater than 3', 'C:C']);
    await panel.open('Greater than 3');
    await panel.click('Conditional formatting');
    expect(panel.asked).toEqual([]);
    await panel.click('Conditional formatting');
    expect(panel.asked).toEqual([null]);
});

test('the grid shows the rule as it is typed, and the stored one again for a value the form refuses', async () => {
    const panel = await mount({ old: IMPORTED, scale: SCALE });
    await panel.open('equal to 5');
    await type('Value', '3');
    await panel.preview({ conditionValue: ['3'] });
    expect(panel.context().draftRule).toEqual({
        sheetId: 's1',
        id: 'old',
        rule: { ...IMPORTED, conditionValue: ['3'] },
    });
    await type('Value', 'abc');
    await panel.preview(undefined);
    expect(panel.rule('old')).toEqual(IMPORTED);
    expect(panel.batches).toEqual([]);
});

test('a rule opened with nothing typed shows as it is stored', async () => {
    const panel = await mount({ old: IMPORTED, scale: SCALE });
    await panel.open('equal to 5');
    expect(panel.versions.every(({ draftRule }) => draftRule === undefined)).toBe(true);
});

test('a preview follows the rows a peer inserts and the place a peer gives its rule', async () => {
    const panel = await mount({ old: IMPORTED, scale: SCALE });
    await panel.open('equal to 5');
    await panel.click('Red text');
    await panel.preview({ ranges: [[1, 1, 5, 1]], order: 'a0' });
    await panel.peer(ROW_ABOVE);
    await panel.preview({ ranges: [[2, 1, 6, 1]], order: 'a0' });
    const moved: ConditionalFormatRecord = { ...IMPORTED, ranges: [[2, 1, 6, 1]], order: 'a2' };
    await panel.peer({ kind: 'record', sheet: 's1', type: 'conditionalFormat', id: 'old', set: moved, whole: 1 });
    await panel.preview({ order: 'a2' });
});

test('an answer that lands while a formula is previewed brings one version, and the editor adds none', async () => {
    const panel = await mount();
    await panel.click('Formula');
    await type('Format cells if', '=A1>3');
    await panel.preview({ conditionValue: ['=RC>3'] });
    const held = panel.context().draftRule;
    let last: Context | undefined;
    for (let answers = 0; answers < 3; answers += 1) {
        await panel.step((ctx) => {
            ctx.rules = ctx.rules.next();
            last = ctx;
        });
        expect(panel.context() === last).toBe(true);
    }
    expect(panel.context().draftRule).toBe(held);
});

type Panel = Awaited<ReturnType<typeof mount>>;

test.each<[string, (panel: Panel) => Promise<void>]>([
    ['Cancel', (panel) => panel.click('Cancel')],
    [
        'Discard',
        async (panel) => {
            await panel.escape();
            await panel.click('Discard');
        },
    ],
    ['closing the panel', (panel) => panel.set({ mounted: false })],
    ['a panel over it', (panel) => panel.set({ hidden: true })],
    [
        "a peer's delete of the rule",
        (panel) => panel.peer({ kind: 'record', sheet: 's1', type: 'conditionalFormat', id: 'old', whole: undefined }),
    ],
    ["a peer's delete of the sheet", (panel) => panel.peer({ kind: 'sheet', delete: ['s1'] })],
])('%s takes the preview off the grid', async (_how, leave) => {
    const panel = await mount({ old: IMPORTED, scale: SCALE });
    await panel.open('equal to 5');
    await type('Value', '3');
    await panel.preview({ conditionValue: ['3'] });
    await leave(panel);
    expect(panel.context().draftRule).toBeUndefined();
});

test('a panel that comes back from under another one shows its preview again', async () => {
    const panel = await mount();
    await type('Value', '3');
    await panel.preview({ conditionValue: ['3'] });
    await panel.set({ hidden: true });
    expect(panel.context().draftRule).toBeUndefined();
    await panel.set({ hidden: false });
    await panel.preview({ conditionValue: ['3'] });
});

test('a scale that comes back from under another panel reads a value a peer typed meanwhile', async () => {
    const panel = await mount({ scale: SCALE });
    const colors = () => {
        const ctx = panel.context();
        const styles = byCell(conditionalStyles(ctx, [[0, 0, 2, 0]], undefined, ctx.draftRule));
        return [0, 1, 2].map((row) => styles?.[`${row}_0`]?.bg);
    };
    const typed = async (row: number, v: number) => {
        await panel.peer({ kind: 'input', sheet: 's1', runs: [[[row, 0, row, 0], { v }]] });
        await waitUntil(() => panel.book().sheet('s1')?.value(row, 0) === v, `${v} in row ${row}`);
    };
    const reversed = { stops: stopsOf('#333333', '#222222', '#111111') };
    await typed(0, 5);
    await typed(1, 9);
    await panel.open('Color scale');
    await panel.click('Reverse');
    await panel.preview(reversed);
    const [low, high] = colors();
    expect(low).not.toBe(high);
    await panel.set({ hidden: true });
    await typed(2, 100);
    await panel.set({ hidden: false });
    await panel.preview(reversed);
    const [lowest, middle, highest] = colors();
    expect([lowest, highest]).toEqual([low, high]);
    expect(middle).not.toBe(high);
});

test('Done stores the rule and takes its preview away in one version', async () => {
    const panel = await mount();
    await type('Value', '3');
    await panel.preview({ conditionValue: ['3'] });
    await panel.click('Done');
    const stored = panel.versions.filter(({ rules }) => rules > 0);
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.every(({ draftRule }) => draftRule === undefined)).toBe(true);
});
