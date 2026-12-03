// The hovered column's menu arrow shows only while the user may edit, and follows a change of rights while the
// same column stays hovered. A selected column's highlight follows the selection and the column edges.

import { afterEach, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act, createElement, createRef } = await import('react');
const { createRoot } = await import('react-dom/client');
const { WorkbookContext } = await import('../../../context');
const { ColumnHeader } = await import('../../../components/SheetOverlay/ColumnHeader');
const { defaultContext } = await import('../../../state');
type GlobalCache = import('../../../state').GlobalCache;
type Context = import('../../../state').Context;

const globalCache: GlobalCache = {
    scrollLeft: 0,
    scrollTop: 0,
    scrollListeners: new Set<() => void>(),
    linkCardHeld: { current: false },
};
const refs = {
    globalCache,
    cellInput: createRef<HTMLDivElement | null>(),
    fxInput: createRef<HTMLDivElement | null>(),
    canvas: createRef<HTMLCanvasElement | null>(),
    cellArea: createRef<HTMLDivElement | null>(),
    workbookContainer: createRef<HTMLDivElement | null>(),
    hooks: { current: {} },
};

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
    document.body.innerHTML = '';
});

function contextWith(): Context {
    return {
        ...defaultContext(refs),
        currentSheetId: 'id_1',
        visibledatacolumn: [100, 200],
        visibledatarow: [20],
    };
}

// The column header mounted in a provider, with a render of the next context.
async function mount() {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const render = (context: Context) =>
        act(async () =>
            root.render(
                createElement(
                    WorkbookContext.Provider,
                    {
                        value: {
                            context,
                            getContext: () => context,
                            setContext: () => {},
                            aspectLocked: false,
                            refs,
                            handleUndo: () => {},
                            handleRedo: () => {},
                            pasteClipboard: () => {},
                        },
                    },
                    createElement(ColumnHeader),
                ),
            ),
        );
    cleanup = async () => {
        await act(async () => root.unmount());
        container.remove();
    };

    refs.cellArea.current = document.createElement('div');
    return { container, render };
}

test('losing edit rights while the same column stays hovered hides its menu arrow', async () => {
    const { container, render } = await mount();
    await render(contextWith());
    const header = container.querySelector('.sheet-col-header');
    if (!(header instanceof HTMLElement)) throw new Error('no column header');
    await act(async () => {
        header.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 50 }));
    });
    expect(container.querySelector('.header-arrow')).not.toBeNull();

    await render({ ...contextWith(), allowEdit: false });
    expect(container.querySelector('.sheet-col-header-hover')).not.toBeNull();
    expect(container.querySelector('.header-arrow')).toBeNull();
});

// The highlight of a selected column is laid out from the column edges, so a resize moves it with the same selection.
test("a selected column's highlight follows the selection and the column edges", async () => {
    const { container, render } = await mount();
    const selections = [{ row: [0, 0], column: [1, 1], row_focus: 0, column_focus: 1 }];
    const wider = [150, 300];
    const box = () => {
        const highlight = container.querySelector<HTMLElement>('.sheet-col-header-selected');
        return [highlight?.style.left, highlight?.style.width];
    };
    await render({ ...contextWith(), selections });
    expect(box()).toEqual(['100px', '99px']);
    await render({ ...contextWith(), selections, visibledatacolumn: wider });
    expect(box()).toEqual(['150px', '149px']);
    await render({
        ...contextWith(),
        selections: [{ ...selections[0], column: [0, 0] }],
        visibledatacolumn: wider,
    });
    expect(box()).toEqual(['0px', '149px']);
});
