// Which image or chart the grid has selected.

import type { SheetFloatingKind } from '@workspace/lib/sheets';
import type { Context } from '../context';

export type FloatingRef = { kind: SheetFloatingKind; id: string };

export function selectFloatingObject(ctx: Context, ref: FloatingRef) {
    ctx.activeObject = ref;
}

export function deselectFloatingObject(ctx: Context) {
    ctx.activeObject = undefined;
}
