// A mounted Workbook grows its grid as the cell area is scrolled to the end of the axis the scroll moved on, and a
// scroll tick anywhere else lays nothing out, also when the other axis stands at its end, as one whose lines are hidden.
// A scroll the grid asks for, as a switch of sheets does, is the one the next version lays out on, before the tick.
import { afterEach, expect, spyOn, test } from 'bun:test';
import { SHEET_COLUMN_HEADER_HEIGHT, SHEET_ROW_HEADER_WIDTH } from '@workspace/lib/sheets';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { Op } from '@workspace/lib/sheets/ops';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import type { SheetSpec } from '../../book';
import { workbookOf } from '../../book';
import { documentOf } from '../../document';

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

// The grid of a sheet whose lines past the first on axis `stuck` are hidden, so the cell area stands at that end, with
// the `others` after it.
async function mount(stuck: 'bottom' | 'right', others: SheetSpec[] = []) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const first: SheetSpec = {
        id: 's1',
        cells: { A1: 'a' },
        rows: stuck === 'bottom' ? [[[1, 1_048_575], { hidden: 1 }]] : [],
        columns: stuck === 'right' ? [[[1, 16_383], { hidden: 1 }]] : [],
    };
    const data = documentOf(encodeBook(workbookOf(first, ...others).content()));
    await act(async () => {
        root.render(createElement(Workbook, { stored: data.stored }));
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
    const select = (name: string) =>
        act(async () => {
            const tab = [...container.querySelectorAll('[role="button"]')].find((each) => each.textContent === name);
            if (!(tab instanceof HTMLElement)) throw new Error(`no tab ${name}`);
            tab.click();
        });
    // A peer's batch, and the frame its version waits for.
    const peer = (ops: Op[]) =>
        act(async () => {
            data.peers(0, { g: 0, now: 45_000, seed: 1, ops });
            await new Promise((done) => setTimeout(done, 50));
        });
    return { area, grid, scrollTo, select, peer };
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

test('a switch back to a sheet scrolled far lays the next version out on its scroll, before the browser ticks', async () => {
    const { area, grid, scrollTo, select, peer } = await mount('right', [{}]);
    for (let screen = 0; screen < 5; screen += 1) await scrollTo(grid().height - SCREEN.height);
    const far = area.scrollTop;
    await select('Sheet2');
    await scrollTo(0);
    await select('Sheet1');
    expect(area.scrollTop).toBe(far);
    // The browser has not ticked for the scroll the switch set when a peer's row height lays the view out.
    await peer([{ kind: 'format', sheet: 's1', lines: 'rows', spans: [[0, 0]], set: { size: 30, custom: 1 } }]);
    expect(grid().height).toBeGreaterThanOrEqual(far + SCREEN.height);
});
