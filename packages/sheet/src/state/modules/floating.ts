// Which image or chart the grid has selected, if any. A press on a floating object selects it, and a press on a cell,
// a header or a sheet tab lets it go, so a copy or a delete then acts on the cells again.

import type { SheetFloatingKind } from '@workspace/lib/sheets';
import type { ChartRecord, ImageRecord } from '@workspace/lib/sheets/ops';
import type { Context } from '../context';

export type FloatingRef = { kind: SheetFloatingKind; id: string };

export function selectFloatingObject(ctx: Context, ref: FloatingRef) {
    ctx.activeObject = ref;
}

export function deselectFloatingObject(ctx: Context) {
    ctx.activeObject = undefined;
}

// The image or chart the person selected on the current sheet, for the app's panels and the copy. A record keeps its
// reference while it is unchanged.
export function activeFloating(ctx: Pick<Context, 'activeObject' | 'book' | 'currentSheetId'>): {
    image?: Readonly<ImageRecord>;
    chart?: Readonly<ChartRecord>;
} {
    const { activeObject } = ctx;
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    return {
        image: activeObject?.kind === 'image' ? sheet?.records('image').get(activeObject.id) : undefined,
        chart: activeObject?.kind === 'chart' ? sheet?.records('chart').get(activeObject.id) : undefined,
    };
}
