// The fx box while a cell is open: a new context, such as a peer's edit, leaves the typed text alone, and the keys the
// box keeps, Alt+Enter and an IME's Enter, leave the edit open.

import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { reader, workbookOf } from '../../book';
import { stubMeasuringCanvas } from '../../state/factories/measuring-canvas';

stubMeasuringCanvas(installHappyDom());

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { WorkbookStore, workbookStore } = await import('../workbook-store');
const { workbookRefs } = await import('../../../context');

import type { Recipe } from '../../../state/session';

const { FxEditor } = await import('../../../components/FxEditor');
const { defaultContext } = await import('../../../state');
const { RangePicker } = await import('../../../state');
type Context = import('../../../state').Context;

const refs = workbookRefs();

// One selection object shared by every context below, so a new context moves nothing.
const SELECTIONS = [{ row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 }];

function contextShowing(editing = false, a1 = 'stored'): Context {
    return {
        ...defaultContext(refs),
        book: reader(workbookOf({ id: 'id_1', cells: { A1: a1 } })),
        currentSheetId: 'id_1',
        allowEdit: true,
        selections: SELECTIONS,
        editingCellPosition: editing ? [0, 0] : [],
        picker: new RangePicker(),
    };
}

// The fx box over a store of `context`, its recipes going to `setContext` when the test counts them.
async function mount(context: Context, setContext?: (recipe: Recipe) => void) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const store = workbookStore(context);
    await act(async () => {
        root.render(createElement(WorkbookStore, { store, setContext }, createElement(FxEditor)));
    });
    const box = container.querySelector('#sheet-functionbox-cell');
    if (!box) throw new Error('fx box did not render');
    const unmount = async () => {
        await act(async () => root.unmount());
        container.remove();
    };
    return { store, box, unmount };
}

test('a peer edit landing mid-keystroke leaves the open edit alone', async () => {
    const { store, box, unmount } = await mount(contextShowing());
    expect(box.innerHTML).toBe('stored');

    await act(async () => store.replace(contextShowing(true)));
    // What the user has typed so far, which only the editor writes.
    box.innerHTML = '=SUM(';
    await act(async () => store.replace(contextShowing(true, 'from a peer')));
    expect(box.innerHTML).toBe('=SUM(');

    await unmount();
});

test('Alt+Enter leaves the edit open', async () => {
    const { store, box, unmount } = await mount(contextShowing(true));
    await act(async () => {
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true }));
    });

    expect(store.getContext().editingCellPosition).toEqual([0, 0]);

    await unmount();
});

test("the Enter that confirms a composition in the box is the IME's, and the next one reaches the grid", async () => {
    let recipes = 0;
    const { box, unmount } = await mount(contextShowing(true), () => {
        recipes += 1;
    });

    const enter = (init: KeyboardEventInit) =>
        act(() => {
            box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...init }));
        });
    enter({ keyCode: 229, isComposing: true });
    expect(recipes).toBe(0);
    enter({ keyCode: 13 });
    expect(recipes).toBe(1);

    await unmount();
});
