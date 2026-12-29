import { expect, mock, spyOn, test } from 'bun:test';
import type { DataValidationRule } from '@workspace/lib/sheets';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import { MAX_HELP_TEXT, MAX_LIST_OPTIONS, MAX_SHORT_TEXT } from '@workspace/lib/sheets/limits';
import type { Rect, Scalar, ValidationRecord } from '@workspace/lib/sheets/ops';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pressEnter } from '@workspace/ui/test/press-enter';
import { workbookOf } from '../../book';
import { documentOf } from '../../document';
import { listRule, sourceRule } from '../../state/factories/validations';

installHappyDom();

const { act, createElement, useContext, useState } = await import('react');
const { LayoutContext } = await import('@workspace/ui/components/layout/app');
const { useWorkbook } = await import('../../../context');
const { lines, mountWorkbook } = await import('../mounted-workbook');
const { RulesPanel, Workbook } = await import('../../../components');
const { changeSheet } = await import('../../../state');
const { Sheet } = await import('../../../engine/book/handle');

type SheetSpec = import('../../book').SheetSpec;

const LAST_ROW = 1_048_575;
const NUMBER: DataValidationRule = { type: 'number', condition: 'between', values: [1, 10] };

const held = (rule: DataValidationRule, order: string, ...ranges: Rect[]): ValidationRecord => ({
    ranges,
    order,
    rule,
});
// Status words in C2:C6, and one that fits no list of them in C7.
const STATUS = { C1: 'Status', C2: 'Open', C3: 'Done', C4: 'Open', C5: 'Done', C6: 'Open', C7: 'Late' };
const down = (count: number, value: Scalar) =>
    Object.fromEntries(Array.from({ length: count }, (_, row) => [`A${row + 1}`, value]));

const sheetsWith = (validation: Record<string, ValidationRecord>, cells: SheetSpec['cells'] = STATUS): SheetSpec[] => [
    { id: 's1', name: 'One', cells, records: { validation } },
    { id: 's2', name: 'Data', cells: { A1: 'Red', A2: 'Blue' } },
];

// The app around the panel, which opens it on a loaded workbook.
function Host({ isMobile }: { isMobile: boolean }) {
    const layout = useContext(LayoutContext);
    const [open, setOpen] = useState(true);
    if (useWorkbook((c) => c.loading) || !open) return null;
    const panel = createElement(RulesPanel, {
        kind: 'validation',
        hidden: false,
        onKindChange: (kind) => setOpen(kind !== null),
    });
    return createElement(LayoutContext.Provider, { value: { ...layout, isMobile } }, panel);
}

const labelOf = (element: Element) => element.getAttribute('aria-label') ?? element.textContent;
const focused = () => labelOf(document.activeElement ?? document.body);

async function mount(rules: Record<string, ValidationRecord> = {}, cells?: SheetSpec['cells'], isMobile = false) {
    const grid = await mountWorkbook(sheetsWith(rules, cells), () => createElement(Host, { isMobile }));
    const texts = (selector: string) => [...document.querySelectorAll(selector)].map((each) => each.textContent);
    const optionRows = () => [...field('Options').querySelectorAll('li')];
    const button = (name: string, within: ParentNode = document) => {
        const found = [...within.querySelectorAll('button')].filter((each) => labelOf(each) === name).at(-1);
        if (!found) throw new Error(`no ${name} button`);
        return found;
    };
    const press = (target: HTMLElement) =>
        act(async () => {
            target.focus();
            target.click();
        });
    return {
        ...grid,
        button,
        click: (name: string) => press(button(name)),
        // A button of one option's row.
        clickAt: (row: number, name: string) => press(button(name, optionRows()[row])),
        tick: (label: string) => press(field(label)),
        // Radix gives the focus back to the swatch a task after its palette is gone, as a person's next press would.
        // A palette opened before that closes again, as the focus leaves it.
        pickColor: async (label: string, color: string) => {
            await press(button(label));
            await act(async () => document.querySelector<HTMLElement>(`[title="${color}"]`)?.click());
            await act(() => new Promise((resolve) => setTimeout(resolve)));
        },
        options: () => optionRows().map((row) => row.querySelector('input')?.value),
        optionError: (row: number) => optionRows()[row].querySelector('[data-slot="field-error"]')?.textContent,
        // Opens the rule of a row by what the row says.
        open: (summary: string) =>
            act(async () => {
                const rows = [...grid.container.querySelectorAll<HTMLElement>('li button')];
                rows.find(({ textContent }) => textContent?.includes(summary))?.click();
            }),
        choices: async (label: string) => {
            await act(async () => field(label).click());
            return texts('[role="option"]');
        },
        choose: async (label: string, choice: string) => {
            if (!document.querySelector('[role="option"]')) await act(async () => field(label).click());
            const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
            const option = options.find(({ textContent }) => textContent === choice);
            if (!option) throw new Error(`no ${choice} among ${options.map(({ textContent }) => textContent)}`);
            await act(async () => {
                option.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse' }));
                option.click();
            });
        },
        paste: (label: string, text: string) => {
            const event = new Event('paste', { bubbles: true, cancelable: true });
            Object.defineProperty(event, 'clipboardData', { value: { getData: () => text } });
            return act(async () => {
                field(label).dispatchEvent(event);
            });
        },
        value: (label: string) => {
            const input = field(label);
            return input instanceof HTMLInputElement ? input.value : input.textContent;
        },
        errors: () => texts('[data-slot="field-error"]'),
        editing: () => document.querySelector('[data-slot="detail-column"] form') !== null,
        notice: () => grid.container.querySelector('[role="status"] span')?.textContent,
        says: (text: string) => grid.find('[data-slot="detail-column"]').textContent?.includes(text),
        rule: (id: string) => grid.book().sheet('s1')?.records('validation').get(id),
        peer: grid.peers,
        focusCell: () => {
            const selection = grid.context().selections?.at(-1);
            return [selection?.row_focus, selection?.column_focus];
        },
    };
}

const enter = (label: string) => act(async () => pressEnter(field(label)));

const rowOf = (label: string) => {
    const row = field(label).closest('li');
    if (!row) throw new Error(`no row of ${label}`);
    return row;
};

test('the editor keeps the form contract', async () => {
    const onSubmit = mock(() => undefined);
    const render = () => {
        const { stored } = documentOf(encodeBook(workbookOf(...sheetsWith({})).content()));
        const counted = {
            open: stored.open,
            append: (text: string) => {
                onSubmit();
                return stored.append(text);
            },
        };
        return createElement(Workbook, { stored: counted, rightSlot: createElement(Host) });
    };
    await expectFormContract({
        kind: 'card',
        render,
        submitLabel: 'Done',
        firstField: 'Apply to range',
        onSubmit,
        makeChanged: () => type('Option 1', 'Open'),
        makeInvalid: async () => {
            await act(async () => field('Allow multiple selections').click());
            await type('Option 1', 'a,b');
        },
        invalidField: 'Option 1',
        modEnterFields: ['Option 1'],
        savesAtOnce: true,
    });
});

test('the options of a new rule follow its range until one is typed, and Done stores them in one edit', async () => {
    const panel = await mount();
    await panel.dragCells([1, 2], [5, 2]);
    expect(panel.value('Apply to range')).toBe('C2:C6');
    expect(panel.options()).toEqual(['Open', 'Done']);
    expect(panel.says('Filled in from your cells')).toBe(true);
    await panel.dragCells([1, 2], [6, 2]);
    expect(panel.options()).toEqual(['Open', 'Done', 'Late']);
    await type('Option 3', 'Closed');
    expect(panel.says('Filled in from your cells')).toBe(false);
    await type('Apply to range', 'C2:C5');
    expect(panel.options()).toEqual(['Open', 'Done', 'Closed']);
    await panel.click('Done');
    expect(panel.batches).toEqual([
        [
            {
                kind: 'record',
                sheet: 's1',
                type: 'validation',
                id: expect.any(String),
                set: { ranges: [[1, 2, 4, 2]], order: 'a0', rule: listRule(['Open', 'Done', 'Closed']) },
                whole: 1,
            },
        ],
    ]);
    expect(focused()).toContain('Drop-down: Open, Done, Closed');
});

test('a range over empty cells starts with one empty option, which Done asks for', async () => {
    const panel = await mount();
    await panel.pressCell(8, 5);
    expect(panel.options()).toEqual(['']);
    await panel.click('Done');
    expect(panel.errors()).toEqual(['Add at least one option']);
    expect(focused()).toBe('Option 1');
    expect(panel.batches).toEqual([]);
});

test('a comma is refused under its own row once several may be picked', async () => {
    const panel = await mount();
    await panel.dragCells([1, 2], [5, 2]);
    await type('Option 2', 'Done, late');
    expect(panel.optionError(1)).toBeUndefined();
    await panel.tick('Allow multiple selections');
    expect([panel.optionError(0), panel.optionError(1)]).toEqual([undefined, "An option can't contain a comma"]);
    await panel.click('Done');
    expect(panel.errors()).toEqual(["An option can't contain a comma"]);
    expect(focused()).toBe('Option 2');
    expect(panel.batches).toEqual([]);
});

test('pasted lines become options where the caret is, and one line pastes as text', async () => {
    const panel = await mount();
    await panel.dragCells([1, 2], [5, 2]);
    await panel.paste('Option 1', 'Draft\n');
    expect(panel.options()).toEqual(['Open', 'Done']);
    await type('Option 1', '');
    await panel.paste('Option 1', 'New\r\n Review \n\nShipped\n');
    expect(panel.options()).toEqual(['New', 'Review', 'Shipped', 'Done']);
    expect(focused()).toBe('Option 3');
});

test('a pasted line longer than an option may be is cut to fit', async () => {
    const panel = await mount();
    await panel.dragCells([1, 2], [5, 2]);
    await type('Option 1', '');
    await panel.paste('Option 1', `${'x'.repeat(MAX_SHORT_TEXT + 5)}\nShort`);
    expect(panel.options()).toEqual(['x'.repeat(MAX_SHORT_TEXT), 'Short', 'Done']);
});

test('an Enter that finishes a composed word adds no option', async () => {
    const panel = await mount();
    await panel.dragCells([1, 2], [6, 2]);
    await act(async () => {
        field('Option 1').dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true }),
        );
    });
    expect(panel.options()).toEqual(['Open', 'Done', 'Late']);
});

test('the options are edited by the keyboard alone, and the focus stays in them', async () => {
    const panel = await mount();
    await panel.dragCells([1, 2], [6, 2]);
    await enter('Option 1');
    expect(panel.options()).toEqual(['Open', '', 'Done', 'Late']);
    expect(focused()).toBe('Option 2');
    expect(panel.batches).toEqual([]);
    await type('Option 2', 'Busy');
    await panel.clickAt(1, 'Move down');
    expect(panel.options()).toEqual(['Open', 'Done', 'Busy', 'Late']);
    expect(document.activeElement === panel.button('Move down', rowOf('Option 3'))).toBe(true);
    await panel.clickAt(2, 'Move down');
    expect(panel.options()).toEqual(['Open', 'Done', 'Late', 'Busy']);
    // Its Move down is disabled at the end.
    expect(focused()).toBe('Option 4');
    await panel.clickAt(1, 'Move up');
    expect(panel.options()).toEqual(['Done', 'Open', 'Late', 'Busy']);
    expect(focused()).toBe('Option 1');
    await panel.clickAt(3, 'Delete option');
    expect(panel.options()).toEqual(['Done', 'Open', 'Late']);
    expect(document.activeElement === panel.button('Delete option', rowOf('Option 3'))).toBe(true);
    await panel.click('Add another item');
    expect(focused()).toBe('Option 4');
});

test('a stored rule opens after its range, and a Done with nothing typed writes nothing', async () => {
    const panel = await mount({ v: held(listRule(['Open', 'Done']), 'a0', [0, 0, 5, 0]) });
    expect(panel.editing()).toBe(false);
    await panel.open('Open, Done');
    expect(document.activeElement === field('Criteria')).toBe(true);
    expect(panel.context().pickingRange).toBeUndefined();
    expect(panel.says('Filled in from your cells')).toBe(false);
    await panel.pressCell(7, 3);
    expect(panel.value('Apply to range')).toBe('A1:A6');
    await panel.click('Done');
    expect(panel.batches).toEqual([]);
});

test('an option takes a color from the palette, No color takes it off, and a list from a range has none', async () => {
    const panel = await mount({ v: held(listRule([{ text: 'Open', color: '#2b7fff' }, 'Done']), 'a0', [0, 0, 5, 0]) });
    await panel.open('Open, Done');
    const dot = (label: string) => panel.button(label).querySelector('span')?.style.backgroundColor;
    expect([dot('Option 1 color'), dot('Option 2 color')]).toEqual(['#2b7fff', '']);
    await panel.pickColor('Option 2 color', 'Green');
    await panel.pickColor('Option 1 color', 'No color');
    expect([dot('Option 1 color'), dot('Option 2 color')]).toEqual(['', '#00c950']);
    await panel.choose('Criteria', 'Drop-down (from a range)');
    expect(() => panel.button('Option 1 color')).toThrow();
    await panel.choose('Criteria', 'Drop-down');
    await panel.click('Done');
    expect(panel.rule('v')?.rule).toStrictEqual(listRule(['Open', { text: 'Done', color: '#00c950' }]));
});

test('a single pick may hold a comma', async () => {
    const panel = await mount();
    await type('Option 1', 'Done, late');
    await panel.click('Done');
    expect(panel.batches.flat()).toMatchObject([{ set: { rule: listRule(['Done, late']) } }]);
});

test('an option and the help text are no longer than a rule holds, and a full list adds no option', async () => {
    const full = Array.from({ length: MAX_LIST_OPTIONS }, (_, at) => `Item ${at + 1}`);
    const panel = await mount({ v: held({ ...listRule(full), help: '' }, 'a0', [0, 0, 5, 0]) });
    await panel.open('Item 1');
    expect(panel.button('Add another item').disabled).toBe(true);
    await enter(`Option ${MAX_LIST_OPTIONS}`);
    expect(panel.options()).toHaveLength(MAX_LIST_OPTIONS);
    expect(field('Option 1').getAttribute('maxlength')).toBe(String(MAX_SHORT_TEXT));
    expect(field('Help text').getAttribute('maxlength')).toBe(String(MAX_HELP_TEXT));
});

test('help unticked stores none', async () => {
    const panel = await mount({ v: held({ ...listRule(['Open']), help: 'Pick one' }, 'a0', [0, 0, 5, 0]) });
    await panel.open('Open');
    expect(panel.value('Help text')).toBe('Pick one');
    await panel.tick('Show help text for a selected cell');
    await panel.click('Done');
    expect(panel.rule('v')?.rule).toStrictEqual(listRule(['Open']));
});

test('a help text alone leaves imported values as they were, and a row inserted above moves the range', async () => {
    // Typed with a space, which a new rule would lose.
    const panel = await mount({ v: held(listRule(['Yes', ' No']), 'a0', [0, 0, 5, 0]) });
    await panel.open('Yes');
    await panel.tick('Show help text for a selected cell');
    await type('Help text', 'Pick one');
    await panel.tick('Reject the input');
    await panel.peer(lines(true, true, 0));
    await panel.click('Done');
    expect(panel.batches).toHaveLength(1);
    expect(panel.rule('v')).toEqual(
        held({ ...listRule(['Yes', ' No']), help: 'Pick one', reject: 1 }, 'a0', [1, 0, 6, 0]),
    );
});

test('Done takes its cells out of an overlapping rule in the same edit', async () => {
    const panel = await mount({ old: held(NUMBER, 'a0', [0, 0, 9, 0]) });
    await panel.click('Add rule');
    await type('Apply to range', 'A3:A4, E:E');
    await type('Option 1', 'x');
    await panel.click('Done');
    expect(panel.batches).toHaveLength(1);
    expect(panel.rule('old')?.ranges).toEqual([
        [0, 0, 1, 0],
        [4, 0, 9, 0],
    ]);
    const [, added] = panel.book().sheet('s1')?.rules('validation') ?? [];
    expect(added[1]).toMatchObject({
        ranges: [
            [2, 0, 3, 0],
            [0, 4, LAST_ROW, 4],
        ],
        rule: listRule(['x']),
    });
});

test("a peer's delete closes the editor, and nothing is written", async () => {
    const panel = await mount({ v: held(NUMBER, 'a0', [0, 0, 5, 0]) });
    await panel.open('Number');
    await type('Upper value', '20');
    await panel.peer({ kind: 'record', sheet: 's1', type: 'validation', id: 'v', whole: undefined });
    expect(panel.editing()).toBe(false);
    expect(panel.batches).toEqual([]);
});

test('the types and the conditions read as plain words', async () => {
    const panel = await mount();
    expect(await panel.choices('Criteria')).toEqual([
        'Drop-down',
        'Drop-down (from a range)',
        'Tick box',
        'Number',
        'Whole number',
        'Text',
        'Text length',
        'Date',
    ]);
    await panel.choose('Criteria', 'Number');
    expect(await panel.choices('Condition')).toEqual([
        'Between',
        'Not between',
        'Equal to',
        'Not equal to',
        'Greater than',
        'Less than',
        'Greater than or equal to',
        'Less than or equal to',
    ]);
    await panel.choose('Condition', 'Between');
    await panel.choose('Criteria', 'Text');
    expect(await panel.choices('Condition')).toEqual(['Contains', 'Does not contain', 'Is exactly']);
    await panel.choose('Condition', 'Contains');
    await panel.choose('Criteria', 'Date');
    expect(await panel.choices('Condition')).toEqual([
        'Between',
        'Not between',
        'Equal to',
        'Not equal to',
        'Earlier than',
        'Not earlier than',
        'Later than',
        'Not later than',
    ]);
});

test('a condition keeps the values it still takes, and a type of another sort starts empty', async () => {
    const panel = await mount();
    await panel.choose('Criteria', 'Number');
    await type('Lower value', '1');
    await type('Upper value', '0');
    await panel.click('Done');
    expect(panel.errors()).toEqual(['The second value must be at least the first']);
    expect(field('Lower value').getAttribute('aria-invalid')).toBeNull();
    expect(focused()).toBe('Upper value');
    expect(panel.batches).toEqual([]);
    await panel.choose('Criteria', 'Whole number');
    await panel.choose('Condition', 'Greater than');
    expect(panel.value('Value')).toBe('1');
    await panel.choose('Criteria', 'Text');
    expect(panel.value('Text')).toBe('');
    await panel.choose('Criteria', 'Whole number');
    await type('Upper value', '9');
    await panel.choose('Condition', 'Greater than');
    await type('Value', '3');
    await panel.click('Done');
    expect(panel.batches.flat()).toMatchObject([
        { set: { rule: { type: 'number', kind: 'whole', condition: 'greaterThan', values: [3] } } },
    ]);
});

test('a date condition in the words of time stores its word and a day serial', async () => {
    const panel = await mount();
    await panel.choose('Criteria', 'Date');
    await panel.choose('Condition', 'Not earlier than');
    await type('Date', '2024-01-31');
    await panel.click('Done');
    expect(panel.batches.flat()).toMatchObject([
        { set: { rule: { type: 'date', condition: 'greaterThanOrEqual', values: [45322] } } },
    ]);
});

test('a tick box starts on TRUE and FALSE, takes other values and fills the empty cells', async () => {
    const panel = await mount({}, { A1: true, A3: 1 });
    await type('Apply to range', 'A1:A2');
    await panel.choose('Criteria', 'Tick box');
    expect([panel.value('Selected'), panel.value('Not selected')]).toEqual(['TRUE', 'FALSE']);
    await type('Not selected', '');
    await panel.click('Done');
    expect(panel.errors()).toEqual(['Enter both values']);
    await type('Not selected', 'No');
    await panel.click('Done');
    expect(panel.batches).toHaveLength(1);
    expect(panel.book().sheet('s1')?.value(1, 0)).toBe('No');
});

test('switching the type away and back keeps the options', async () => {
    const panel = await mount();
    await type('Option 1', 'Mine');
    await panel.choose('Criteria', 'Number');
    await panel.choose('Criteria', 'Drop-down');
    expect(panel.options()).toEqual(['Mine']);
    await panel.tick('Allow multiple selections');
    await panel.click('Done');
    expect(panel.batches.flat()).toMatchObject([{ set: { rule: listRule(['Mine'], true) } }]);
});

test('a source picked on another sheet names it, and Done saves on the sheet of the rule', async () => {
    const panel = await mount();
    await panel.dragCells([1, 2], [5, 2]);
    await panel.choose('Criteria', 'Drop-down (from a range)');
    await panel.click('Done');
    expect(panel.errors()).toEqual(['Enter a cell range, such as A1:B10']);
    await act(async () => field('Options from range').focus());
    await panel.step((ctx) => changeSheet(ctx, 's2'));
    expect(panel.value('Options from range')).toBe('');
    await panel.dragCells([0, 0], [8, 0]);
    expect(panel.value('Options from range')).toBe('Data!A1:A9');
    expect(panel.value('Apply to range')).toBe('C2:C6');
    await panel.click('Done');
    expect(panel.batches).toEqual([
        [
            expect.objectContaining({
                sheet: 's1',
                set: { ranges: [[1, 2, 5, 2]], order: 'a0', rule: sourceRule('s2', [0, 0, 8, 0]) },
            }),
        ],
    ]);
});

test("a typed source without a sheet is on the rule's sheet, and a stored one shows its sheet named", async () => {
    const panel = await mount({ v: held(sourceRule('s2', [0, 0, 1, 0]), 'a0', [0, 0, 5, 0]) });
    await panel.open('Drop-down from Data!A1:A2');
    expect(panel.value('Options from range')).toBe('Data!A1:A2');
    await type('Options from range', 'C2:C6');
    await panel.click('Done');
    expect(panel.rule('v')?.rule).toEqual(sourceRule('s1', [1, 2, 5, 2]));
});

test('from one range field to the other, by Tab or a press, the pick goes on in the new one alone', async () => {
    const panel = await mount();
    await panel.choose('Criteria', 'Drop-down (from a range)');
    const [ranges, source] = [field('Apply to range'), field('Options from range')];
    await act(async () => ranges.focus());
    await panel.pressCell(1, 2);
    await act(async () => source.focus());
    expect(panel.context().pickingRange).toBe(true);
    await panel.pressCell(3, 3);
    expect([panel.value('Apply to range'), panel.value('Options from range')]).toEqual(['C2', 'D4']);
    await act(async () => {
        ranges.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        ranges.focus();
    });
    expect(panel.context().pickingRange).toBe(true);
    await panel.pressCell(4, 4);
    expect([panel.value('Apply to range'), panel.value('Options from range')]).toEqual(['E5', 'D4']);
});

test.each<[string, Record<string, Scalar>, string | undefined]>([
    ['none', { A1: 5, A2: 10 }, undefined],
    ['one', { A1: 5, A2: 'x' }, "1 cell doesn't fit this rule"],
    ['three', { A1: 11, A2: 'x', A3: 0, A4: 1 }, "3 cells don't fit this rule"],
    ['more than it counts', down(1001, 'x'), "1,000+ cells don't fit this rule"],
])('the notice over %s that do not fit', async (_what, cells, sentence) => {
    const panel = await mount({ v: held(NUMBER, 'a0', [0, 0, LAST_ROW, 0]) }, cells);
    await panel.open('Number');
    expect(panel.notice()).toBe(sentence);
});

test('the notice follows the draft and the cells, and a draft Done refuses has none', async () => {
    const panel = await mount({ v: held(NUMBER, 'a0', [0, 0, 9, 0]) }, { A1: 5, A2: 20, A3: 30 });
    await panel.open('Number');
    expect(panel.notice()).toBe("2 cells don't fit this rule");
    await type('Upper value', '25');
    expect(panel.notice()).toBe("1 cell doesn't fit this rule");
    await type('Upper value', '');
    expect(panel.notice()).toBeUndefined();
    await type('Upper value', '25');
    await panel.peer({ kind: 'input', sheet: 's1', runs: [[[2, 0, 2, 0], { v: 7 }]] });
    expect(panel.notice()).toBeUndefined();
});

test('the cells are not read again for a scroll, a selection or a help text', async () => {
    const panel = await mount({ v: held(NUMBER, 'a0', [0, 0, 9, 0]) }, { A1: 5, A2: 20 });
    await panel.open('Number');
    const reads = spyOn(Sheet.prototype, 'values');
    const ofRule = () => reads.mock.calls.filter(([rect]) => rect?.join() === '0,0,9,0').length;
    try {
        await panel.pressCell(4, 4);
        await panel.step((ctx) => {
            ctx.scrollTop = 40;
        });
        expect(ofRule()).toBe(0);
        await type('Upper value', '30');
        expect(ofRule()).toBe(1);
    } finally {
        reads.mockRestore();
    }
});

test('Show goes to the next cell that does not fit, round to the first, from any sheet', async () => {
    const panel = await mount(
        { v: held(listRule(['Open', 'Done']), 'a0', [0, 2, 9, 2], [0, 0, 9, 0]) },
        { ...STATUS, A3: 'x', A9: 'Open' },
    );
    await panel.open('Open, Done');
    expect(panel.notice()).toBe("3 cells don't fit this rule");
    await panel.pressCell(1, 2);
    await panel.click('Show');
    expect(panel.focusCell()).toEqual([2, 0]);
    expect(panel.context().scrollRequest).toBeObject();
    await panel.click('Show');
    expect(panel.focusCell()).toEqual([6, 2]);
    await panel.click('Show');
    expect(panel.focusCell()).toEqual([0, 2]);
    await panel.step((ctx) => changeSheet(ctx, 's2'));
    await panel.click('Show');
    expect(panel.context().currentSheetId).toBe('s1');
    expect(panel.focusCell()).toEqual([2, 0]);
    expect(panel.value('Apply to range')).toBe('C1:C10, A1:A10');
    expect(panel.batches).toEqual([]);
});

test('a phone, whose panel covers the grid, counts the cells that do not fit and has no Show', async () => {
    const panel = await mount({ v: held(NUMBER, 'a0', [0, 0, 9, 0]) }, { A1: 5, A2: 20 }, true);
    await panel.open('Number');
    expect(panel.notice()).toBe("1 cell doesn't fit this rule");
    expect([...panel.container.querySelectorAll('button')].map(labelOf)).not.toContain('Show');
});

test('Show on a new rule, whose range follows the grid, leaves the range alone', async () => {
    const panel = await mount();
    await panel.dragCells([1, 2], [6, 2]);
    await panel.clickAt(2, 'Delete option');
    await act(async () => field('Apply to range').focus());
    expect(panel.notice()).toBe("1 cell doesn't fit this rule");
    await panel.click('Show');
    expect(panel.focusCell()).toEqual([6, 2]);
    expect(panel.value('Apply to range')).toBe('C2:C7');
});
