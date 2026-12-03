// The fx box while a cell is open: a new context, such as a peer's edit, leaves the typed text alone, and the keys the
// box keeps, Alt+Enter and an IME's Enter, leave the edit open.

import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { stubMeasuringCanvas } from '../../state/factories/measuring-canvas';

stubMeasuringCanvas(installHappyDom());

const { act, createElement, createRef } = await import('react');
const { createRoot } = await import('react-dom/client');
const { WorkbookContext } = await import('../../../context');

import type { Recipe } from '../../../state/session';

const { FxEditor } = await import('../../../components/FxEditor');
const { defaultContext } = await import('../../../state');
const { RangePicker } = await import('../../../state');
type Context = import('../../../state').Context;
type SetContext = (recipe: Recipe) => void;

const refs = {
    globalCache: {
        scrollLeft: 0,
        scrollTop: 0,
        scrollListeners: new Set<() => void>(),
        linkCardHeld: { current: false },
    },
    cellInput: createRef<HTMLDivElement | null>(),
    fxInput: createRef<HTMLDivElement | null>(),
    canvas: createRef<HTMLCanvasElement | null>(),
    cellArea: createRef<HTMLDivElement | null>(),
    workbookContainer: createRef<HTMLDivElement | null>(),
    hooks: { current: {} },
};

// One selection object shared by every context below, so a new context moves nothing.
const SELECTIONS = [{ row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 }];

function contextShowing(editing = false): Context {
    return {
        ...defaultContext(refs),
        currentSheetId: 'id_1',
        allowEdit: true,
        selections: SELECTIONS,
        editingCellPosition: editing ? [0, 0] : [],
        picker: new RangePicker(),
    };
}

function render(root: ReturnType<typeof createRoot>, context: Context, setContext: SetContext = () => {}) {
    return act(async () => {
        root.render(
            createElement(
                WorkbookContext.Provider,
                {
                    value: {
                        context,
                        getContext: () => context,
                        setContext,
                        aspectLocked: false,
                        refs,
                        handleUndo: () => {},
                        handleRedo: () => {},
                        pasteClipboard: () => {},
                    },
                },
                createElement(FxEditor),
            ),
        );
    });
}

test('a peer edit landing mid-keystroke leaves the open edit alone', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    await render(root, contextShowing());
    const box = container.querySelector('#sheet-functionbox-cell');
    if (!box) throw new Error('fx box did not render');

    // What the user has typed so far, which only the editor writes.
    box.innerHTML = '=SUM(';
    await render(root, contextShowing(true));
    expect(box.innerHTML).toBe('=SUM(');

    await act(async () => root.unmount());
    container.remove();
});

test('Alt+Enter leaves the edit open', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const context = contextShowing(true);

    await render(root, context, (recipe) =>
        recipe(
            context,
            () => true,
            () => {},
        ),
    );
    const box = container.querySelector('#sheet-functionbox-cell');
    if (!box) throw new Error('fx box did not render');
    await act(async () => {
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true }));
    });

    expect(context.editingCellPosition).toEqual([0, 0]);

    await act(async () => root.unmount());
    container.remove();
});

test("the Enter that confirms a composition in the box is the IME's, and the next one reaches the grid", async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    let recipes = 0;

    await render(root, contextShowing(true), () => {
        recipes += 1;
    });
    const box = container.querySelector('#sheet-functionbox-cell');
    if (!box) throw new Error('fx box did not render');

    const enter = (init: KeyboardEventInit) =>
        act(() => {
            box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...init }));
        });
    enter({ keyCode: 229, isComposing: true });
    expect(recipes).toBe(0);
    enter({ keyCode: 13 });
    expect(recipes).toBe(1);

    await act(async () => root.unmount());
    container.remove();
});
