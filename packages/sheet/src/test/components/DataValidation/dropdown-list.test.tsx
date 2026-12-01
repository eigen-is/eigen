// The list a drop-down rule offers types the picked item into the focus cell and closes; a rule that allows several
// items keeps the list open and types the ticked items in the list's order.

import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { clickRow } from '@workspace/ui/test/menu-rows';

installHappyDom();

const { act, createElement } = await import('react');
const { renderSheetDialog } = await import('../sheet-dialog');
const { DropdownList } = await import('../../../components/DataValidation/DropdownList');

const cell = (v: string) => ({ v, m: v });

// B2 holds `held` under a list rule of Yes, No and Maybe, and its list is open.
const openList = (several: boolean, held: string) =>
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
                        [null, cell(held)],
                    ],
                    dataValidations: {
                        v: {
                            ranges: [{ row: [0, 9], column: [1, 1] }],
                            order: 'a0',
                            rule: {
                                type: 'dropdown',
                                type2: several ? 'true' : '',
                                value1: 'Yes,No,Maybe',
                                value2: '',
                            },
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

test('a pick types the item into the cell and closes the list', async () => {
    const list = await openList(false, 'Yes');
    await clickRow('Maybe');
    expect(typed(list.applied())).toEqual([{ kind: 'input', sheet: 'id_1', cells: [[1, 1, { v: 'Maybe' }]] }]);
    expect(list.context().validationListOpen).toBe(false);
});

test('a rule that allows several keeps the list open and types the ticked items in its order', async () => {
    const list = await openList(true, 'Maybe');
    const yes = [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find(
        (row) => row.textContent === 'Yes',
    );
    await act(async () => yes?.click());
    expect(typed(list.applied())).toEqual([{ kind: 'input', sheet: 'id_1', cells: [[1, 1, { v: 'Yes,Maybe' }]] }]);
    expect(list.context().validationListOpen).toBe(true);
});
