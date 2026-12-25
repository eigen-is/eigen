// The list a drop-down rule offers types the picked item into the focus cell and closes; a rule that allows several
// items keeps the list open and types the ticked items in the list's order.

import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { clickRow } from '@workspace/ui/test/menu-rows';
import type { Cell } from '../../../engine/types';
import { listRule } from '../../state/factories/validations';

installHappyDom();

const { act, createElement } = await import('react');
const { renderSheetDialog } = await import('../sheet-dialog');
const { lines, mountWorkbook } = await import('../mounted-workbook');
const { DropdownList } = await import('../../../components/DataValidation/DropdownList');

const cell = (v: string): Cell => ({ v, m: v });

// B2 holds `held` under a list rule of `options`, and its list is open.
const openList = (several: boolean, held: Cell, options = ['Yes', 'No, maybe', 'Maybe']) =>
    renderSheetDialog(
        () => {},
        {
            sheets: [
                {
                    id: 'id_1',
                    name: 'Sheet1',
                    order: 0,
                    config: {},
                    data: [
                        [null, null],
                        [null, held],
                    ],
                    dataValidations: {
                        v: {
                            ranges: [{ row: [0, 9], column: [1, 1] }],
                            order: 'a0',
                            rule: listRule(options, several),
                        },
                    },
                },
            ],
            selections: [{ row: [1, 1], column: [1, 1], row_focus: 1, column_focus: 1 }],
            validationListOpen: true,
        },
        () => createElement(DropdownList),
    );

const typed = (ops: unknown[][]) => ops.map(([op]) => op);

async function tick(item: string) {
    const rows = [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')];
    await act(async () => rows.find((row) => row.textContent === item)?.click());
}

test('a pick types the item, comma and all, into the cell and closes the list', async () => {
    const list = await openList(false, cell('Yes'));
    await clickRow('No, maybe');
    expect(typed(list.applied())).toEqual([{ kind: 'input', sheet: 'id_1', cells: [[1, 1, { v: 'No, maybe' }]] }]);
    expect(list.context().validationListOpen).toBe(false);
});

test('a rule that allows several keeps the list open and types the ticked items in its order', async () => {
    const list = await openList(true, cell('Maybe'));
    await tick('Yes');
    expect(typed(list.applied())).toEqual([{ kind: 'input', sheet: 'id_1', cells: [[1, 1, { v: 'Yes,Maybe' }]] }]);
    expect(list.context().validationListOpen).toBe(true);
});

test('an item the cell holds as a date is ticked, and stays as another is', async () => {
    const may: Cell = { v: 46143, m: 'May 2026', ct: { fa: 'MMM yyyy', t: 'd' } };
    const list = await openList(true, may, ['May 2026', 'June 2026']);
    await tick('June 2026');
    expect(typed(list.applied())).toEqual([
        { kind: 'input', sheet: 'id_1', cells: [[1, 1, { v: 'May 2026,June 2026' }]] },
    ]);
});

test('an item the cell shows in its number format is ticked, and stays as another is', async () => {
    const seven: Cell = { v: 7, m: '7.00', ct: { fa: '0.00', t: 'n' } };
    const list = await openList(true, seven, ['7', '8']);
    await tick('8');
    expect(typed(list.applied())[0]).toMatchObject({ kind: 'input', cells: [[1, 1, { v: '7,8' }]] });
});

test.each([false, true])("a pick as a peer's row lands writes nothing, several allowed %p", async (several) => {
    const rule = listRule(['Yes', 'No'], several);
    const validation = { v: { ranges: [[0, 1, 9, 1] as const], order: 'a0', rule } };
    const grid = await mountWorkbook(
        [{ id: 's1', cells: { B2: 'Yes', B3: 'Yes' }, records: { validation } }],
        () => null,
    );
    await grid.pressCell(1, 1);
    await grid.step((ctx) => {
        ctx.validationListOpen = true;
    });
    const row = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((el) => el.textContent === 'No');
    if (!row) throw new Error('no item No');
    // The click comes before the frame that would show the peer's delete and close the list.
    await act(async () => {
        const landed = grid.peers(lines(true, false, 1));
        row.click();
        await landed;
    });
    expect([grid.batches, grid.book().sheet('s1')?.value(1, 1)]).toEqual([[], 'Yes']);
    expect([grid.context().validationListOpen, document.querySelector('[role="menu"]')]).toEqual([false, null]);
});
