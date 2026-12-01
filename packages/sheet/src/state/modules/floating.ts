// Which image or chart the grid has selected, if any. A press on a floating object selects it, and a press on a cell,
// a header or a sheet tab lets it go, so a copy or a delete then acts on the cells again.

import type { SheetFloatingKind } from '@workspace/lib/sheets';
import type { Context } from '../context';

export type FloatingRef = { kind: SheetFloatingKind; id: string };

export function selectFloatingObject(ctx: Context, ref: FloatingRef) {
    ctx.activeObject = ref;
}

export function deselectFloatingObject(ctx: Context) {
    ctx.activeObject = undefined;
}
