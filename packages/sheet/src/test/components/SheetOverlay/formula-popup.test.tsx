import { expect, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { CELL_EDITOR, mountWorkbook } = await import('../mounted-workbook');

// happy-dom's window has no height, so the popup finds no room under the cell and stands right above it.
test("a function's hint stands against the cell it is typed in", async () => {
    const grid = await mountWorkbook([{ id: 's1', name: 'One' }], () => null);
    await grid.pressCell(4, 3);
    grid.find(CELL_EDITOR).getBoundingClientRect = () => new DOMRect(345, 223, 98, 18);
    await grid.type(CELL_EDITOR, '=SUM(');
    const popup = () => document.querySelector<HTMLElement>('[data-radix-popper-content-wrapper]');
    await waitUntil(() => popup()?.style.transform === 'translate(345px, 219px)', 'the hint at the cell');
    expect(popup()?.textContent).toContain('SUM(');
});
