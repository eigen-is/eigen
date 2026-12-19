// A block in a color a person picked, such as a card or a calendar event, drawn one way everywhere: the color's soft
// fill over the background, with a 2px stripe at its left edge in the soft tone's color, halfway toward the fill in
// light mode. A caller merges its own classes, such as an event state, after these with cn.

import { softFill, softTone } from '@workspace/lib/constants/colors';
import type { CSSProperties } from 'react';

type ColorSurfaceStyle = CSSProperties & Record<'--surface-bg' | '--surface-indicator', string>;

// An inset shadow, not a border, so the stripe doesn't shift the text. The border color is the indicator too, so a
// caller that adds an edge, such as a dashed outline, draws it in the surface's color.
const COLOR_SURFACE_CLASS =
    'border-(--surface-indicator) bg-(--surface-bg) text-card-foreground shadow-[inset_2px_0_0_0_color-mix(in_oklab,var(--surface-indicator),var(--surface-bg))] dark:shadow-[inset_2px_0_0_0_var(--surface-indicator)]';

export function colorSurface(color: string): { className: string; style: ColorSurfaceStyle } {
    return {
        className: COLOR_SURFACE_CLASS,
        style: { '--surface-bg': softFill(color), '--surface-indicator': softTone(color).color },
    };
}
