// A block in a color a person picked, such as a card or a calendar event, drawn one way everywhere through lib's
// COLOR_SURFACE_CLASS and colorSurfaceStyle, which the API's board preview draws its cards with too. A caller merges its
// own classes, such as an event state, after these with cn.

import { COLOR_SURFACE_CLASS, colorSurfaceStyle } from '@workspace/lib/constants/colors';
import type { CSSProperties } from 'react';

type ColorSurfaceStyle = CSSProperties & ReturnType<typeof colorSurfaceStyle>;

export function colorSurface(color: string): { className: string; style: ColorSurfaceStyle } {
    return { className: COLOR_SURFACE_CLASS, style: colorSurfaceStyle(color) };
}
