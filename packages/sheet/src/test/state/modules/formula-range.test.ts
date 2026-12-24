import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pickFormulaRange } from '../../../state/modules/formula-range';
import { workbookContextFactory } from '../factories/context';

installHappyDom();

// Every write is recorded, because the reference then overwrites the bar, while an image an earlier write made has
// already fired its onerror.
test("a Ctrl press copies the editor's text into the bar as text", () => {
    const writes: string[] = [];
    const bar = document.createElement('div');
    Object.defineProperty(bar, 'innerHTML', {
        set: (html: string) => writes.push(html),
        get: () => writes.at(-1) ?? '',
    });
    const cell = document.createElement('div');
    cell.textContent = 'x<img src=q onerror=alert(1)>';
    const press = new MouseEvent('mousedown', { ctrlKey: true });
    pickFormulaRange(workbookContextFactory(), press, cell, bar, 'cells', 1, 1);
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.filter((html) => html.includes('<img'))).toEqual([]);
});
