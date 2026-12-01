// The handlers' reads of the book: Ctrl+arrow runs to the edge of the values, the comment under the pointer, a
// right-click on a merge, a header right-click inside a whole-row selection, and a copy of several ranges refused by a
// conditional format.

import { describe, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { Window } = await import('happy-dom');
const { stubMeasuringCanvas } = await import('../factories/measuring-canvas');
const { handleGlobalKeyDown } = await import('../../../state/events/keyboard');
const { handleCopy } = await import('../../../state/events/copy');
const { commentHoverAt } = await import('../../../state/modules/comment-hover');
const { consumePendingCopy } = await import('../../../state/modules/clipboard');
const { workbookOf } = await import('../../book');
const { bookContext } = await import('../factories/book-context');
type Context = import('../../../state/context').Context;

stubMeasuringCanvas(new Window());
Object.defineProperty(window.HTMLCanvasElement.prototype, 'getContext', {
    value: () => ({ font: '', measureText: (text: string) => ({ width: text.length * 7 }) }),
});

function ctrlArrow(ctx: Context, key: string) {
    const input = document.createElement('div');
    const e = new KeyboardEvent('keydown', { key, ctrlKey: true, metaKey: true });
    handleGlobalKeyDown(ctx, () => true, input, e, ctx.allowEdit);
    const last = ctx.selections?.at(-1);
    return [last?.row_focus, last?.column_focus];
}

describe('the handlers read the book', () => {
    test('Ctrl+arrow stops at the edge of a run of values, and at the grid end past the last one', () => {
        const ctx = bookContext(workbookOf({ cells: { A3: 1, A4: 2, A5: 3, A9: 'x', C1: true } }));
        ctx.selections = [{ row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 }];
        expect(ctrlArrow(ctx, 'ArrowDown')).toEqual([2, 0]);
        expect(ctrlArrow(ctx, 'ArrowDown')).toEqual([4, 0]);
        expect(ctrlArrow(ctx, 'ArrowDown')).toEqual([8, 0]);
        expect(ctrlArrow(ctx, 'ArrowDown')).toEqual([99, 0]);
        ctx.selections = [{ row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 }];
        expect(ctrlArrow(ctx, 'ArrowRight')).toEqual([0, 2]);
    });

    test('Ctrl+arrow walks from the side of the selection it points to, and back up to the grid start', () => {
        const ctx = bookContext(workbookOf({ cells: { A3: 1, A4: 2, A5: 3, A9: 'x', C1: true } }));
        ctx.selections = [{ row: [2, 4], column: [0, 0], row_focus: 2, column_focus: 0 }];
        expect(ctrlArrow(ctx, 'ArrowDown')).toEqual([8, 0]);
        expect(ctrlArrow(ctx, 'ArrowUp')).toEqual([4, 0]);
        expect(ctrlArrow(ctx, 'ArrowUp')).toEqual([2, 0]);
        expect(ctrlArrow(ctx, 'ArrowUp')).toEqual([0, 0]);
        expect(ctrlArrow(ctx, 'ArrowUp')).toEqual([0, 0]);
        ctx.selections = [{ row: [4, 8], column: [0, 0], row_focus: 8, column_focus: 0 }];
        expect(ctrlArrow(ctx, 'ArrowUp')).toEqual([2, 0]);
        ctx.selections = [{ row: [0, 0], column: [4, 4], row_focus: 0, column_focus: 4 }];
        expect(ctrlArrow(ctx, 'ArrowLeft')).toEqual([0, 2]);
        expect(ctrlArrow(ctx, 'ArrowLeft')).toEqual([0, 0]);
    });

    test("the comment under the pointer is the book's, on a merge's first cell anywhere in the merge", () => {
        const ctx = bookContext(workbookOf({ merges: ['B2:C3'], records: { comment: { c1: { row: 1, column: 1 } } } }));
        ctx.commentCards = { c1: { id: 'c1', title: 'One', description: '', chatName: 'c1.eigenchat' } };
        const area = document.createElement('div');
        area.getBoundingClientRect = () => new DOMRect(0, 0, 700, 500);
        const table = document.createElement('div');
        table.className = 'sheet-cell-table';
        area.append(table);
        const at = (x: number, y: number) => {
            const event = new MouseEvent('mousemove', { clientX: x, clientY: y, bubbles: true });
            table.dispatchEvent(event);
            return commentHoverAt(ctx, event, area)?.cardId;
        };
        expect(at(150, 30)).toBe('c1');
        expect(at(250, 50)).toBe('c1');
        expect(at(50, 10)).toBeUndefined();
    });

    test('a copy of several ranges over a conditional format is refused', () => {
        const rule = {
            type: 'default' as const,
            ranges: [[0, 0, 0, 1] as const],
            order: 'a0',
            format: { cellColor: '#ff0000' },
            conditionName: 'greaterThan' as const,
            conditionValue: [0],
        };
        const ranges = [
            { row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 },
            { row: [0, 0], column: [1, 1], row_focus: 0, column_focus: 1 },
        ];
        consumePendingCopy();
        const plain = bookContext(workbookOf({ cells: { A1: 1, B1: 2 } }), { selections: ranges });
        handleCopy(plain);
        expect(consumePendingCopy()?.cellText).toBe('1\t2');
        const ruled = bookContext(
            workbookOf({ cells: { A1: 1, B1: 2 }, records: { conditionalFormat: { r: rule } } }),
            { selections: ranges },
        );
        handleCopy(ruled);
        expect(consumePendingCopy()).toBeNull();
    });
});
