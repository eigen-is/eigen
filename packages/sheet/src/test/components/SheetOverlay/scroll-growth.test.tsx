// A mounted Workbook grows its grid as the cell area is scrolled to the end of the axis the scroll moved on, and a
// scroll tick anywhere else lays nothing out, also when the other axis already stands at its end.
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

// The grid of a sheet whose columns past A are hidden, so the cell area can never scroll right: it stands at its end.
async function mount() {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const data = stored({ id: 's1', name: 'One', cells: { A1: 'a' }, columns: [[[1, 16_383], { hidden: 1 }]] });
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
    const grid = () => ({ height: Number.parseFloat(find('.sheet-cell-table').style.height), width: SCREEN.width });
    Object.defineProperties(area, {
        clientHeight: { get: () => SCREEN.height },
        clientWidth: { get: () => SCREEN.width },
        scrollHeight: { get: () => grid().height },
        scrollWidth: { get: () => grid().width },
    });
    const scrollTo = (top: number) =>
        act(async () => {
            area.scrollTop = top;
            area.dispatchEvent(new Event('scroll'));
        });
    return { grid, scrollTo };
}

test('a scroll to the bottom grows the grid a screen past it', async () => {
    const { grid, scrollTo } = await mount();
    const before = grid().height;
    await scrollTo(before - SCREEN.height);
    expect(grid().height).toBeGreaterThan(before + SCREEN.height);
});

test('a scroll tick short of the bottom lays nothing out, though the area stands at its right end', async () => {
    const { grid, scrollTo } = await mount();
    const reach = spyOn(view, 'reachView');
    try {
        for (let tick = 1; tick <= 50; tick += 1) await scrollTo(tick * 10);
        expect(reach).not.toHaveBeenCalled();
        await scrollTo(grid().height - SCREEN.height);
        expect(reach).toHaveBeenCalledTimes(1);
    } finally {
        reach.mockRestore();
    }
});
