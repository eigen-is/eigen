// Lays out a cell's text for the canvas: where its lines wrap and where each piece of text sits, a rich cell's runs
// included. getCellTextInfo picks one of three layouts: stacked text, wrapped or rich text, where a plain cell wraps as
// one run in its look, and one plain line, which may be rotated. The painter calls it once for every cell with text it
// draws, on its grid's canvas, the overflow scan for a text's width alone, and the row fit on typing for its height.

import { isError, numberDisplay } from '@workspace/formula/format';
import { cellFontSize } from '@workspace/lib/sheets';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import type { Literal } from '../../engine/book/handle';
import { breaksLineAfter, horizontalAlign, verticalAlign, wrapsText } from '../../engine/format';
import type { CellStyle } from '../../engine/types';
import type { MeasureTextMetrics } from './fonts';
import { getFontSet, getMeasureText } from './fonts';
import { runStyleOf } from './inline-string';

export type LineSegment = {
    startX: number;
    startY: number;
    endX: number;
    endY: number;
    fs: number;
};

// One word of a cell's text in the look of its run, or a line break: a rich cell's runs, and a wrapped plain cell as
// one run in its look, lay out in words. The wrap pass fills `measureText`.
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
    // Where one level, undecorated line puts its ink. Other text gives none.
    ink?: { left: number; top: number; right: number; bottom: number };
};

// What a cell shows: its value, the text it shows, its look, a rich cell's runs and the mark of a number kept as text.
// The layout reads lib's style keys of a book's look; the painter reads the whole look.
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

const LINE_BREAKS = /\r\n|&#13;&#10;|\r|\n/g;

// Lays out the cell's text for the painter, or returns null when the cell shows none. Without `option.cellWidth` it
// computes only the totals. Without `option.cellHeight` all wrapped lines are laid out, to fit the row to them.
export function getCellTextInfo(
    { value, display, look, runs }: CellTextParts,
    renderCtx: CanvasRenderingContext2D,
    option: { cellWidth?: number; cellHeight?: number },
): CellTextInfo | null {
    const wrap = wrapsText(look.tb, value);
    const rich = runs !== undefined && runs.length > 0;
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

    if (!rich) {
        layout.fontset = getFontSet(look);
        layout.cancelLine = look.cl ?? 0;
        layout.underLine = look.un ?? 0;
        layout.fontSize = cellFontSize(look.fs);

        if (display === '') {
            return null;
        }
    }

    if (look.rt === 'vertical') return stackedText(layout, rich ? [...wordsOf(runs, wrap)] : undefined, display);
    if (rich || wrap) {
        const words = wordsOf(rich ? runs : [{ ...look, v: display }], wrap);
        return wrappedText(layout, words, rich, rotation, option.cellHeight ?? Infinity);
    }
    return plainText(layout, display, rotation, value, look.fa ?? 'General');
}

// A cell's runs as words in their run's look, read as the lines need them, so a short row stops where its height fills.
// Wrapped, a character a line breaks after is a word of its own; unwrapped, each line is one word, as is a line break.
function* wordsOf(runs: readonly (CellStyle & { v: string })[], wrap: boolean): Generator<InlineRun, void> {
    for (const run of runs) {
        const runStyle = runStyleOf(run);
        const { fc, cl, un, fs } = runStyle;
        const style = { fontset: getFontSet(runStyle), fc, cl, un, fs };
        const text = run.v;
        for (let lineStart = 0; ; ) {
            // The pattern is shared, so its search position is set before each search: a cell's paused words may have
            // left it anywhere.
            LINE_BREAKS.lastIndex = lineStart;
            const lineBreak = LINE_BREAKS.exec(text);
            const lineEnd = lineBreak?.index ?? text.length;
            let start = lineStart;
            for (let at = lineStart; wrap && at < lineEnd; at += 1) {
                if (!breaksLineAfter(text.charCodeAt(at))) continue;
                if (at > start) yield { ...style, v: text.slice(start, at) };
                yield { ...style, v: text[at] };
                start = at + 1;
            }
            // An empty line before a line break is that break alone; an empty last line is an empty word.
            if (start < lineEnd || (!lineBreak && start === lineStart)) {
                yield { ...style, v: text.slice(start, lineEnd) };
            }
            if (!lineBreak) break;
            yield { ...style, wrap: true };
            lineStart = lineEnd + lineBreak[0].length;
        }
    }
}

// Stacked text: one character under the next, in columns that fill from the left. A wrapped cell starts a new column
// when the next piece would pass the cell's height, and a line break in a rich cell always starts one.
function stackedText(layout: TextLayout, runs: InlineRun[] | undefined, display: string): CellTextInfo {
    const { renderCtx, cellWidth, cellHeight, horizontal, vertical, wrap, fontset } = layout;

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

            const measured = getMeasureText(isBreak ? 'M' : (run.v ?? ''), renderCtx, run.fontset, 'top');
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
        const measured = getMeasureText(display, renderCtx, fontset, 'top');
        const characters = display.split('');
        const width = getMeasureText(characters[0], renderCtx, fontset, 'top').width + PADDING;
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

// Wrapped or rich text: lines of pieces, broken at line breaks and, wrapped, after the last word that fits the width,
// or the height when rotated. A word longer than the line breaks before the character that passes.
function wrappedText(
    layout: TextLayout,
    source: Generator<InlineRun, void>,
    rich: boolean,
    rotation: number,
    linesFitIn: number,
): CellTextInfo {
    const { renderCtx, cellWidth, cellHeight, horizontal, wrap, fontSize } = layout;
    const rt = Math.abs(rotation);
    const angle = (rt * Math.PI) / 180;
    // Whether a line passes the cell, as its box stands rotated: a rotated line its height, a level one its width.
    const passes = (width: number, height: number) =>
        rt !== 0
            ? width * Math.sin(angle) + height * Math.cos(angle) + PADDING > cellHeight
            : width + PADDING > cellWidth;
    // A word is measured once, however often the wrap pass goes back over it.
    const measure = (word: InlineRun) => (word.measureText ??= getMeasureText(word.v ?? '', renderCtx, word.fontset));

    // A word in the look of the piece before it joins that piece, so right-to-left text draws in its own order and the
    // canvas kerns across the join. A plain cell's pieces carry its font alone, as the painter colors them.
    const lines: CellTextWordGroup[][] = [];
    const addWord = (line: CellTextWordGroup[], word: InlineRun) => {
        const measured = measure(word);
        const asc = measured.actualBoundingBoxAscent;
        const desc = measured.actualBoundingBoxDescent;
        const last = line.at(-1);
        if (
            last &&
            (typeof last.style === 'string' ||
                (last.style.fontset === word.fontset &&
                    last.style.fc === word.fc &&
                    last.style.cl === word.cl &&
                    last.style.un === word.un &&
                    last.style.fs === word.fs))
        ) {
            last.content += word.v ?? '';
            last.width += measured.width;
            last.asc = Math.max(last.asc ?? 0, asc);
            last.desc = Math.max(last.desc ?? 0, desc);
            last.height = last.asc + last.desc;
            return;
        }
        line.push({
            content: word.v ?? '',
            style: rich ? word : word.fontset,
            width: measured.width,
            height: asc + desc,
            left: 0,
            top: 0,
            splitIndex: lines.length,
            asc,
            desc,
            inline: rich,
            fs: word.fs,
        });
    };

    // The words read so far: the line being filled holds those from `anchor` on and may break after `breakAfter`, so a
    // long cell costs one pass and an overflow goes back no further than that break.
    const words: InlineRun[] = [];
    let anchor = 0;
    let breakAfter = -1;
    let lineWidth = 0;
    let lineHeight = 0;
    let fitted = 0;
    // Ends the line before word `end`, with `head` of that word, and says whether a level cell's height is filled. An
    // empty line, after a line break, is as tall as an M, the last one too, as Excel fits a row to it.
    const endLine = (end: number, head?: InlineRun) => {
        let line: CellTextWordGroup[] = [];
        for (let s = anchor; s < end; s += 1) addWord(line, words[s]);
        if (head) addWord(line, head);
        if (line.every((piece) => piece.content === '')) {
            const style = words[Math.min(end, words.length - 1)];
            const measured = getMeasureText('M', renderCtx, style.fontset);
            line = [
                {
                    content: '',
                    style: rich ? style : style.fontset,
                    width: measured.width,
                    height: measured.actualBoundingBoxAscent + measured.actualBoundingBoxDescent,
                    left: 0,
                    top: 0,
                    splitIndex: lines.length,
                    asc: measured.actualBoundingBoxAscent,
                    desc: measured.actualBoundingBoxDescent,
                    inline: rich,
                    wrap: true,
                    fs: style.fs,
                },
            ];
        }
        lines.push(line);
        anchor = end;
        breakAfter = -1;
        lineWidth = 0;
        lineHeight = 0;
        fitted += line.reduce((tallest, piece) => Math.max(tallest, piece.height), 0);
        return rt === 0 && fitted >= linesFitIn;
    };

    let filled = false;
    for (let k = 0; !filled; k += 1) {
        if (k === words.length) {
            const next = source.next();
            if (next.done) break;
            words.push(next.value);
        }
        const word = words[k];
        if (word.wrap === true) {
            filled = endLine(k);
            anchor = k + 1;
            continue;
        }
        const measured = measure(word);
        const width = lineWidth + measured.width;
        const height = Math.max(lineHeight, measured.actualBoundingBoxAscent + measured.actualBoundingBoxDescent);
        const text = word.v ?? '';
        const breaks = breaksLineAfter(text.charCodeAt(text.length - 1));
        if (wrap && passes(width, height) && (k > anchor || !breaks)) {
            // The line ends before a space or a CJK character that passes it, else after its last break. A word with
            // no break before it keeps the characters that still fit, at least one on a line of its own.
            let end = 0;
            if (!breaks && breakAfter < 0) {
                let headWidth = lineWidth;
                for (const character of text) {
                    headWidth += getMeasureText(character, renderCtx, word.fontset).width;
                    if (passes(headWidth, height) && (end > 0 || k > anchor)) break;
                    end += character.length;
                }
            }
            if (end < text.length) {
                if (end > 0) words[k] = { ...word, v: text.slice(end), measureText: undefined };
                const head = end > 0 ? { ...word, v: text.slice(0, end), measureText: undefined } : undefined;
                filled = endLine(breaks || breakAfter < 0 ? k : breakAfter + 1, head);
                k = anchor - 1;
                continue;
            }
        }
        lineWidth = width;
        lineHeight = height;
        if (breaks) breakAfter = k;
    }
    if (!filled && anchor < words.length) endLine(words.length);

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
    // Level text taller than its cell shows its top, as in Google Sheets, which is where a short row's lines stop.
    const vertical = rt === 0 && allHeight + PADDING > cellHeight ? '1' : layout.vertical;

    info.textWidthAll = rt !== 0 ? rotatedWidth : allWidth;
    info.textHeightAll = rt !== 0 ? rotatedHeight : allHeight;
    if (layout.totalsOnly) return info;

    let offsetY = 0;
    if (rt !== 0 && rotation >= 0) {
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

// One line of plain text, level or rotated. A level number or error is never cut at its cell's edge: as in Excel, a
// General number drops decimals, then shows in E notation, and what still does not fit fills the cell with #.
function plainText(
    layout: TextLayout,
    display: string,
    rotation: number,
    value: Literal | null,
    fa: string,
): CellTextInfo {
    const { cellWidth, cellHeight, horizontal, fontset, renderCtx } = layout;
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
    // A level line taller than its cell shows its top.
    const vertical = rotation === 0 && height + PADDING > cellHeight ? '1' : layout.vertical;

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
    if (rotation === 0 && !piece.cancelLine && !piece.underLine) {
        info.ink = {
            left: left - measured.actualBoundingBoxLeft,
            top: top - measured.actualBoundingBoxAscent,
            right: left + measured.actualBoundingBoxRight,
            bottom: top + measured.actualBoundingBoxDescent,
        };
    }
    return info;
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
