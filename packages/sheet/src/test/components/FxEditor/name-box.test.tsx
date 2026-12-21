// The name box shows the selection's reference and nothing more: nothing in it takes focus or shows a text cursor,
// and a press on it leaves the focus where it was, so a key pressed after clicking it still goes to the grid.

import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { WorkbookStore, workbookStore } = await import('../workbook-store');
const { workbookRefs } = await import('../../../context');
const { NameBox } = await import('../../../components/FxEditor/NameBox');
const { defaultContext } = await import('../../../state');

test('the name box names the selection and leaves the focus with the grid', async () => {
    const context = {
        ...defaultContext(workbookRefs()),
        sheets: [
            {
                id: 'id_1',
                name: 'sheet',
                order: 0,
                config: {},
                data: [
                    [null, null],
                    [null, null],
                ],
            },
        ],
        currentSheetId: 'id_1',
        selections: [{ row: [1, 1], column: [1, 1], row_focus: 1, column_focus: 1 }],
    };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
        root.render(createElement(WorkbookStore, { store: workbookStore(context) }, createElement(NameBox)));
    });

    expect(container.textContent).toBe('B2');
    expect(container.querySelector('[tabindex]')).toBeNull();
    expect(container.querySelector('.cursor-text')).toBeNull();
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    container.querySelector('[dir="ltr"]')?.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);

    await act(async () => root.unmount());
    container.remove();
});
