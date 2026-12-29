import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { reader, workbookOf } from '../../book';

installHappyDom();

const { createElement } = await import('react');
const { renderInDocument } = await import('@workspace/ui/test/render-in-document');
const { WorkbookStore, workbookStore } = await import('../workbook-store');
const { workbookRefs } = await import('../../../context');
const { SelectionAnnouncer } = await import('../../../components/SheetOverlay/selection-announcer');
const { defaultContext } = await import('../../../state');
type Selection = import('../../../state').Selection;

async function announced(selections: Selection[] | undefined) {
    const store = workbookStore({
        ...defaultContext(workbookRefs()),
        book: reader(workbookOf({ id: 's1', cells: { B2: 'Total' } })),
        currentSheetId: 's1',
        selections,
    });
    const { container } = await renderInDocument(
        createElement(WorkbookStore, { store }, createElement(SelectionAnnouncer)),
    );
    return container.querySelector('#sr-selection')?.textContent;
}

test('the selected range and its focus value are read out', async () => {
    expect(await announced([{ row: [1, 1], column: [1, 1], row_focus: 1, column_focus: 1 }])).toBe('B. 2 Total');
});

test('a whole column is read out by its letter', async () => {
    const column = { row: [0, 99], column: [1, 1], row_focus: 1, column_focus: 1, column_select: true };
    expect(await announced([column])).toBe('Column B Total');
});

test('with nothing selected the focus lock help is read out', async () => {
    expect(await announced(undefined)).toStartWith('A1. To release the sheet focus lock');
});
