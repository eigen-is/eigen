// Lays out a cell's text for the canvas: where its lines wrap and where each piece of text sits, a rich cell's runs
// included. getCellTextInfo picks one of three layouts: stacked text, wrapped or rich text, and one plain line, which
// may be rotated. The painter calls it once for every cell with text it draws, on its grid's canvas, and the overflow
// scan calls it for a text's width alone.

import { isError, numberDisplay } from '@workspace/formula/format';
import { cellFontSize } from '@workspace/lib/sheets';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import type { Literal } from '../../engine/book/handle';
import { horizontalAlign, verticalAlign, wrapsText } from '../../engine/format';
import type { CellStyle } from '../../engine/types';
import type { MeasureTextMetrics } from './fonts';
import { getFontSet, getMeasureText } from './fonts';
import { runStyleOf } from './inline-string';

type LineSegment = {
    startX: number;
    startY: number;
    endX: number;
    endY: number;
    fs: number;
};

// One piece of a rich cell's text, with the font and decoration it draws in. The wrap pass fills `measureText`.
type InlineRun = {
    fontset: string;
    fc: string;
    cl: number;
    un: number;
    wrap?: boolean;
    fs: number;
    v?: string;
    measureText?: MeasureTextMetrics;
};

// One piece of laid-out text. `style` is an InlineRun in a rich cell and the font string in a plain one.
type CellTextWordGroup = {
    content: string;
    style: InlineRun | string;
    width: number;
    height: number;
    left: number;
    top: number;
    asc?: number;
    desc?: number;
    fs?: number;
    inline?: boolean;
    wrap?: boolean;
    splitIndex?: number;
    cancelLine?: LineSegment;
    underLine?: LineSegment[];
};

export type CellTextInfo = {
    values: CellTextWordGroup[];
    type?: 'verticalWrap' | 'plainWrap' | 'plain';
    textWidthAll?: number;
    textHeightAll?: number;
    rotate?: number;
    textLeftAll?: number;
    textTopAll?: number;
    asc?: number;
    desc?: number;
};

// What a cell shows: its value, the text it shows, its look, a rich cell's runs and the mark of a number kept as text.
// The layout reads lib's style keys, which a book's look and an old cell both hold; the painter reads the whole look.
type TextLook = Readonly<CellStyle & Pick<CellAttrs, 'rt' | 'fa'>>;
export type CellTextParts<Look extends TextLook = TextLook> = {
    value: Literal | null;
    display: string;
    look: Look;
    runs?: readonly (CellStyle & { v: string })[];
    qp?: 1;
};

// What the three layouts share: the canvas, the cell's box and alignment, and a plain cell's font and decoration.
// With `totalsOnly` a layout stops at the text's width and height.
type TextLayout = {
    renderCtx: CanvasRenderingContext2D;
    cellWidth: number;
    cellHeight: number;
    totalsOnly: boolean;
    horizontal: string;
    vertical: string;
    wrap: boolean;
    fontset: string;
    fontSize: number;
    cancelLine: number;
    underLine: number;
};

// The gap, in pixels, the text keeps from the cell's edges and a stacked character from the next.
const PADDING = 2;

// What a wrapped rich cell breaks between: a space, one CJK character, or a run of anything else. The
// wrap pass breaks a line after a space or a wide character, as it does in plain text.
const CJK = '\\u3000-\\u9fff\\uac00-\\ud7af\\uf900-\\ufaff\\uff00-\\uffef';
const WRAP_WORDS = new RegExp(` |[${CJK}]|[^ ${CJK}]+`, 'g');

// Lays out the cell's text for the painter, or returns null when the cell shows none. Without `option.cellWidth` it
// computes only the totals. Without `option.cellHeight` all wrapped lines are laid out, to fit the row to them.
export function getCellTextInfo(
    { value, display, look, runs }: CellTextParts,
    renderCtx: CanvasRenderingContext2D,
    option: { cellWidth?: number; cellHeight?: number },
): CellTextInfo | null {
    const wrap = wrapsText(look.tb, value);
    const layout: TextLayout = {
        renderCtx,
        cellWidth: option.cellWidth ?? 0,
        cellHeight: option.cellHeight ?? 0,
        totalsOnly: option.cellWidth == null,
        horizontal: horizontalAlign(look, value),
        vertical: verticalAlign(look),
        wrap,
        fontset: '',
        fontSize: 11,
        cancelLine: 0,
        underLine: 0,
    };
    // Signed degrees in [-90, 90], where positive turns the text up.
    const rotation = typeof look.rt === 'number' && look.rt >= -90 && look.rt <= 90 ? look.rt : 0;

    renderCtx.textAlign = 'start';

    let inlineRuns: InlineRun[] | undefined;
    if (runs !== undefined && runs.length > 0) {
        inlineRuns = [];
        for (const run of runs) {
            const runStyle = runStyleOf(run);
            const { fc, cl, un, fs } = runStyle;
            const style = { fontset: getFontSet(runStyle), fc, cl, un, fs };
            const lines = run.v.split(/\r\n|&#13;&#10;|\r|\n/);
            for (const [index, line] of lines.entries()) {
                const isLast = index === lines.length - 1;
                if (line !== '' || isLast) {
                    const words = wrap ? (line.match(WRAP_WORDS) ?? [line]) : [line];
                    for (const word of words) inlineRuns.push({ ...style, v: word });
                }
                if (!isLast) inlineRuns.push({ ...style, wrap: true });
            }
        }
    } else {
        layout.fontset = getFontSet(look);
        renderCtx.font = layout.fontset;
        layout.cancelLine = look.cl ?? 0;
        layout.underLine = look.un ?? 0;
        layout.fontSize = cellFontSize(look.fs);

        if (display === '') {
            return null;
        }
    }

    if (look.rt === 'vertical') return stackedText(layout, inlineRuns, display);
    renderCtx.textBaseline = 'alphabetic';
    if (wrap || inlineRuns) return wrappedText(layout, inlineRuns, display, rotation, option.cellHeight ?? Infinity);
    return plainText(layout, display, rotation, value, look.fa ?? 'General');
}

// Stacked text: one character under the next, in columns that fill from the left. A wrapped cell starts a new column
// when the next piece would pass the cell's height, and a line break in a rich cell always starts one.
function stackedText(layout: TextLayout, runs: InlineRun[] | undefined, display: string): CellTextInfo {
    const { renderCtx, cellWidth, cellHeight, horizontal, vertical, wrap, fontset } = layout;
    renderCtx.textBaseline = 'top';

    const columns: CellTextWordGroup[][] = [];
    const columnHeights: number[] = [];
    let column = 0;
    let filled = 0;
    if (runs) {
        let previous: InlineRun | null = null;
        for (let i = 0; i < runs.length; i += 1) {
            const run = runs[i];
            const isBreak = run.wrap === true;
            // A line break after text only starts the next column. Any other break is an empty line, as tall as an M.
            if (isBreak && previous !== null && previous.wrap !== true && i < runs.length - 1) {
                columnHeights.push(filled);
                filled = 0;
                column += 1;
                previous = run;
                continue;
            }

            const measured = getMeasureText(isBreak ? 'M' : (run.v ?? ''), renderCtx, run.fontset);
            const height = measured.actualBoundingBoxAscent + measured.actualBoundingBoxDescent + PADDING;
            filled += height;
            if (wrap && !isBreak && filled > cellHeight && columns[column] !== undefined) {
                columnHeights.push(filled - height);
                filled = height;
                column += 1;
            }
            if (i === runs.length - 1) columnHeights.push(filled);

            (columns[column] ??= []).push({
                content: isBreak ? '' : (run.v ?? ''),
                style: run,
                width: measured.width + PADDING,
                height,
                left: 0,
                top: 0,
                asc: measured.actualBoundingBoxAscent,
                desc: measured.actualBoundingBoxDescent,
                inline: true,
                wrap: isBreak,
            });
            previous = run;
        }
    } else {
        const measured = getMeasureText(display, renderCtx, fontset);
        const characters = display.split('');
        const width = getMeasureText(characters[0], renderCtx, fontset).width + PADDING;
        const height = measured.actualBoundingBoxDescent + measured.actualBoundingBoxAscent + PADDING;
        for (let i = 0; i < characters.length; i += 1) {
            filled += height;
            if (wrap && filled > cellHeight && columns[column] !== undefined) {
                columnHeights.push(filled - height);
                filled = height;
                column += 1;
            }
            if (i === characters.length - 1) columnHeights.push(filled);

            (columns[column] ??= []).push({
                content: characters[i],
                style: fontset,
                width,
                height,
                left: 0,
                top: 0,
                asc: measured.actualBoundingBoxAscent,
                desc: measured.actualBoundingBoxDescent,
            });
        }
    }

    const columnWidths = columns.map((pieces) => pieces.reduce((widest, piece) => Math.max(widest, piece.width), 0));
    const allWidth = columnWidths.reduce((sum, width) => sum + width, 0);
    const info: CellTextInfo = {
        values: [],
        type: 'verticalWrap',
        textWidthAll: allWidth,
        textHeightAll: columnHeights.reduce((tallest, height) => Math.max(tallest, height), 0),
    };
    if (layout.totalsOnly) return info;

    let offsetX = 0;
    for (let i = 0; i < columns.length; i += 1) {
        let offsetY = 0;
        for (const piece of columns[i]) {
            let left = PADDING + offsetX;
            if (horizontal === '0') {
                left = cellWidth / 2 + offsetX - allWidth / 2 + PADDING * columns.length;
            } else if (horizontal === '2') {
                left = cellWidth + offsetX - allWidth + PADDING;
            }

            let top = cellHeight - PADDING + offsetY - columnHeights[i];
            if (vertical === '0') {
                top = cellHeight / 2 + offsetY - columnHeights[i] / 2;
            } else if (vertical === '1') {
                top = PADDING + offsetY;
            }

            offsetY += piece.height;
            piece.left = left;
            piece.top = top;
            decorate(piece, layout, {
                left,
                top: top + piece.height - PADDING,
                width: columnWidths[i],
                asc: piece.height,
                desc: 0,
                fs: layout.fontSize,
            });
            info.values.push(piece);
        }
        offsetX += columnWidths[i];
    }
    return info;
}

// Wrapped or rich text: lines of pieces, broken at line breaks and, in a wrapped cell, where a line would pass the
// cell's width, or its height when rotated. A line breaks after a space or a wide character where it has one.
function wrappedText(
    layout: TextLayout,
    runs: InlineRun[] | undefined,
    display: string,
    rotation: number,
    linesFitIn: number,
): CellTextInfo {
    const { renderCtx, cellWidth, cellHeight, horizontal, vertical, wrap, fontset, fontSize } = layout;
    const rt = Math.abs(rotation);
    const angle = (rt * Math.PI) / 180;

    // The line being filled holds the items from `anchor` up to `i`.
    const lines: CellTextWordGroup[][] = [];
    let splitIndex = 0;
    let anchor = 0;
    let i = 1;

    if (runs) {
        // A rich cell's word is measured once, however often the wrap pass goes back over it.
        const measureRun = (run: InlineRun): MeasureTextMetrics => {
            run.measureText ??= getMeasureText(run.v ?? '', renderCtx, run.fontset);
            return run.measureText;
        };

        // A word in the style of the one before it joins that piece, so right-to-left text draws in its own
        // order and the canvas kerns across the join.
        const addWord = (run: InlineRun) => {
            const measured = measureRun(run);
            const height = measured.actualBoundingBoxAscent + measured.actualBoundingBoxDescent;
            const line = (lines[splitIndex] ??= []);
            const last = line.at(-1);
            if (
                last &&
                typeof last.style !== 'string' &&
                last.style.fontset === run.fontset &&
                last.style.fc === run.fc &&
                last.style.cl === run.cl &&
                last.style.un === run.un &&
                last.style.fs === run.fs
            ) {
                last.content += run.v ?? '';
                last.width += measured.width;
                last.height = Math.max(last.height, height);
                last.asc = Math.max(last.asc ?? 0, measured.actualBoundingBoxAscent);
                last.desc = Math.max(last.desc ?? 0, measured.actualBoundingBoxDescent);
                return;
            }
            line.push({
                content: run.v ?? '',
                style: run,
                width: measured.width,
                height,
                left: 0,
                top: 0,
                splitIndex,
                asc: measured.actualBoundingBoxAscent,
                desc: measured.actualBoundingBoxDescent,
                inline: true,
                fs: run.fs,
            });
        };

        // The line's size grows with each item and starts again at a line break, so a long cell costs one pass. An
        // overflow goes back to the last item a line may break after.
        let lineWidth = 0;
        let lineHeight = 0;
        let breakAfter: number | null = null;
        while (i <= runs.length) {
            const run = runs[i - 1];
            if (run.wrap === true) {
                if (i - 1 > anchor) {
                    for (let s = anchor; s < i - 1; s += 1) addWord(runs[s]);
                } else {
                    const measured = getMeasureText('M', renderCtx, run.fontset);
                    (lines[splitIndex] ??= []).push({
                        content: '',
                        style: run,
                        width: measured.width,
                        height: measured.actualBoundingBoxAscent + measured.actualBoundingBoxDescent,
                        left: 0,
                        top: 0,
                        splitIndex,
                        asc: measured.actualBoundingBoxAscent,
                        desc: measured.actualBoundingBoxDescent,
                        inline: true,
                        wrap: true,
                        fs: run.fs,
                    });
                }
                splitIndex += 1;
                anchor = i;
                i += 1;
                lineWidth = 0;
                lineHeight = 0;
                breakAfter = null;
                continue;
            }

            const measured = measureRun(run);
            lineWidth += measured.width;
            lineHeight = Math.max(lineHeight, measured.actualBoundingBoxAscent + measured.actualBoundingBoxDescent);
            // The line's box, its height included, as it stands rotated.
            const width = lineWidth * Math.cos(angle) + lineHeight * Math.sin(angle);
            const height = lineWidth * Math.sin(angle) + lineHeight * Math.cos(angle);

            const word = run.v ?? '';
            if (word === ' ' || isWideCharacter(word)) {
                breakAfter = i;
            }

            // A rotated line runs out of the cell's height, a level one out of its width.
            const overflows = rt !== 0 ? height + PADDING > cellHeight : width + PADDING > cellWidth;
            if (wrap && overflows && lines[splitIndex] !== undefined) {
                const end = breakAfter !== null && breakAfter < i ? breakAfter : i - 1;
                for (let s = anchor; s < end; s += 1) addWord(runs[s]);
                anchor = end;
                i = end + 1;
                splitIndex += 1;
                breakAfter = null;
                lineWidth = 0;
                lineHeight = 0;
            } else if (i === runs.length) {
                for (let s = anchor; s < i; s += 1) addWord(runs[s]);
                break;
            } else {
                lines[splitIndex] ??= [];
                i += 1;
            }
        }
    } else {
        // The text up to the last character a line may break after, with its rotated box.
        let breakAfter: {
            index: number;
            str: string;
            width: number;
            height: number;
            asc: number;
            desc: number;
        } | null = null;
        let preStr = '';
        let preTextHeight = 0;
        let preTextWidth = 0;
        let preMeasured: MeasureTextMetrics | undefined;
        let fittedHeight = 0;
        while (i <= display.length) {
            const str = display.substring(anchor, i);
            const measured = getMeasureText(str, renderCtx, fontset);
            const textWidth = measured.width;
            const textHeight = measured.actualBoundingBoxAscent + measured.actualBoundingBoxDescent;
            const width = textWidth * Math.cos(angle) + textHeight * Math.sin(angle);
            const height = textWidth * Math.sin(angle) + textHeight * Math.cos(angle);

            const lastCharacter = str.slice(-1);
            if (lastCharacter === ' ' || isWideCharacter(lastCharacter)) {
                breakAfter = {
                    index: i,
                    str,
                    width,
                    height,
                    asc: measured.actualBoundingBoxAscent,
                    desc: measured.actualBoundingBoxDescent,
                };
            }

            const overflows = rt !== 0 ? height + PADDING > cellHeight : width + PADDING > cellWidth;
            if (overflows && lines[splitIndex] !== undefined) {
                if (breakAfter !== null && breakAfter.index < i) {
                    anchor = breakAfter.index;
                    i = breakAfter.index + 1;
                    lines[splitIndex].push({
                        content: breakAfter.str,
                        style: fontset,
                        width: breakAfter.width,
                        height: breakAfter.height,
                        left: 0,
                        top: 0,
                        splitIndex,
                        asc: breakAfter.asc,
                        desc: breakAfter.desc,
                        fs: fontSize,
                    });
                    breakAfter = null;
                } else {
                    // The line ends before the character that overflowed. A rotated line takes its ascent and
                    // descent from the text with that character.
                    const ends = rt !== 0 ? measured : preMeasured;
                    if (!ends) break;
                    anchor = i - 1;
                    lines[splitIndex].push({
                        content: preStr,
                        style: fontset,
                        width: preTextWidth,
                        height: preTextHeight,
                        left: 0,
                        top: 0,
                        splitIndex,
                        asc: ends.actualBoundingBoxAscent,
                        desc: ends.actualBoundingBoxDescent,
                        fs: fontSize,
                    });
                }
                splitIndex += 1;
                // A level cell with a height stops at the lines that fit in it.
                if (rt === 0) {
                    fittedHeight += preTextHeight;
                    if (fittedHeight >= linesFitIn) break;
                }
            } else if (i === display.length) {
                (lines[splitIndex] ??= []).push({
                    content: str,
                    style: fontset,
                    width: textWidth,
                    height: textHeight,
                    left: 0,
                    top: 0,
                    splitIndex,
                    asc: measured.actualBoundingBoxAscent,
                    desc: measured.actualBoundingBoxDescent,
                    fs: fontSize,
                });
                break;
            } else {
                lines[splitIndex] ??= [];
                i += 1;
            }

            preStr = str;
            preTextHeight = textHeight;
            preTextWidth = textWidth;
            preMeasured = measured;
        }
    }

    const info: CellTextInfo = { values: [], rotate: rotation };
    if (lines.length === 0) return info;

    // Each line's size: its height holds half its text height again as the gap to the next line.
    let widestLine = 0;
    let allHeight = 0;
    const lineSizes = lines.map((line) => {
        let width = 0;
        let textHeight = 0;
        let desc = 0;
        let asc = 0;
        for (const piece of line) {
            width += piece.width;
            textHeight = Math.max(textHeight, piece.height - (piece.desc ?? 0));
            desc = Math.max(desc, piece.desc ?? 0);
            asc = Math.max(asc, piece.asc ?? 0);
        }
        const gap = textHeight / 2;
        widestLine = Math.max(widestLine, width);
        allHeight += textHeight + gap;
        return { width, height: textHeight + gap, desc, asc, gap };
    });
    const lastLine = lineSizes[lines.length - 1];
    const lastGap = lastLine.gap;
    allHeight = allHeight - lastGap + lastLine.desc;
    const rotatedWidth = allHeight / Math.sin(angle) + widestLine * Math.cos(angle);
    const rotatedHeight = widestLine * Math.sin(angle);
    // The rotated text's width with the slant of its lines. One line slants on both sides.
    const slant = allHeight / Math.tan(angle);
    const allWidth = rt === 0 ? widestLine : lines.length === 1 ? widestLine + 2 * slant : widestLine + slant;
    const oneLineShift = rt !== 0 && lines.length === 1 ? slant : 0;

    info.textWidthAll = rt !== 0 ? rotatedWidth : allWidth;
    info.textHeightAll = rt !== 0 ? rotatedHeight : allHeight;
    if (layout.totalsOnly) return info;

    let offsetY = 0;
    if (rt !== 0 && rotation >= 0) {
        renderCtx.textAlign = 'end';
        for (let j = 0; j < lines.length; j += 1) {
            const line = lines[j];
            const size = lineSizes[j];
            let offsetX = 0;
            for (let c = line.length - 1; c >= 0; c -= 1) {
                const piece = line[c];
                let left = 0;
                let top = 0;
                const y = offsetY + size.asc;
                const x = offsetY / Math.tan(angle) - offsetX + widestLine;
                if (horizontal === '0') {
                    if (vertical === '0') {
                        left = x + cellWidth / 2 - allWidth / 2 + (lastGap * Math.cos(angle)) / 2;
                        top = y + cellHeight / 2 - allHeight / 2 - (lastGap * Math.cos(angle)) / 2;
                    } else if (vertical === '1') {
                        left = x + cellWidth / 2 - allWidth / 2;
                        top = y - (allHeight / 2 - rotatedHeight / 2);
                    } else if (vertical === '2') {
                        left = x + cellWidth / 2 - allWidth / 2 + lastGap * Math.cos(angle);
                        top = y + cellHeight - rotatedHeight / 2 - allHeight / 2 - lastGap * Math.cos(angle);
                    }
                } else if (horizontal === '1') {
                    if (vertical === '0') {
                        left = x - (rotatedHeight * Math.sin(angle)) / 2 + (lastGap * Math.cos(angle)) / 2;
                        top =
                            y +
                            cellHeight / 2 +
                            (rotatedHeight * Math.cos(angle)) / 2 -
                            (lastGap * Math.cos(angle)) / 2;
                    } else if (vertical === '1') {
                        left = x - rotatedHeight * Math.sin(angle);
                        top = y + rotatedHeight * Math.cos(angle);
                    } else if (vertical === '2') {
                        left = x + lastGap * Math.cos(angle);
                        top = y + cellHeight - lastGap * Math.cos(angle);
                    }
                } else if (horizontal === '2') {
                    if (vertical === '0') {
                        left =
                            x +
                            cellWidth -
                            rotatedWidth / 2 -
                            (widestLine / 2 + allHeight / 2 / Math.tan(angle)) +
                            (lastGap * Math.cos(angle)) / 2;
                        top = y + cellHeight / 2 - allHeight / 2 - (lastGap * Math.cos(angle)) / 2;
                    } else if (vertical === '1') {
                        left = x + cellWidth - allWidth + oneLineShift;
                        top = y - allHeight;
                    } else if (vertical === '2') {
                        left = x + cellWidth - rotatedWidth * Math.cos(angle) + lastGap * Math.cos(angle);
                        top = y + cellHeight - rotatedWidth * Math.sin(angle) - lastGap * Math.cos(angle);
                    }
                }

                piece.left = left;
                piece.top = top;
                decorate(piece, layout, {
                    left: left - piece.width,
                    top,
                    width: piece.width,
                    asc: size.asc,
                    desc: size.desc,
                    fs: piece.fs ?? fontSize,
                });
                info.values.push(piece);
                offsetX += piece.width;
            }
            offsetY += size.height;
        }
    } else {
        for (let j = 0; j < lines.length; j += 1) {
            const line = lines[j];
            const size = lineSizes[j];
            let offsetX = 0;
            for (const piece of line) {
                let left = 0;
                let top = 0;
                if (rt !== 0) {
                    const y = offsetY + size.asc;
                    const x = (allHeight - offsetY) / Math.tan(angle) + offsetX;
                    if (horizontal === '0') {
                        if (vertical === '0') {
                            left = x + cellWidth / 2 - allWidth / 2 - (lastGap * Math.cos(angle)) / 2;
                            top = y + cellHeight / 2 - allHeight / 2 + (lastGap * Math.cos(angle)) / 2;
                        } else if (vertical === '1') {
                            left = x + cellWidth / 2 - allWidth / 2 - (lastGap * Math.cos(angle)) / 2;
                            top = y - (allHeight / 2 - rotatedHeight / 2) + (lastGap * Math.cos(angle)) / 2;
                        } else if (vertical === '2') {
                            left = x + cellWidth / 2 - allWidth / 2 - lastGap * Math.cos(angle);
                            top = y + cellHeight - rotatedHeight / 2 - allHeight / 2 - lastGap * Math.cos(angle);
                        }
                    } else if (horizontal === '1') {
                        if (vertical === '0') {
                            left = x - (rotatedHeight * Math.sin(angle)) / 2 - (lastGap * Math.cos(angle)) / 2;
                            top =
                                y -
                                allHeight +
                                cellHeight / 2 -
                                (rotatedHeight * Math.cos(angle)) / 2 -
                                (lastGap * Math.cos(angle)) / 2;
                        } else if (vertical === '1') {
                            left = x;
                            top = y - allHeight;
                        } else if (vertical === '2') {
                            left = x - rotatedHeight * Math.sin(angle) - lastGap * Math.cos(angle);
                            top =
                                y -
                                allHeight +
                                cellHeight -
                                rotatedHeight * Math.cos(angle) -
                                lastGap * Math.cos(angle);
                        }
                    } else if (horizontal === '2') {
                        if (vertical === '0') {
                            left = x + cellWidth - rotatedWidth / 2 - allWidth / 2 - (lastGap * Math.cos(angle)) / 2;
                            top = y + cellHeight / 2 - allHeight / 2 - (lastGap * Math.cos(angle)) / 2;
                        } else if (vertical === '1') {
                            left = x + cellWidth - rotatedWidth * Math.cos(angle);
                            top = y + rotatedHeight * Math.cos(angle);
                        } else if (vertical === '2') {
                            left = x + cellWidth - allWidth - lastGap * Math.cos(angle) + oneLineShift;
                            top = y + cellHeight - lastGap * Math.cos(angle);
                        }
                    }
                } else {
                    left = PADDING + offsetX;
                    if (horizontal === '0') {
                        left = cellWidth / 2 + offsetX - size.width / 2;
                    } else if (horizontal === '2') {
                        left = cellWidth + offsetX - size.width;
                    }

                    top = cellHeight - PADDING + offsetY + size.asc - allHeight;
                    if (vertical === '0') {
                        top = cellHeight / 2 + offsetY - allHeight / 2 + size.asc;
                    } else if (vertical === '1') {
                        top = PADDING + offsetY + size.asc;
                    }
                }

                piece.left = left;
                piece.top = top;
                decorate(piece, layout, {
                    left,
                    top,
                    width: piece.width,
                    asc: size.asc,
                    desc: size.desc,
                    fs: piece.fs ?? fontSize,
                });
                info.values.push(piece);
                offsetX += piece.width;
            }
            offsetY += size.height;
        }
    }

    info.type = 'plainWrap';

    // The point the painter turns rotated text around.
    if (rt !== 0) {
        if (horizontal === '0') {
            info.textLeftAll = cellWidth / 2;
            if (vertical === '0') {
                info.textTopAll = cellHeight / 2;
            } else if (vertical === '1') {
                info.textTopAll = rotatedHeight / 2;
            } else if (vertical === '2') {
                info.textTopAll = cellHeight - rotatedHeight / 2;
            }
        } else if (horizontal === '1') {
            if (vertical === '0') {
                info.textLeftAll = 0;
                info.textTopAll = cellHeight / 2;
            } else if (vertical === '1') {
                info.textLeftAll = 0;
                info.textTopAll = 0;
            } else if (vertical === '2') {
                info.textLeftAll = 0;
                info.textTopAll = cellHeight;
            }
        } else if (horizontal === '2') {
            if (vertical === '0') {
                info.textLeftAll = cellWidth - rotatedWidth / 2;
                info.textTopAll = cellHeight / 2;
            } else if (vertical === '1') {
                info.textLeftAll = cellWidth;
                info.textTopAll = 0;
            } else if (vertical === '2') {
                info.textLeftAll = cellWidth;
                info.textTopAll = cellHeight;
            }
        }
    }
    return info;
}

// One line of plain text, level or rotated around its start. A level number or error that would pass its cell's far
// edge is never cut, as a number cut on one side reads as another. As in Excel, a General number drops decimals, then
// shows in E notation, and anything that still does not fit fills the cell with # inside the padding.
function plainText(
    layout: TextLayout,
    display: string,
    rotation: number,
    value: Literal | null,
    fa: string,
): CellTextInfo {
    const { cellWidth, cellHeight, horizontal, vertical, fontset, renderCtx } = layout;
    let text = display;
    let measured = getMeasureText(text, renderCtx, fontset);
    if (
        rotation === 0 &&
        !layout.totalsOnly &&
        measured.width + PADDING > cellWidth &&
        (typeof value === 'number' || isError(value))
    ) {
        const fits = (candidate: string) => getMeasureText(candidate, renderCtx, fontset).width + PADDING <= cellWidth;
        text = '';
        if (typeof value === 'number' && fa === 'General') {
            // A candidate is as wide as or wider than the one with a decimal fewer, so the first that fails ends a
            // run. A rounding to zero is skipped: it reads as another number.
            const point = display.indexOf('.');
            const exponent = display.indexOf('E');
            const decimals = exponent < 0 && point >= 0 ? display.length - point - 1 : 0;
            for (let d = 0; d < decimals; d += 1) {
                const rounded = numberDisplay(value, d === 0 ? '0' : `0.${'0'.repeat(d)}`);
                const candidate = d === 0 ? rounded : rounded.replace(/\.?0+$/, '');
                if (candidate === '0') continue;
                if (!fits(candidate)) break;
                text = candidate;
            }
            // E notation only where no decimal fits. Excel's General shows at most five decimals in it, 1.23457E+11.
            const scientific = text === '';
            for (let d = 0; scientific && d < 6; d += 1) {
                const format = d === 0 ? '0E+00' : `0.${'0'.repeat(d)}E+00`;
                const candidate = numberDisplay(value, format).replace(/\.?0+E/, 'E');
                if (!fits(candidate)) break;
                text = candidate;
            }
        }
        if (text === '') {
            const hashes = Math.floor((cellWidth - PADDING * 2) / getMeasureText('#', renderCtx, fontset).width);
            text = '#'.repeat(Math.max(0, hashes));
        }
        measured = getMeasureText(text, renderCtx, fontset);
    }
    const textWidth = measured.width;
    const textHeight = measured.actualBoundingBoxDescent + measured.actualBoundingBoxAscent;

    const rt = Math.abs(rotation);
    const angle = (rt * Math.PI) / 180;
    const width = textWidth * Math.cos(angle) + textHeight * Math.sin(angle);
    const height = textWidth * Math.sin(angle) + textHeight * Math.cos(angle);

    const info: CellTextInfo = {
        values: [],
        rotate: rotation,
        textHeightAll: rt !== 0 ? height : height + textHeight / 2 - measured.actualBoundingBoxDescent - PADDING,
        textWidthAll: width,
    };
    if (layout.totalsOnly) return info;

    // Text turned up starts further right and lower, by the height and the width its turn takes.
    const up = rotation >= 0 ? 1 : 0;
    const turnLeft = textHeight * Math.sin(angle) * up;
    const turnTop = textWidth * Math.sin(angle) * up;
    const ascent = measured.actualBoundingBoxAscent * Math.cos(angle);

    let left = PADDING + turnLeft;
    if (horizontal === '0') {
        left = cellWidth / 2 - width / 2 + turnLeft;
    } else if (horizontal === '2') {
        left = cellWidth - PADDING - width + turnLeft;
    }

    let top = cellHeight - PADDING - height + ascent + turnTop;
    if (vertical === '0') {
        top = cellHeight / 2 - height / 2 + ascent + turnTop;
    } else if (vertical === '1') {
        top = PADDING + ascent + turnTop;
    }

    const piece: CellTextWordGroup = { content: text, style: fontset, width, height, left, top };
    decorate(piece, layout, {
        left,
        top,
        width: textWidth,
        asc: measured.actualBoundingBoxAscent,
        desc: measured.actualBoundingBoxDescent,
        fs: layout.fontSize,
    });
    info.type = 'plain';
    info.values.push(piece);
    info.textLeftAll = left;
    info.textTopAll = top;
    info.asc = measured.actualBoundingBoxAscent;
    info.desc = measured.actualBoundingBoxDescent;
    return info;
}

// A space breaks a line, and so does a character past the first 256 code points, such as a CJK one.
function isWideCharacter(character: string) {
    return Math.ceil(character.charCodeAt(0).toString(2).length / 8) === 2;
}

// Gives a piece its strike-through and underline segments, from the cell's decoration or, in a rich cell, its run's.
// `box` is where the piece's text starts, on its baseline, with the line's ascent and descent.
function decorate(
    piece: CellTextWordGroup,
    layout: TextLayout,
    box: { left: number; top: number; width: number; asc: number; desc: number; fs: number },
) {
    if (piece.wrap === true) return;
    const { left, top, width, asc, desc, fs } = box;
    const rich = piece.inline === true && typeof piece.style !== 'string' ? piece.style : undefined;
    const cancelLine = rich ? rich.cl : layout.cancelLine;
    const underLine = Number(rich ? rich.un : layout.underLine);

    if (Number(cancelLine) !== 0) {
        piece.cancelLine = {
            startX: left,
            startY: top - asc / 2 + 1,
            endX: left + width,
            endY: top - asc / 2 + 1,
            fs,
        };
    }

    if (underLine !== 0) {
        piece.underLine = [];
        if (underLine === 1 || underLine === 2) {
            piece.underLine.push({ startX: left, startY: top + 3, endX: left + width, endY: top + 3, fs });
        }
        if (underLine === 2 || underLine === 3 || underLine === 4) {
            piece.underLine.push({ startX: left, startY: top + desc, endX: left + width, endY: top + desc, fs });
        }
        if (underLine === 4) {
            piece.underLine.push({
                startX: left,
                startY: top + desc + 2,
                endX: left + width,
                endY: top + desc + 2,
                fs,
            });
        }
    }
}
