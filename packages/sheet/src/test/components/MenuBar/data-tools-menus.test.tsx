// The data tools other menus reach: Insert › Tick box puts a tick-box rule on the selection, and Format › Conditional
// formatting adds a color scale or a data bar over it and deletes every rule of the sheet at once.

import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { clickRow, openSubmenu } from '@workspace/ui/test/menu-rows';

installHappyDom();

const { createElement } = await import('react');
const { renderSheetDialog } = await import('../sheet-dialog');
const { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } = await import(
    '@workspace/ui/components/dropdown-menu'
);
const { InsertMenu } = await import('../../../components/MenuBar/insert-menu');
const { ConditionalFormattingSubmenu } = await import('../../../components/MenuBar/conditional-formatting-menu');
type ReactNode = import('react').ReactNode;

const cell = (v: number) => ({ v, m: String(v) });

// A menu open over A1:A3, which holds numbers, and a rule over A1:A3.
const openMenu = (rows: () => ReactNode) =>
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
                    conditionalFormats: {
                        r: {
                            type: 'dataBar',
                            ranges: [{ row: [0, 2], column: [0, 0] }],
                            order: 'a0',
                            format: ['#000'],
                        },
                    },
                },
            ],
            selections: [{ row: [0, 2], column: [0, 0], row_focus: 0, column_focus: 0 }],
        },
        () =>
            createElement(
                DropdownMenu,
                { open: true },
                createElement(DropdownMenuTrigger, null, 'Menu'),
                createElement(DropdownMenuContent, null, rows()),
            ),
    );

test('Insert › Tick box puts a tick-box rule on the selection', async () => {
    const menu = await openMenu(() => createElement(InsertMenu));
    await clickRow('Tick box');
    expect(menu.applied()).toMatchObject([
        [{ kind: 'record', type: 'validation', set: { ranges: [[0, 0, 2, 0]], rule: { type: 'checkbox' } } }],
    ]);
});

test('Conditional formatting › Color scale adds the preset over the selection', async () => {
    const menu = await openMenu(() => createElement(ConditionalFormattingSubmenu));
    await openSubmenu('Conditional formatting');
    await openSubmenu('Color scale');
    await clickRow('Red-white color gradation');
    expect(menu.applied()).toMatchObject([
        [{ kind: 'record', type: 'conditionalFormat', set: { type: 'colorGradation', ranges: [[0, 0, 2, 0]] } }],
    ]);
});

test('Conditional formatting › Delete rule › Delete sheet rules deletes every rule of the sheet', async () => {
    const menu = await openMenu(() => createElement(ConditionalFormattingSubmenu));
    await openSubmenu('Conditional formatting');
    await openSubmenu('Delete rule');
    await clickRow('Delete sheet rules');
    expect(menu.applied()).toEqual([
        [{ kind: 'record', sheet: 'id_1', type: 'conditionalFormat', id: expect.any(String) }],
    ]);
});
