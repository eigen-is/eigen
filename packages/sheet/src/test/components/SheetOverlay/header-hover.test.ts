// The band and the resize handle a header shows on the line under the pointer, over a real grid whose rows are 20 px
// high and whose columns are 100 px wide.

import { describe, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { stubMeasuringCanvas } from '../../state/factories/measuring-canvas';

stubMeasuringCanvas(installHappyDom());

const { mountWorkbook } = await import('../mounted-workbook');
const { resizeLines } = await import('../../../state/writers/layout');

const CELLS = '.sheet-cell-table';

describe.each([
    { axis: 'row', strip: '.sheet-row-header', handle: '.sheet-rows-change-size', size: 20 },
    { axis: 'column', strip: '.sheet-col-header', handle: '.sheet-cols-change-size', size: 100 },
] as const)('the pointer over the $axis header', ({ axis, strip, handle, size }) => {
    // A point `along` px down the row header or in over the column header.
    const at = (along: number) => (axis === 'row' ? { clientX: -5, clientY: along } : { clientX: along, clientY: -5 });
    const start = ({ style }: HTMLElement) => (axis === 'row' ? style.top : style.left);
    // The grid with the pointer on the header at `along`, and what the header shows there.
    async function hovering(along: number) {
        const grid = await mountWorkbook([{ id: 's1', cells: { A1: 'text' } }], () => null);
        await grid.send(strip, 'mousemove', at(along));
        const bands = () =>
            [...grid.container.querySelectorAll<HTMLElement>(`${strip}-hover`)].map((band) => [
                start(band),
                axis === 'row' ? band.style.height : band.style.width,
            ]);
        const leave = () => grid.send(strip, 'mouseout', { relatedTarget: grid.find(CELLS) });
        return { ...grid, bands, leave };
    }
    const px = (...sizes: number[]) => sizes.map((value) => `${value}px`);

    test('leaves no band once a resize has ended over the grid', async () => {
        const grid = await hovering(2 * size - 2);
        const grip = grid.find(handle);
        expect([grid.bands(), start(grip)]).toEqual([[px(size, size - 1)], `${2 * size - 5}px`]);
        await grid.send(handle, 'mousedown', at(2 * size - 2));
        await grid.send(CELLS, 'mousemove', at(2 * size + 48));
        await grid.leave();
        // The drag moves the handle, and the render the pointer's leave makes doesn't take it back.
        expect([grid.bands(), start(grip)]).toEqual([[], `${2 * size + 46}px`]);
        await grid.send(CELLS, 'mouseup', at(2 * size + 48));
        expect(grid.bands()).toEqual([]);
        await grid.send(strip, 'mousemove', at(size + 5));
        expect([grid.bands(), start(grip)]).toEqual([[px(size, size + 49)], `${2 * size + 45}px`]);
        expect(grid.find(handle)).toBe(grip);
    });

    test('keeps the band on the resized line once a resize has ended there', async () => {
        const grid = await hovering(size - 2);
        await grid.send(handle, 'mousedown', at(size - 2));
        await grid.send(strip, 'mousemove', at(3 * size + 5));
        await grid.send(strip, 'mouseup', at(3 * size + 5));
        expect(grid.bands()).toEqual([px(0, 3 * size + 6)]);
        expect(start(grid.find(handle))).toBe(`${3 * size + 2}px`);
    });

    test('has the band and the handle follow the edges of their line', async () => {
        const grid = await hovering(size + 5);
        await grid.step((ctx, apply) => resizeLines(ctx, apply, axis === 'row', size + 30));
        expect(grid.bands()).toEqual([px(size + 30, size - 1)]);
        expect(start(grid.find(handle))).toBe(`${2 * size + 25}px`);
    });

    test('has nothing to show on a line the grid no longer lays out', async () => {
        const grid = await hovering(4 * size + 5);
        await grid.step((ctx) => {
            ctx.visibledatarow = ctx.visibledatarow.slice(0, 2);
            ctx.visibledatacolumn = ctx.visibledatacolumn.slice(0, 2);
        });
        expect(grid.bands()).toEqual([]);
        expect(start(grid.find(handle))).toBe('-5px');
    });
});

test('a double click on the edge of a column fits the column hovered', async () => {
    const grid = await mountWorkbook([{ id: 's1', cells: { A1: 'text' } }], () => null);
    const edge = { clientX: 199, clientY: -5 };
    await grid.send('.sheet-col-header', 'mousemove', edge);
    const grip = grid.find('.sheet-cols-change-size');
    for (const type of ['mousedown', 'mouseup', 'mousedown', 'mouseup', 'dblclick']) await grid.send(grip, type, edge);
    expect(grid.batches).toEqual([
        [{ kind: 'format', sheet: 's1', lines: 'columns', spans: [[1, 1]], clear: ['size', 'custom'] }],
    ]);
});
