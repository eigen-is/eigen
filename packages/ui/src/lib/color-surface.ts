// A block in a color a person picked, such as a card or a calendar event, drawn one way everywhere: the color's pale
// tone lightened toward white, with a 2px stripe at its left edge halfway between that fill and the indicator tone. In
// dark mode the stripe is the indicator itself, over a faint wash of it. The colors come from surfaceColors, which the
// API's board preview draws its cards with too. A caller merges its own classes, such as an event state, after these
// with cn.

import type { ColorSurfaceTone } from '@workspace/lib/constants/colors';
import { surfaceColors } from '@workspace/lib/constants/colors';
import type { CSSProperties } from 'react';

type ColorSurfaceStyle = CSSProperties & Record<'--surface-bg' | '--surface-fg' | '--surface-indicator', string>;

// An inset shadow, not a border, so the stripe doesn't shift the text. The border color is the indicator too, so a
// caller that adds an edge, such as a dashed outline, draws it in the surface's color.
const COLOR_SURFACE_CLASS =
    'border-(--surface-indicator) bg-(--surface-bg) text-(--surface-fg) shadow-[inset_2px_0_0_0_color-mix(in_oklab,var(--surface-indicator),var(--surface-bg))] dark:shadow-[inset_2px_0_0_0_var(--surface-indicator)] dark:bg-[color-mix(in_oklab,var(--surface-indicator)_14%,var(--background))] dark:text-card-foreground';

export function colorSurface(color: string, tone: ColorSurfaceTone): { className: string; style: ColorSurfaceStyle } {
    const { fill, text, stripe } = surfaceColors(color, tone);
    return {
        className: COLOR_SURFACE_CLASS,
        style: {
            '--surface-bg': fill,
            '--surface-fg': text,
            '--surface-indicator': stripe,
        },
    };
}
