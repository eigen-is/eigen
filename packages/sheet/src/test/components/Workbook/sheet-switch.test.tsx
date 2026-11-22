import { afterEach, expect, mock, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { checkRows, clickRow, menuRows } from '@workspace/ui/test/menu-rows';
import { stored } from '../../state/factories/stored';

installHappyDom();

const { act, createElement, createRef } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Workbook } = await import('../../../components/Workbook');
type Sheet = import('../../../state').Sheet;
type WorkbookInstance = import('../../../components/Workbook').WorkbookInstance;

// Tab order is `order`, not array position: the workbook opens on One, not on array-first Two or on Hidden.
function sheets(): Sheet[] {
    return [
        { id: 's2', name: 'Two', order: 2, row: 30, column: 6, celldata: [], config: {}, defaultRowHeight: 40 },
        { id: 'hidden', name: 'Hidden', order: 0, hide: 1, row: 10, column: 5, celldata: [], config: {} },
        { id: 's1', name: 'One', order: 1, row: 20, column: 5, celldata: [], config: {} },
    ];
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
    mock.restore();
    await cleanup?.();
    cleanup = undefined;
});

async function mountWorkbook(props: Record<string, unknown> = {}) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const ref = createRef<WorkbookInstance>();
    const data = sheets();
    // A fresh hooks object per render, the way an app passes an inline literal.
    const render = () =>
        act(async () => {
            root.render(
                createElement(Workbook, {
                    ref,
                    ...stored(data),
                    hooks: {},
                    ...props,
                }),
            );
        });
    await render();
    cleanup = async () => {
        await act(async () => root.unmount());
        container.remove();
    };
    const workbook = () => {
        if (!ref.current) throw new Error('workbook did not mount');
        return ref.current;
    };
    const current = () => container.querySelector('[aria-current="true"] span')?.textContent;
    return { container, render, workbook, current };
}

function tab(container: HTMLElement, name: string) {
    const span = [...container.querySelectorAll('[role="button"] span')].find((s) => s.textContent === name);
    if (!span?.parentElement) throw new Error(`tab ${name} did not render`);
    return span.parentElement;
}

// All sheets is the choice of sheet: the visible ones in tab order, the current one checked.
test('All sheets lists the visible sheets in tab order, checks the current one and switches to a pick', async () => {
    const { container, current } = await mountWorkbook();
    const open = () =>
        act(async () => {
            container
                .querySelector('button[aria-label="All sheets"]')
                ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        });
    await open();
    expect(checkRows()).toEqual([
        ['One', 'true'],
        ['Two', 'false'],
    ]);
    await clickRow('Two');
    expect(current()).toBe('Two');
    await open();
    expect(checkRows()).toEqual([
        ['One', 'false'],
        ['Two', 'true'],
    ]);
});

// A tab's menu in the one menu order: Delete, which Google puts first, goes last and red.
test("a tab's right-click menu reads Rename, Duplicate, color and Hide, the moves, then Delete alone", async () => {
    const { container } = await mountWorkbook();
    await act(async () => {
        tab(container, 'Two').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(menuRows()).toEqual([
        'Rename',
        'Duplicate',
        '—',
        'Change color',
        'Hide',
        '—',
        'Move left',
        'Move right',
        '—',
        'Delete',
    ]);
    expect(document.querySelector('[data-variant="destructive"]')?.textContent).toBe('Delete');
});

// A cell's menu in the one menu order: Clear contents with the other object actions, the deletes last and red.
test("a cell's right-click menu puts Delete row and Delete column last, alone and red", async () => {
    const { container } = await mountWorkbook();
    const cellArea = container.querySelector('.sheet-cell-area');
    if (!cellArea) throw new Error('no cell area');
    await act(async () => {
        cellArea.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 40 }),
        );
    });
    expect(menuRows()).toEqual([
        'Cut',
        'Copy',
        'Paste',
        '—',
        'Insert 1 row above',
        'Insert 1 column to the left',
        '—',
        'Insert link',
        'Tick box',
        '—',
        'Clear contents',
        'Create a filter',
        'Sort range A → Z',
        'Sort range Z → A',
        '—',
        'Delete row',
        'Delete column',
    ]);
    expect(
        [...document.querySelectorAll('[data-variant="destructive"]')].map((row) => row.textContent?.trim()),
    ).toEqual(['Delete row', 'Delete column']);
});
