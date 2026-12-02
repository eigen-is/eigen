// A sheet's floating images and charts: one paint order for both and the box every painter draws. The editor's
// overlay and the exports read them, so every reader orders, draws and bounds the objects alike.

import { CHART_MAX_SIDE } from '../charts/limits';
import { orderByFractionalIndex } from '../vector/fractional-index';
import type { Box } from '../vector/geometry';
import {
    REFERENCE_COLUMN_COUNT,
    REFERENCE_ROW_COUNT,
    SHEET_DEFAULT_COL_WIDTH,
    SHEET_DEFAULT_ROW_HEIGHT,
} from './defaults';
import type { ChartRecord, ImageRecord } from './ops';
import type { SheetFloatingObject } from './types';

// A book's image or chart under the id its record is stored by, which the record itself does not hold.
export type FloatingRecordItem =
    | { kind: 'image'; id: string; object: Readonly<ImageRecord> }
    | { kind: 'chart'; id: string; object: Readonly<ChartRecord> };
export type SheetFloatingKind = FloatingRecordItem['kind'];

// A sheet's images and charts in one paint order, bottom first, ties broken by id, which readers such as the editor's
// overlay and a z-order move share.
export function floatingOf(
    images: ReadonlyMap<string, Readonly<ImageRecord>>,
    charts: ReadonlyMap<string, Readonly<ChartRecord>>,
): FloatingRecordItem[] {
    const items: FloatingRecordItem[] = [
        ...[...images].map(([id, object]) => ({ kind: 'image' as const, id, object })),
        ...[...charts].map(([id, object]) => ({ kind: 'chart' as const, id, object })),
    ];
    return orderByFractionalIndex(items.map((item) => ({ id: item.id, index: item.object.index, item }))).map(
        ({ item }) => item,
    );
}

// Excel's grid at the default track sizes: an object's corner lies on it.
const GRID_WIDTH = REFERENCE_COLUMN_COUNT * SHEET_DEFAULT_COL_WIDTH;
const GRID_HEIGHT = REFERENCE_ROW_COUNT * SHEET_DEFAULT_ROW_HEIGHT;

// An image's or chart's box as every writer stores it and every painter draws it. A file or a peer can store any
// value, a string included, and a side past CHART_MAX_SIDE stalls every painter.
export function sheetFloatingBox({ x, y, width, height, angle }: Omit<SheetFloatingObject, 'id' | 'index'>): Box {
    const degrees = Number(angle ?? 0);
    return {
        x: within(x, 0, GRID_WIDTH),
        y: within(y, 0, GRID_HEIGHT),
        width: within(width, 1, CHART_MAX_SIDE),
        height: within(height, 1, CHART_MAX_SIDE),
        angle: Number.isFinite(degrees) ? degrees : 0,
    };
}

function within(value: number, min: number, max: number): number {
    const clamped = Math.min(max, Math.max(min, Number(value)));
    return Number.isNaN(clamped) ? min : clamped;
}
