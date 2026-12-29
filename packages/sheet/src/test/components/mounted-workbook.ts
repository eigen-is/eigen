// A real Workbook with a pane in its right slot, for a test of what the grid and a pane do together, such as a range
// field that follows the cells pressed. A press does what a browser does with it: unless the grid prevents it, the
// focus leaves the field for the grid. Import it after installHappyDom.

import { SHEET_DEFAULT_COL_WIDTH, SHEET_DEFAULT_ROW_HEIGHT } from '@workspace/lib/sheets';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { Batch, LinesOp, Op } from '@workspace/lib/sheets/ops';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import type { ContextType, ReactNode } from 'react';
import { act, createElement, createRef, useContext } from 'react';
import type { WorkbookInstance } from '../../components/Workbook';
import { Workbook } from '../../components/Workbook';
import { WorkbookContext } from '../../context';
import type { Hooks } from '../../state';
import { selectTextOffsets } from '../../state/modules/cursor';
import type { SheetSpec } from '../book';
import { workbookOf } from '../book';
import { documentOf } from '../document';
import { linesOp } from '../engine/book/book-fixtures';

type Held = ContextType<typeof WorkbookContext>;

export const CELL_EDITOR = '#sheet-rich-text-editor';
export const FORMULA_BAR = '#sheet-functionbox-cell';
export const EDITORS = [
    ['cell editor', CELL_EDITOR],
    ['formula bar', FORMULA_BAR],
] as const;

// One row or column of sheet s1 inserted before, or deleted at, `line`.
export const lines = (rows: boolean, insert: boolean, line: number): LinesOp => ({
    ...linesOp(rows, insert, line, 1, insert ? line : -1),
    sheet: 's1',
});

// Keeps the workbook's context for the test, and draws the pane under test.
function Pane({ held, pane }: { held: { current?: Held }; pane: () => ReactNode }) {
    held.current = useContext(WorkbookContext);
    return pane();
}

export async function mountWorkbook(specs: SheetSpec[], pane: () => ReactNode, hooks: Hooks = {}) {
    // happy-dom keeps a selection in an unmounted editor, where this grid would still read it.
    globalThis.document.getSelection()?.removeAllRanges();
    const workbook = createRef<WorkbookInstance>();
    const held: { current?: Held } = {};
    const document = documentOf(encodeBook(workbookOf(...specs).content()));
    const source = document.stored;
    // The edits the Workbook wrote into the log, one text for each batch.
    const batches: Batch['ops'][] = [];
    const counted = {
        open: source.open,
        append: (text: string) => {
            batches.push(JSON.parse(text).ops);
            return source.append(text);
        },
    };
    const { container, unmount } = await renderInDocument(
        createElement(Workbook, {
            ref: workbook,
            stored: counted,
            hooks,
            rightSlot: createElement(Pane, { held, pane }),
        }),
    );
    const find = (selector: string) => {
        const element = container.querySelector(selector);
        if (!(element instanceof HTMLElement)) throw new Error(`no ${selector}`);
        return element;
    };
    // happy-dom lays nothing out, and a press outside the area's rect is no press on a cell.
    find('.sheet-cell-area').getBoundingClientRect = () => new DOMRect(0, 0, 900, 600);

    const at = (row: number, column: number) => ({
        clientX: column * SHEET_DEFAULT_COL_WIDTH + 30,
        clientY: row * SHEET_DEFAULT_ROW_HEIGHT + 9,
    });
    // A dialog is drawn outside the container, so it is passed as an element.
    const send = async (target: string | Element, type: string, init: MouseEventInit) => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
        // React draws what the event changed before the browser moves the focus.
        act(() => {
            (typeof target === 'string' ? find(target) : target).dispatchEvent(event);
        });
        await act(async () => {
            if (type === 'mousedown' && !event.defaultPrevented) find('.sheet-overlay').focus();
            // The grid takes the focus in a timer of its own, which runs before this later one, and moves in a frame.
            await new Promise((resolve) => setTimeout(resolve));
            await new Promise((resolve) => requestAnimationFrame(resolve));
        });
        return event;
    };
    const press = async (selector: string, init: MouseEventInit) => {
        const down = await send(selector, 'mousedown', init);
        await send(selector, 'mouseup', init);
        return down;
    };
    // Types a text key by key into a cell editor or the formula bar, over what it holds; one that is not
    // editable takes none, as in a browser.
    const type = async (selector: string, text: string) => {
        const field = find(selector);
        await act(async () => field.focus());
        for (let end = 1; end <= text.length; end += 1) {
            await act(async () => {
                // The editors only ask whether a key types, which A does.
                const init = { key: text[end - 1], keyCode: 65, bubbles: true, cancelable: true };
                field.dispatchEvent(new KeyboardEvent('keydown', init));
                if (field.contentEditable !== 'true') return;
                field.textContent = text.slice(0, end);
                selectTextOffsets(field, end, end);
                field.dispatchEvent(new Event('input', { bubbles: true }));
            });
        }
    };
    const key = (selector: string, init: KeyboardEventInit) =>
        act(async () => {
            find(selector).focus();
            find(selector).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
        });
    // The frame in which the worker's posts land.
    const shown = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    const CELLS = '.sheet-cell-table';
    return {
        container,
        unmount,
        find,
        batches,
        // A peer's batch, and the frame that shows it.
        peers: async (...ops: Op[]) => {
            await act(async () => document.peers(document.log.length, { g: 0, now: 45_000, seed: 1, ops }));
            await shown();
        },
        shown,
        book: () => {
            if (!workbook.current) throw new Error('no workbook');
            return workbook.current.book();
        },
        context: () => {
            if (!held.current) throw new Error('the pane did not render');
            return held.current.getContext();
        },
        step: (recipe: Parameters<Held['setContext']>[0]) => act(async () => held.current?.setContext(recipe)),
        send,
        type,
        key,
        pressCell: (row: number, column: number, init: MouseEventInit = {}) =>
            press(CELLS, { ...at(row, column), ...init }),
        pressColumn: (column: number, init: MouseEventInit = {}) =>
            press('.sheet-col-header', { ...at(0, column), clientY: -5, ...init }),
        pressRow: (row: number, init: MouseEventInit = {}) =>
            press('.sheet-row-header', { ...at(row, 0), clientX: -5, ...init }),
        dragCells: async (from: [number, number], to: [number, number]) => {
            await send(CELLS, 'mousedown', at(...from));
            await send(CELLS, 'mousemove', at(...to));
            await send(CELLS, 'mouseup', at(...to));
        },
        at,
    };
}
