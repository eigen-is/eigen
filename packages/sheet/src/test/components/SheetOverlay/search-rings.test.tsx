// The find bar's matches on a mounted Workbook: the active match is ringed wherever it sits in the list, and the other
// matches are drawn only where the view shows them.
import { afterEach, expect, test } from 'bun:test';
import { SHEET_DEFAULT_ROW_HEIGHT } from '@workspace/lib/sheets';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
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

test('the active match past the first hundreds is ringed, and matches out of view are not drawn', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const workbook = createRef<WorkbookInstance>();
    await act(async () => {
        root.render(createElement(Workbook, { ref: workbook, ...stored({ id: 's1', cells: { A1: 'x', A600: 'x' } }) }));
    });
    cleanup = async () => {
        await act(async () => root.unmount());
        container.remove();
    };
    const matches = Array.from({ length: 600 }, (_, r) => ({ sheetId: 's1', r, c: 0 }));
    await act(async () => {
        workbook.current?.setSearchHighlights(matches);
        workbook.current?.revealSearchMatch({ sheetId: 's1', r: 499, c: 0 });
    });
    const active = [...container.querySelectorAll('.eigen-search-match-active')];
    expect(active).toHaveLength(1);
    expect(active[0] instanceof HTMLElement && active[0].style.top).toBe(`${499 * SHEET_DEFAULT_ROW_HEIGHT}px`);
    const drawn = [...container.querySelectorAll('.sheet-search-highlight')];
    expect(drawn.length).toBeLessThan(100);
});
