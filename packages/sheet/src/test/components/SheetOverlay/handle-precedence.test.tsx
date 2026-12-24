// A mounted Workbook's selection handles against what the cell under them paints. A press on the move band at a corner
// mark starts a move, as anywhere on the band, since a mark claims nothing. A press on a handle over a list chevron or
// a tick box is left to the cell, which opens the list or ticks the box.
import { afterEach, expect, test } from 'bun:test';
import type { DataValidationRule } from '@workspace/lib/sheets';
import { SHEET_DEFAULT_COL_WIDTH } from '@workspace/lib/sheets';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { stored } from '../../document';
import { listRule, tickBox } from '../../state/factories/validations';

installHappyDom();

const { act, createElement, createRef } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Workbook } = await import('../../../components/Workbook');
type WorkbookInstance = import('../../../components/Workbook').WorkbookInstance;

const NUMBER_RULE: DataValidationRule = { type: 'number', condition: 'greaterThan', values: [3] };
const LIST_RULE = listRule(['Red', 'Green']);
const TICK_RULE = tickBox();

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

// Where column c starts in the cell area.
const left = (c: number) => c * SHEET_DEFAULT_COL_WIDTH;

// Row 1: A a comment, B a number that fails its rule, C a list, D a tick box.
async function mount() {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const workbook = createRef<WorkbookInstance>();
    const data = stored({
        id: 's1',
        name: 'One',
        cells: { A1: 'a', B1: 1, D1: false },
        records: {
            comment: { c1: { row: 0, column: 0 } },
            validation: {
                v1: { ranges: [[0, 1, 0, 1]], order: 'a0', rule: NUMBER_RULE },
                v2: { ranges: [[0, 2, 0, 2]], order: 'a1', rule: LIST_RULE },
                v3: { ranges: [[0, 3, 0, 3]], order: 'a2', rule: TICK_RULE },
            },
        },
    });
    const commentCards = { c1: { id: 'c1', title: 'One', description: '', chatName: 'c1.eigenchat' } };
    await act(async () => {
        root.render(createElement(Workbook, { ref: workbook, ...data, commentCards }));
    });
    cleanup = async () => {
        await act(async () => root.unmount());
        container.remove();
    };
    const find = (selector: string) => {
        const element = container.querySelector(selector);
        if (!(element instanceof HTMLElement)) throw new Error(`no ${selector}`);
        return element;
    };
    // happy-dom lays nothing out, and a press outside the area's rect is no press on a cell.
    find('.sheet-cell-area').getBoundingClientRect = () => new DOMRect(0, 0, 600, 400);
    // Selects the cell with a click near its left edge, clear of what it paints, then presses one of its handles.
    const pressHandle = async (c: number, handle: string, clientX: number, clientY: number) => {
        for (const type of ['mousedown', 'mouseup']) {
            await act(async () => {
                const click = new MouseEvent(type, { bubbles: true, clientX: left(c) + 20, clientY: 10 });
                find('.sheet-cell-table').dispatchEvent(click);
            });
        }
        const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX, clientY });
        await act(async () => {
            find(handle).dispatchEvent(press);
        });
        return press;
    };
    const moving = () => find('.sheet-cell-selected-move').style.display === 'block';
    return { find, pressHandle, moving, workbook };
}

test('a press on the move band at a comment mark starts a move', async () => {
    const { pressHandle, moving } = await mount();
    await pressHandle(0, '.sheet-cs-draghandle-top', left(1) - 3, 1);
    expect(moving()).toBe(true);
});

test('a press on the move band at an invalid mark starts a move', async () => {
    const { pressHandle, moving } = await mount();
    await pressHandle(1, '.sheet-cs-draghandle-left', left(1) + 1, 5);
    expect(moving()).toBe(true);
});

test('a press on the fill handle over a list chevron starts no fill drag and no move', async () => {
    const { pressHandle, moving, find } = await mount();
    await pressHandle(2, '.sheet-cs-fillhandle', left(3) - 6, 13);
    expect(moving()).toBe(false);
    expect(find('.sheet-cell-area').style.cursor).not.toBe('crosshair');
});

// A press that prevents its default leaves the focus where it is, so the arrows would not reach the grid.
test('a press on the move band over a tick box ticks it and gives the grid the focus', async () => {
    const { pressHandle, moving, workbook } = await mount();
    const press = await pressHandle(3, '.sheet-cs-draghandle-bottom', left(3) + SHEET_DEFAULT_COL_WIDTH / 2, 10);
    expect(workbook.current?.book().sheet('s1')?.value(0, 3)).toBe(true);
    expect(moving()).toBe(false);
    expect(press.defaultPrevented).toBe(false);
});
