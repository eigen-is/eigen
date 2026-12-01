// The filter menu a filtered column's header button opens: its footer says Apply, which hides the rows whose values
// were unticked and closes the menu, and Cancel closes it with the filter as it was. Its sort rows sort the rows under
// the header by the column, and Clear filter takes the filter away.

import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act, createElement } = await import('react');
const { renderSheetDialog } = await import('../sheet-dialog');
const { FilterMenu } = await import('../../../components/ContextMenu/FilterMenu');

const cell = (v: string) => ({ v, m: v });

// A1:A3 under a filter, with its menu open on column A.
const openFilterMenu = () =>
    renderSheetDialog(
        () => {},
        {
            sheets: [
                {
                    name: 'sheet',
                    id: 'id_1',
                    order: 0,
                    config: {},
                    data: [[cell('Fruit')], [cell('apple')], [cell('pear')]],
                    filterRange: { row: [0, 2], column: [0, 0] },
                },
            ],
            filterContextMenu: { x: 0, y: 0, col: 0, startRow: 0, endRow: 2, startCol: 0, endCol: 0 },
        },
        () => createElement(FilterMenu),
    );

const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('[data-slot="popover-content"] button')].find(
        (b) => b.textContent === label,
    );

test('Cancel closes the menu and filters nothing', async () => {
    const menu = await openFilterMenu();
    await act(async () => button('Cancel')?.click());
    expect(menu.context().sheets[0].config?.rowhidden ?? {}).toEqual({});
    expect(menu.context().filterContextMenu).toBeUndefined();
});

test('Apply hides the rows of the unticked values on its column and closes the menu', async () => {
    const menu = await openFilterMenu();
    const pear = [...document.querySelectorAll('[data-slot="popover-content"] label')].find((label) =>
        label.textContent?.startsWith('pear'),
    );
    await act(async () => pear?.querySelector<HTMLElement>('[role="checkbox"]')?.click());
    await act(async () => button('Apply')?.click());
    expect(menu.applied()).toEqual([
        [
            {
                kind: 'record',
                sheet: 'id_1',
                type: 'filterColumn',
                id: expect.any(String),
                set: { filter: expect.any(String), column: 0, rows: [[2, 2]] },
                whole: 1,
            },
        ],
    ]);
    expect(menu.context().filterContextMenu).toBeUndefined();
});

test('a sort sorts the rows below the header by its column', async () => {
    const menu = await openFilterMenu();
    await act(async () => button('Descending sort')?.click());
    expect(menu.derived()).toEqual([
        { kind: 'sort', sheet: 'id_1', rect: [1, 0, 2, 0], keys: [{ column: 0, ascending: false }] },
    ]);
});

test('Clear filter takes the filter away', async () => {
    const menu = await openFilterMenu();
    await act(async () => button('Clear filter')?.click());
    expect(menu.applied()).toEqual([[{ kind: 'record', sheet: 'id_1', type: 'filter', id: expect.any(String) }]]);
});
