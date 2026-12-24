// The Insert link dialog keeps the dialog contract: Apply stays live, and a cell range Sheets can't read, or none at
// all, says why under its field and takes the focus. The shared address field's own tests cover a web address, and the
// link card's tests how the dialog opens and comes back from the range picker.

import { expect, test } from 'bun:test';
import { expectFormContract, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { createElement } = await import('react');
const { renderSheetDialog, sheetDialogForm } = await import('../sheet-dialog');
const { LinkEditDialog } = await import('../../../components/LinkEditCard/LinkEditDialog');
type CellLinkType = import('@workspace/lib/sheets').CellLinkType;
type CellLink = import('@workspace/lib/sheets').CellLink;
type Op = import('@workspace/lib/sheets/ops').Op;

const SHEETS = [
    { id: 'id_1', name: 'Sheet1', order: 0, config: {}, data: [[null, null]] },
    { id: 'id_2', name: 'Sheet2', order: 1, config: {}, data: [[null, null]] },
];

// A link of this type on A1, a new one without an address.
const openLink =
    (originType: CellLinkType = 'webpage', originAddress = '') =>
    (d: Parameters<Parameters<typeof sheetDialogForm>[0]>[0]) =>
        d.showDialog(
            createElement(LinkEditDialog, {
                link: {
                    sheetId: 'id_1',
                    r: 0,
                    c: 0,
                    rc: '0_0',
                    originText: '',
                    originType,
                    originAddress,
                    position: { left: 0, top: 0, right: 74, bottom: 20 },
                    isEditing: true,
                },
            }),
        );

const problem = () => document.querySelector('[role="dialog"] [data-slot="field-error"]')?.textContent;

test('Insert link keeps the dialog contract', async () => {
    const form = sheetDialogForm(openLink('range'), { sheets: SHEETS });
    await expectFormContract({
        kind: 'dialog',
        render: form.render,
        submitLabel: 'Apply',
        firstField: 'Display text',
        onSubmit: form.apply,
        makeChanged: () => type('Cell range', 'Sheet1!B2'),
        makeInvalid: () => type('Cell range', 'A1:'),
        invalidField: 'Cell range',
        savesAtOnce: true,
    });
});

test('Apply keeps the dialog while the web address is empty', async () => {
    const dialog = await renderSheetDialog(openLink(), { sheets: SHEETS });
    await dialog.click('Apply');
    expect(dialog.context().sheets[0].data?.[0]?.[0]).toBeNull();
    expect(dialog.dialogs()).toHaveLength(1);
});

// Such as while the document loads again under an open dialog.
test('Apply keeps the dialog and what was typed while the grid takes no edit', async () => {
    const dialog = await renderSheetDialog(openLink(), { sheets: SHEETS });
    await dialog.type('Link address', 'https://eigen.is');
    await dialog.setContext((ctx) => {
        ctx.allowEdit = false;
    });
    await dialog.click('Apply');
    expect(dialog.dialogs()).toHaveLength(1);
    expect(dialog.field('Link address').value).toBe('https://eigen.is');
    await dialog.setContext((ctx) => {
        ctx.allowEdit = true;
    });
    await dialog.click('Apply');
    expect(dialog.dialogs()).toHaveLength(0);
});

test('an empty cell range says so once Apply is pressed', async () => {
    const dialog = await renderSheetDialog(openLink('range'), { sheets: SHEETS });
    await dialog.click('Apply');
    expect(problem()).toBe('Enter a cell range, such as A1:B10');
    expect(document.activeElement).toBe(dialog.field('Cell range'));
    await dialog.type('Cell range', 'A1:');
    expect(problem()).toBe('Please enter a valid cell range, such as Sheet1!A1:C8');
});

// The link the last batch written put on A1.
const saved = (batches: Op[][]) =>
    batches
        .at(-1)
        ?.flatMap((op) => (op.kind === 'input' ? (op.cells ?? []).map(([, , cell]) => cell?.link) : []))
        .find(Boolean);

test.each<[CellLinkType, string, CellLink]>([
    ['range', 'Sheet2!B2:C3', { type: 'range', ref: { sheet: 'id_2', rect: [1, 1, 2, 2] } }],
    ['range', 'b2', { type: 'range', ref: { sheet: 'id_1', rect: [1, 1, 1, 1] } }],
    ['sheet', 'Sheet2', { type: 'sheet', sheet: 'id_2' }],
])('a link to a %s typed as %s saves by the sheet id', async (originType, address, link) => {
    const dialog = await renderSheetDialog(openLink(originType, address), { sheets: SHEETS });
    await dialog.type('Display text', 'Go');
    await dialog.click('Apply');
    expect(saved(dialog.applied())).toEqual(link);
});
