// What following someone means in a workbook: you go to their sheet, with the same cell in the corner past the frozen
// panes. A smaller window shifts from there to what they moved last, their mouse or their selected cell. The grid turns
// a cell into pixels; this is what travels between two windows, checked as it comes in. The sheet editor hands it to
// useFollow, useFollowMouse and FollowedPointer.

import { isRecord, readIntIn, readNumberIn } from '@workspace/lib/guards';
import { REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';
import type { GridSpot, Kept, WorkbookInstance } from '@workspace/sheet';
import { HEADER_LINE } from '@workspace/sheet';
import type { FollowView, LastMoved } from '@workspace/ui/components/collab';
import type { RefObject } from 'react';
import type { WebsocketProvider } from 'y-websocket';

// A window sends what it moved last as `keep`, only while that shows on its own screen. Where it is stands in the same
// state already, as `mouse` or `selection`, and a follower reads it from there as `kept`.
type SheetView = GridSpot & { keep?: LastMoved; kept?: Kept | null };

// Further than any window reaches past a line, for the numbers another client sends.
const FAR = 100_000;

function readSpot(value: unknown, first: number): GridSpot | null {
    if (!isRecord(value) || typeof value.sheetId !== 'string') return null;
    const row = readIntIn(value.row, first, REFERENCE_ROW_COUNT - 1);
    const rowPart = readNumberIn(value.rowPart, -FAR, FAR);
    const column = readIntIn(value.column, first, REFERENCE_COLUMN_COUNT - 1);
    const columnPart = readNumberIn(value.columnPart, -FAR, FAR);
    if (row === null || rowPart === null || column === null || columnPart === null) return null;
    return { sheetId: value.sheetId, row, rowPart, column, columnPart };
}

function readCell(value: unknown): { sheetId: string; r: number; c: number } | null {
    if (!isRecord(value) || typeof value.sheetId !== 'string') return null;
    const r = readIntIn(value.r, 0, REFERENCE_ROW_COUNT - 1);
    const c = readIntIn(value.c, 0, REFERENCE_COLUMN_COUNT - 1);
    return r === null || c === null ? null : { sheetId: value.sheetId, r, c };
}

export function sheetView(
    workbookRef: RefObject<WorkbookInstance | null>,
    provider: WebsocketProvider | null,
): {
    view: FollowView<SheetView>;
    mouseAt: (clientX: number, clientY: number) => GridSpot | null;
    // Where a mouse another tab sent is, in pixels of the grid's layer.
    placeMouse: (mouse: Record<string, unknown>) => { x: number; y: number } | null;
} {
    const view: FollowView<SheetView> = {
        read: (moved) => {
            const grid = workbookRef.current;
            const corner = grid?.cornerSpot();
            if (!corner) return null;
            const { mouse, selection } = provider?.awareness.getLocalState() ?? {};
            const cell = readCell(selection);
            const last =
                moved === 'mouse'
                    ? readSpot(mouse, HEADER_LINE)
                    : cell && { sheetId: cell.sheetId, row: cell.r, rowPart: 0, column: cell.c, columnPart: 0 };
            return last && grid?.spotPoint(last) ? { ...corner, keep: moved } : corner;
        },
        parse: ({ view, mouse, selection }) => {
            const corner = readSpot(view, 0);
            if (!corner || !isRecord(view)) return null;
            const kept =
                view.keep === 'mouse'
                    ? readSpot(mouse, HEADER_LINE)
                    : view.keep === 'cursor'
                      ? readCell(selection)
                      : null;
            return { ...corner, kept: kept?.sheetId === corner.sheetId ? kept : null };
        },
        resolve: ({ kept = null, ...corner }) => workbookRef.current?.placeOf(corner, kept) ?? null,
        current: () => workbookRef.current?.place() ?? { at: {} },
        show: (place) => workbookRef.current?.showPlace(place) ?? true,
        cursorField: 'selection',
    };
    return {
        view,
        mouseAt: (clientX, clientY) => workbookRef.current?.spotAt(clientX, clientY) ?? null,
        placeMouse: (mouse) => {
            const spot = readSpot(mouse, HEADER_LINE);
            return spot && (workbookRef.current?.spotPoint(spot) ?? null);
        },
    };
}
