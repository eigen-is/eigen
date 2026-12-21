// An arrow key moves the selection and renders only the parts that show it. The menu bar, the format toolbar for a
// cell of the same look, the tabs, the overlay's regions, the chart's frame and the filter menu stay as they were in
// the commit the key makes, and no more parts render than show the focus. In happy-dom nothing is laid out, so every
// arrow also scrolls and makes a second commit: the commit counted is the one in which the name box shows the new
// selection.

import { beforeAll, expect, test } from 'bun:test';
import { newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { listRule } from '../../state/factories/validations';
import { installRenderCounter } from '../render-counter';

const countRenders = installRenderCounter();
installHappyDom();

const { act } = await import('react');
const { mountWorkbook } = await import('../mounted-workbook');

// The renders of the key's commit: the parts that show the focus, such as the name box, the formula bar's, the input
// box's and the headers'. A part a regression gives a new subtree to render passes it.
const MOST_RENDERS = 21;

// The parts an arrow key gives nothing new to show.
const UNMOVED = ['WorkbookMenuBar', 'FormatToolbar', 'SheetItem', 'OverlayRegion', 'FloatingObjectFrame', 'FilterMenu'];

// Two tabs, a chart and a validated cell, loaded and settled, then ArrowDown from A1: the renders of each commit the
// key made, and the grid.
async function pressArrowDown() {
    const grid = await mountWorkbook(
        [
            {
                id: 's1',
                cells: { A1: 1, A2: 'Open', A3: 3 },
                records: {
                    chart: {
                        c1: {
                            index: 'a0',
                            x: 300,
                            y: 10,
                            width: 400,
                            height: 300,
                            ...newChartSpecParts(sampleChartSpec('column')),
                        },
                    },
                    validation: { v1: { ranges: [[1, 0, 1, 0]], order: 'a0', rule: listRule(['Open', 'Done']) } },
                },
            },
            { id: 's2', cells: { A1: 'x' } },
        ],
        () => null,
    );
    // A list rule asks the worker nothing, so a settled book has every answer the validated cell shows.
    await waitUntil(() => !grid.context().loading && !grid.context().computing, 'the book settled');
    await waitUntil(() => grid.container.querySelector('[data-floating-id="c1"]') !== null, 'the chart');
    const input = grid.find('#sheet-rich-text-editor');
    await act(async () => input.focus());

    const commits = await countRenders(() =>
        act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
            await new Promise((resolve) => setTimeout(resolve));
            await new Promise((resolve) => requestAnimationFrame(resolve));
        }),
    );
    return { grid, commits, key: commits.find((commit) => commit.has('NameBox')) };
}

// One press for every test: each reads its commits, which outlive the mount.
let pressed: Awaited<ReturnType<typeof pressArrowDown>>;
let focusRow: number | undefined;
beforeAll(async () => {
    pressed = await pressArrowDown();
    focusRow = pressed.grid.context().selections?.[0]?.row_focus;
});

test('an arrow key moves the selection in a commit that renders the name box once', () => {
    const { commits, key } = pressed;
    expect(commits.length).toBeGreaterThan(0);
    expect(focusRow).toBe(1);
    expect(key?.get('NameBox')).toBe(1);
});

test('an arrow key renders none of the parts it gives nothing new to show', () => {
    const { key } = pressed;
    if (!key) throw new Error('the name box rendered in no commit');
    expect(Object.fromEntries(UNMOVED.map((name) => [name, key.get(name) ?? 0]))).toEqual(
        Object.fromEntries(UNMOVED.map((name) => [name, 0])),
    );
});

test('an arrow key renders no more than the parts that show the focus', () => {
    const { key } = pressed;
    if (!key) throw new Error('the name box rendered in no commit');
    expect([...key.values()].reduce((sum, count) => sum + count, 0)).toBeLessThanOrEqual(MOST_RENDERS);
});
