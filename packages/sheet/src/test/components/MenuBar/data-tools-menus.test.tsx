// A data tool another menu reaches: Insert › Tick box puts a tick-box rule on the selection.

import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { clickRow } from '@workspace/ui/test/menu-rows';

installHappyDom();

const { createElement } = await import('react');
const { renderSheetDialog } = await import('../sheet-dialog');
const { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } = await import(
    '@workspace/ui/components/dropdown-menu'
);
const { InsertMenu } = await import('../../../components/MenuBar/insert-menu');

const cell = (v: number) => ({ v, m: String(v) });

// The Insert menu open over A1:A3, which holds numbers.
const openInsertMenu = () =>
    renderSheetDialog(
        () => {},
        {
            sheets: [
                {
                    id: 'id_1',
                    name: 'Sheet1',
                    order: 0,
                    config: {},
                    data: [[cell(1)], [cell(2)], [cell(3)]],
                },
            ],
            selections: [{ row: [0, 2], column: [0, 0], row_focus: 0, column_focus: 0 }],
        },
        () =>
            createElement(
                DropdownMenu,
                { open: true },
                createElement(DropdownMenuTrigger, null, 'Menu'),
                createElement(DropdownMenuContent, null, createElement(InsertMenu)),
            ),
    );

test('Insert › Tick box puts a tick-box rule on the selection', async () => {
    const menu = await openInsertMenu();
    await clickRow('Tick box');
    expect(menu.applied()).toMatchObject([
        [{ kind: 'record', type: 'validation', set: { ranges: [[0, 0, 2, 0]], rule: { type: 'checkbox' } } }],
    ]);
});
