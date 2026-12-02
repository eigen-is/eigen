// A collaborator's ring on a mounted Workbook sits where your own selection would sit on the same cell: around the whole
// merge for a cell in a merge, and on the first row and column as anywhere else. Each case selects the cell with a click
// and compares the peer's box to your own selection's box.
import { afterEach, expect, test } from 'bun:test';
import { SHEET_DEFAULT_COL_WIDTH, SHEET_DEFAULT_ROW_HEIGHT } from '@workspace/lib/sheets';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import type { SheetSpec } from '../../book';
import { stored } from '../../document';

installHappyDom();

const { act, createElement, createRef } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Workbook } = await import('../../../components/Workbook');
type WorkbookInstance = import('../../../components/Workbook').WorkbookInstance;

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

async function mount(spec: SheetSpec) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const workbook = createRef<WorkbookInstance>();
    await act(async () => {
        root.render(createElement(Workbook, { ref: workbook, ...stored({ id: 's1', ...spec }) }));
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
    find('.sheet-cell-area').getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    const box = (selector: string) => {
        const { left, top, width, height } = find(selector).style;
        return { left, top, width, height };
    };
    // Puts a peer on the cell and selects it yourself, then gives both boxes.
    const both = async (r: number, c: number) => {
        await act(async () => {
            workbook.current?.setPresences([
                { clientId: 9, sheetId: 's1', username: 'Peer', color: '#e040fb', selection: { r, c } },
            ]);
        });
        for (const type of ['mousedown', 'mouseup']) {
            await act(async () => {
                const clientX = c * SHEET_DEFAULT_COL_WIDTH + 20;
                const clientY = r * SHEET_DEFAULT_ROW_HEIGHT + 5;
                find('.sheet-cell-table').dispatchEvent(new MouseEvent(type, { bubbles: true, clientX, clientY }));
            });
        }
        return { peer: box('.sheet-presence-selection'), own: box('.sheet-cell-selected') };
    };
    const all = (selector: string) => [...container.querySelectorAll(selector)];
    return { both, all };
}

test('a peer in a merge is ringed around the whole merge, as your own selection is', async () => {
    const { both } = await mount({ cells: { A8: 'm1' }, merges: ['A8:B9'] });
    const { peer, own } = await both(7, 0);
    expect(peer).toEqual(own);
    expect(peer.width).toBe(`${2 * SHEET_DEFAULT_COL_WIDTH - 1}px`);
    expect(peer.height).toBe(`${2 * SHEET_DEFAULT_ROW_HEIGHT - 1}px`);
});

test('a peer on a cell inside a merge, past its first cell, is ringed around the whole merge', async () => {
    const { both } = await mount({ cells: { A8: 'm1' }, merges: ['A8:B9'] });
    const { peer, own } = await both(8, 1);
    expect(peer).toEqual(own);
    expect(peer.top).toBe(`${7 * SHEET_DEFAULT_ROW_HEIGHT}px`);
});

test('a peer on A1 is ringed as your own selection on A1 is', async () => {
    const { both, all } = await mount({ cells: { A1: 3 } });
    const { peer, own } = await both(0, 0);
    expect(peer).toEqual(own);
    expect(peer).toEqual({ left: '0px', top: '0px', width: '99px', height: '19px' });
    expect(all('.sheet-presence-first-row')).toHaveLength(1);
});

test('a peer below row 1 carries its name above the box', async () => {
    const { both, all } = await mount({ cells: { A1: 3 } });
    await both(4, 0);
    expect(all('.sheet-presence-selection')).toHaveLength(1);
    expect(all('.sheet-presence-first-row')).toHaveLength(0);
});

// Rows 1 to 4 and columns A to C frozen, so each of the four panes draws the ring and clips it.
const FROZEN: SheetSpec = { fields: { frozenRows: 4, frozenColumns: 3 }, merges: ['A4:A5', 'C7:D7'] };

test('a peer in a merge across a frozen split is ringed whole, and named once', async () => {
    const { both, all } = await mount(FROZEN);
    for (const [r, c] of [
        [3, 0],
        [6, 2],
    ]) {
        const { peer, own } = await both(r, c);
        expect(peer).toEqual(own);
        expect(all('.sheet-presence-selection')).toHaveLength(4);
        expect(all('.collaboration-cursor__label')).toHaveLength(1);
    }
});

test("a peer on the main pane's first row carries its name below the box, as on row 1", async () => {
    const { both, all } = await mount(FROZEN);
    await both(4, 4);
    expect(all('.sheet-presence-first-row')).toHaveLength(4);
    expect(all('.collaboration-cursor__label')).toHaveLength(1);
});

test("a peer on a merge's lower cell is named by the pane holding the merge's first cell", async () => {
    const { both, all } = await mount(FROZEN);
    await both(4, 0);
    const [label] = all('.collaboration-cursor__label');
    // The corner pane sits at the cell area's origin; the column pane below it starts at the frozen rows' edge.
    const region = label?.closest('.sheet-presence-selection')?.parentElement?.parentElement;
    expect(region instanceof HTMLElement && region.style.top).toBe('0px');
});
