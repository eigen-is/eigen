// The fonts the grid draws in: the font menu's list, the CSS font a cell's style gives, and the measure of a text in
// it. The painter and the text layout measure through getMeasureText, which caches until a font slice loads; the
// font watcher then clears the cache and tells the grids to redraw. The cell editors ask for the slices of the text
// being typed, so the grid draws the real face.

import { EIGEN_FONTS, getFontFamily } from '@workspace/lib/constants/fonts';
import { cellFontName, cellFontSize, SHEET_DEFAULT_FONT } from '@workspace/lib/sheets';
import type { CellStyle } from '../../engine/types';

export type MeasureTextMetrics = Pick<TextMetrics, 'width' | 'actualBoundingBoxAscent' | 'actualBoundingBoxDescent'>;

// The font menu's list; `ff` may be stored as an index into it (cellFontName in @workspace/lib/sheets).
export const FONT_ARRAY = EIGEN_FONTS.map((font) => font.name);

export function defaultFont() {
    return getFontSet(null);
}

export function getFontSet(format: CellStyle | null | undefined) {
    const style = format?.it ? 'italic' : 'normal';
    const weight = format?.bl ? 'bold' : 'normal';
    const family = getFontFamily(cellFontName(format?.ff) ?? SHEET_DEFAULT_FONT.name);
    return `${style} normal ${weight} ${cellFontSize(format?.fs)}pt ${family}`;
}

// A face loads only the slices its text needs, so an editor loads the cell's font for its text as the user types.
export function loadCellFont(cell: CellStyle | null | undefined, text: string) {
    document.fonts.load(getFontSet(cell), text).catch(() => {});
}

let measureTextCache: Record<string, MeasureTextMetrics> = {};

// A caller that has just set the font passes it as `fontset`: reading `renderCtx.font` back rebuilds the font string,
// which costs far more than the cache. The key holds the baseline, as the ascent and descent depend on it.
export function getMeasureText(
    value: string | number | boolean,
    renderCtx: CanvasRenderingContext2D,
    fontset?: string,
): MeasureTextMetrics {
    const font = fontset || renderCtx.font;
    const baseline = renderCtx.textBaseline;
    const key = `${value}_${font}_${baseline}`;
    const cached = measureTextCache[key];
    if (cached != null) {
        return cached;
    }
    if (fontset) {
        renderCtx.font = fontset;
    }

    const measured = renderCtx.measureText(String(value));
    const metrics = {
        width: measured.width,
        actualBoundingBoxAscent: measured.actualBoundingBoxAscent,
        actualBoundingBoxDescent: measured.actualBoundingBoxDescent,
    };

    // Text without a descender gets the descent of letters like g and y, so every line of one font sits alike.
    if (baseline === 'alphabetic') {
        const noDescender = renderCtx.measureText('abcdABCD');
        if (metrics.actualBoundingBoxDescent <= noDescender.actualBoundingBoxDescent) {
            metrics.actualBoundingBoxDescent = renderCtx.measureText('gjpqy').actualBoundingBoxDescent;
        }
    }

    measureTextCache[key] = metrics;
    return metrics;
}

// A font slice that loads changes what the text measures, so the font watcher clears the cache when one arrives.
export function clearMeasureTextCache() {
    measureTextCache = {};
}

// WebKit fires no loadingdone for the slices a canvas draw fetches, so each face's loaded promise is watched, once
// for every grid: most faces, such as the CJK slices, never load, and a reaction per grid would keep its book alive.
const watchedFaces = new WeakSet<FontFace>();
const fontListeners = new Set<() => void>();
let waitingForFonts = false;

// Each call also watches the faces added to the page since the last one.
export function watchFontFaces(listener: () => void) {
    for (const face of document.fonts) {
        if (face.status === 'loaded' || watchedFaces.has(face)) continue;
        watchedFaces.add(face);
        face.loaded.then(onFaceSettled, onFaceSettled);
    }
    fontListeners.add(listener);
    return () => {
        fontListeners.delete(listener);
    };
}

function onFaceSettled() {
    if (waitingForFonts) return;
    waitingForFonts = true;
    document.fonts.ready.then(() => {
        waitingForFonts = false;
        clearMeasureTextCache();
        for (const listener of fontListeners) listener();
    });
}
