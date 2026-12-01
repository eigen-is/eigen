// A mounted Workbook grows its grid as the cell area is scrolled to the end of the axis the scroll moved on, and a
// scroll tick anywhere else lays nothing out, also when the other axis stands at its end, as one whose lines are hidden.
import { afterEach, expect, spyOn, test } from 'bun:test';
import { SHEET_COLUMN_HEADER_HEIGHT, SHEET_ROW_HEADER_WIDTH } from '@workspace/lib/sheets';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { stored } from '../../document';

installHappyDom();

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Workbook } = await import('../../../components/Workbook');
const view = await import('../../../state/view');

const SCREEN = { width: 600, height: 400 };

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

// The grid of a sheet whose lines past the first on axis `stuck` are hidden, so the cell area stands at that end.
async function mount(stuck: 'bottom' | 'right') {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const data = stored({
        id: 's1',
        cells: { A1: 'a' },
        rows: stuck === 'bottom' ? [[[1, 1_048_575], { hidden: 1 }]] : [],
        columns: stuck === 'right' ? [[[1, 16_383], { hidden: 1 }]] : [],
    });
    await act(async () => {
        root.render(createElement(Workbook, data));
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
    // The canvas's placeholder sizes the screen the context lays out a screen past.
    const placeholder = find('.h-full.block');
    Object.defineProperties(placeholder, {
        clientHeight: { get: () => SCREEN.height + SHEET_COLUMN_HEADER_HEIGHT },
        clientWidth: { get: () => SCREEN.width + SHEET_ROW_HEADER_WIDTH },
    });
    await act(async () => window.dispatchEvent(new Event('resize')));
    const area = find('.sheet-cell-area');
    // happy-dom lays nothing out: the area's size is the screen, its content the grid the context laid out.
    const table = find('.sheet-cell-table');
    const grid = () => ({
        height: stuck === 'bottom' ? SCREEN.height : Number.parseFloat(table.style.height),
        width: stuck === 'right' ? SCREEN.width : Number.parseFloat(table.style.width),
    });
    Object.defineProperties(area, {
        clientHeight: { get: () => SCREEN.height },
        clientWidth: { get: () => SCREEN.width },
        scrollHeight: { get: () => grid().height },
        scrollWidth: { get: () => grid().width },
    });
    const scrollTo = (to: number) =>
        act(async () => {
            if (stuck === 'right') area.scrollTop = to;
            else area.scrollLeft = to;
            area.dispatchEvent(new Event('scroll'));
        });
    return { grid, scrollTo };
}

test('a scroll to the bottom grows the grid a screen past it', async () => {
    const { grid, scrollTo } = await mount('right');
    const before = grid().height;
    await scrollTo(before - SCREEN.height);
    expect(grid().height).toBeGreaterThan(before + SCREEN.height);
});

for (const [stuck, end, size] of [
    ['right', 'bottom', 'height'],
    ['bottom', 'right end', 'width'],
] as const) {
    test(`a scroll tick short of the ${end} lays nothing out, though the area stands at its ${stuck} end`, async () => {
        const { grid, scrollTo } = await mount(stuck);
        const reach = spyOn(view, 'reachView');
        try {
            for (let tick = 1; tick <= 50; tick += 1) await scrollTo(tick * 10);
            expect(reach).not.toHaveBeenCalled();
            await scrollTo(grid()[size] - SCREEN[size]);
            expect(reach).toHaveBeenCalledTimes(1);
        } finally {
            reach.mockRestore();
        }
    });
}
