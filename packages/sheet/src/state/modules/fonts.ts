// The fonts the grid draws in: the CSS font a cell's style gives, and the measure of a text in it. The painter and the
// text layout measure through getMeasureText, which caches until it holds too many texts or a font slice loads; the
// font watcher then clears the cache and tells the grids to redraw. The cell editors ask for the slices of the text
// being typed, so the grid draws the real face.

import { getFontFamily } from '@workspace/lib/constants/fonts';
import { cellFontName, cellFontSize, SHEET_DEFAULT_FONT } from '@workspace/lib/sheets';
import type { CellStyle } from '../../engine/types';

export type MeasureTextMetrics = Pick<
    TextMetrics,
    | 'width'
    | 'actualBoundingBoxAscent'
    | 'actualBoundingBoxDescent'
    | 'actualBoundingBoxLeft'
    | 'actualBoundingBoxRight'
>;

const PLAIN: Readonly<CellStyle> = {};

export function defaultFont() {
    return getFontSet(PLAIN);
}

// The cells that share a look share its object, and nothing writes to one, so each look builds its font once.
const fontSets = new WeakMap<Readonly<CellStyle>, string>();

export function getFontSet(format: Readonly<CellStyle>) {
    let fontset = fontSets.get(format);
    if (fontset === undefined) {
        const style = format.it ? 'italic' : 'normal';
        const weight = format.bl ? 'bold' : 'normal';
        const family = getFontFamily(cellFontName(format.ff) ?? SHEET_DEFAULT_FONT.name);
        fontset = `${style} normal ${weight} ${cellFontSize(format.fs)}pt ${family}`;
        fontSets.set(format, fontset);
    }
    return fontset;
}

// A face loads only the slices its text needs, so an editor loads the cell's font for its text as the user types.
export function loadCellFont(cell: CellStyle | null | undefined, text: string) {
    document.fonts.load(getFontSet(cell ?? PLAIN), text).catch(() => {});
}

// What one font measures: its texts, and how deep letters such as g reach where others, such as a, stop.
type FontMeasures = { texts: Map<string, MeasureTextMetrics>; shallow: number; deep: number };

// By baseline, as the ascent and descent count from it, and then by font.
const measures = { alphabetic: new Map<string, FontMeasures>(), top: new Map<string, FontMeasures>() };
let measuredTexts = 0;
// Ten screens of small cells, a few megabytes.
const MAX_MEASURED_TEXTS = 20_000;

// The canvas keeps its own font and baseline.
export function getMeasureText(
    text: string,
    renderCtx: CanvasRenderingContext2D,
    fontset: string,
    baseline: keyof typeof measures = 'alphabetic',
): MeasureTextMetrics {
    const cached = measures[baseline].get(fontset)?.texts.get(text);
    if (cached) return cached;

    if (measuredTexts >= MAX_MEASURED_TEXTS) clearMeasureTextCache();
    renderCtx.save();
    renderCtx.font = fontset;
    renderCtx.textBaseline = baseline;
    let font = measures[baseline].get(fontset);
    if (!font) {
        const descent = (letters: string) => renderCtx.measureText(letters).actualBoundingBoxDescent;
        font = { texts: new Map(), shallow: descent('abcdABCD'), deep: descent('gjpqy') };
        measures[baseline].set(fontset, font);
    }
    const measured = renderCtx.measureText(text);
    renderCtx.restore();

    const descent = measured.actualBoundingBoxDescent;
    const metrics = {
        width: measured.width,
        actualBoundingBoxAscent: measured.actualBoundingBoxAscent,
        // Text without a descender gets the descent of letters like g and y, so every line of one font sits alike.
        actualBoundingBoxDescent: baseline === 'alphabetic' && descent <= font.shallow ? font.deep : descent,
        actualBoundingBoxLeft: measured.actualBoundingBoxLeft,
        actualBoundingBoxRight: measured.actualBoundingBoxRight,
    };
    font.texts.set(text, metrics);
    measuredTexts += 1;
    return metrics;
}

// A font slice that loads changes what the text measures, so the font watcher clears the cache when one arrives.
export function clearMeasureTextCache() {
    measures.alphabetic.clear();
    measures.top.clear();
    measuredTexts = 0;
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
