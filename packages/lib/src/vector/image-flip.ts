// The flip of a picture: what the Flip commands of a menu or a panel make of it, and how a page draws it. A picture is
// stored as mirrored first and turned after, while a user who flips a turned picture expects the mirror image of what
// they see. So a flip turns the picture the other way too. It takes any picture with an angle, such as a canvas element.

import { normalizeAngle } from './outline';
import type { VectorImageElement } from './types';

export type FlipAxis = 'horizontal' | 'vertical';

type FlippedFields = Pick<VectorImageElement, 'angle' | 'flipH' | 'flipV'>;

export function flipImage({ angle, flipH, flipV }: FlippedFields, axis: FlipAxis): Partial<FlippedFields> {
    return { ...(axis === 'horizontal' ? { flipH: !flipH } : { flipV: !flipV }), angle: normalizeAngle(-angle) };
}

type StoredFlip = boolean | 1 | null;

// The CSS transform that mirrors a picture about the middle of its frame. Each app stores a flip in a form of its own.
export function flipCss({ flipH, flipV }: { flipH?: StoredFlip; flipV?: StoredFlip }): string | undefined {
    return flipH || flipV ? `scale(${flipH ? -1 : 1}, ${flipV ? -1 : 1})` : undefined;
}
