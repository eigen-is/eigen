// An arrow key moves the selection and renders only the parts that show it. The menu bar, the format toolbar for a
// cell of the same look, the tabs, the overlay's regions, the chart's frame and the filter menu stay as they were in
// the commit the key makes. In happy-dom nothing is laid out, so every arrow also scrolls and makes a second commit,
// which this test does not count.

import { expect, test } from 'bun:test';
import { newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { listRule } from '../../state/factories/validations';
import { installRenderCounter } from '../render-counter';

const countRenders = installRenderCounter();
installHappyDom();

const { act } = await import('react');
const { mountWorkbook } = await import('../mounted-workbook');

// The parts an arrow key gives nothing new to show.
const UNMOVED = ['WorkbookMenuBar', 'FormatToolbar', 'SheetItem', 'OverlayRegion', 'FloatingObjectFrame', 'FilterMenu'];

// Fails while the provider hands out the whole context, which renders every reader on every step.
test.failing('an arrow key renders none of the parts it gives nothing new to show', async () => {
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
    await waitUntil(() => grid.container.querySelector('[data-floating-id="c1"]') !== null, 'the chart');
    const input = grid.find('#sheet-rich-text-editor');
    input.focus();

    const [key] = await countRenders(() =>
        act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
            await new Promise((resolve) => setTimeout(resolve));
            await new Promise((resolve) => requestAnimationFrame(resolve));
        }),
    );

    if (!key) throw new Error('the key made no commit');
    expect(grid.context().selections?.[0]?.row_focus).toBe(1);
    expect(key.get('NameBox')).toBe(1);
    expect(Object.fromEntries(UNMOVED.map((name) => [name, key.get(name) ?? 0]))).toEqual(
        Object.fromEntries(UNMOVED.map((name) => [name, 0])),
    );
});
