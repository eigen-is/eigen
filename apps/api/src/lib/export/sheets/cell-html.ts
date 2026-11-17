// A cell of a workbook's HTML, drawn as the canvas draws it: its style declarations from its look and value, and the
// boxes that clip, turn or underlay its content. The sheet renderer calls these for each cell, and the export interns
// the styles into one stylesheet where the preview writes them inline.

import type { Literal } from '@workspace/formula';
import { getFontFamily } from '@workspace/lib/constants/fonts';
import { ptToPx } from '@workspace/lib/docs/eigendoc';
import { escapeHtml } from '@workspace/lib/html';
import type { CellBorderSides } from '@workspace/lib/sheets';
import { borderSidesToCss, cellFontName, cellFontSize } from '@workspace/lib/sheets';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import type { CellFormatStyle, DataBar } from '@workspace/sheet/engine';
import { cssColorToHex, isTransparentCssColor } from '../../document/colors';
import { HORIZONTAL_ALIGN, isNumericRotation, VERTICAL_ALIGN } from './cell-style';

// A cell as the export draws it: the look it wears and the value it holds.
export type HtmlCell = { look: Readonly<CellAttrs>; value: Literal | null };

// Each style's declarations and the class it is interned as, since the sanitizer CSS-parses every style attribute but
// passes class names as plain strings. The preview keeps inline styles, as its body embeds without a <head>.
export type StyleRegistry = Map<string, string>;

// Every td's defaults: inline in the preview, whose embedders strip the <head>, and the shared td{} rule in the export.
export const BASE_TD_STYLE = 'overflow:hidden;white-space:nowrap;padding:1px 2px';

// Inter's line, as a multiple of the font size. A fallback font's can be taller, and grows a default row by a few
// pixels.
const LINE_HEIGHT = 1.2;

// Where the canvas places a cell's ink: CSS places a line by its font's ascent and descent, which in Inter put the ink
// 0.1em below the middle of the line and 0.17em below its top, so the margins lift it back.
const TEXT_PLACEMENT: Record<(typeof VERTICAL_ALIGN)[number], string> = {
    top: 'top:2px;margin-top:-0.17em',
    middle: 'top:50%;transform:translateY(-50%);margin-top:-0.1em',
    bottom: 'bottom:2px',
};

// Whether a cell's content can grow its rows past their stored height, where the editor clips it. A turned span is
// placed absolutely and grows none, and a clip doubles what a cell costs WeasyPrint, so most cells stay plain.
export function canPassRows({ look, value }: HtmlCell, height: number): boolean {
    if (value === null || isNumericRotation(look)) return false;
    return wrapsText(look, value) || look.rt === 'vertical' || ptToPx(cellFontSize(look.fs)) * LINE_HEIGHT + 1 > height;
}

// An inline-block as tall as the rows less their gridline, as WeasyPrint pages through a block's content past its
// height but not an inline-block's. The text inside is placed absolutely, so centered text spills past both edges as
// the editor's.
export function clipToRows(
    content: string,
    height: number,
    valign: (typeof VERTICAL_ALIGN)[number],
    styles?: StyleRegistry,
): string {
    if (!content) return content;
    const clip =
        'display:inline-block;width:100%;vertical-align:top;position:relative;overflow:hidden;' +
        `text-decoration:inherit;height:${Math.max(0, height - 1)}px;margin:-1px 0`;
    const text = `position:absolute;left:0;right:0;line-height:1.1;text-decoration:inherit;${TEXT_PLACEMENT[valign]}`;
    return `<div ${styleAttr(styles, clip)}><div ${styleAttr(styles, text)}>${content}</div></div>`;
}

export function buildCellStyle(
    { look, value }: HtmlCell,
    borders: CellBorderSides | undefined,
    showGrid: boolean,
    cfStyle: CellFormatStyle | undefined,
    forStylesheet: boolean,
    clipped: boolean,
): string {
    const parts: string[] = [];
    const rotated = isNumericRotation(look);
    const family = cellFontName(look.ff);
    // Stylesheet text decodes no entities, so escapeHtml there would draw "Bell MT & Co" as "Bell MT &amp; Co".
    if (family) {
        const stack = getFontFamily(family);
        parts.push(`font-family:${forStylesheet ? stack : escapeHtml(stack)}`);
    }
    if (look.bl === 1) parts.push('font-weight:bold');
    if (look.it === 1) parts.push('font-style:italic');
    if (look.fs !== undefined) parts.push(`font-size:${cellFontSize(look.fs)}pt`);
    // A rule's colors win over the cell's own, as on the canvas.
    const textColor = cssColor(cfStyle?.textColor || look.fc);
    if (textColor) parts.push(`color:${textColor}`);
    const cellColor = cssColor(cfStyle?.cellColor || look.bg);
    if (cellColor) parts.push(`background:${cellColor}`);
    // A rotated cell's span is placed absolutely, so no alignment acts on it. Any other writes its own or Excel's
    // General, except what the td and the table body already say: left and middle.
    if (!rotated) {
        const ht = look.ht !== undefined && look.ht in HORIZONTAL_ALIGN ? look.ht : generalAlign(value);
        if (ht !== undefined) parts.push(`text-align:${HORIZONTAL_ALIGN[ht]}`);
        const valign = cellVerticalAlign(look);
        if (clipped) parts.push('line-height:0');
        else if (valign !== 'middle') parts.push(`vertical-align:${valign}`);
    }
    if (wrapsText(look, value)) parts.push('white-space:pre-wrap;word-wrap:break-word');
    if (look.un === 1 && look.cl === 1) {
        parts.push('text-decoration:underline line-through');
    } else if (look.un === 1) {
        parts.push('text-decoration:underline');
    } else if (look.cl === 1) {
        parts.push('text-decoration:line-through');
    }

    if (borders) {
        // CSS has no diagonal border, so the slash side `s` is not rendered.
        parts.push(...borderSidesToCss(borders, (color) => cssColor(color) ?? 'transparent'));
    } else if (showGrid) {
        parts.push('border:1px solid #d4d4d4');
    }

    // Both the data bar's layer and a rotated span are placed absolutely inside the cell.
    if (rotated || cfStyle?.dataBar) {
        parts.push('position:relative');
    }

    return parts.join(';');
}

export function cellVerticalAlign(look: Readonly<CellAttrs>): (typeof VERTICAL_ALIGN)[number] {
    return look.vt !== undefined && look.vt in VERTICAL_ALIGN ? VERTICAL_ALIGN[look.vt] : 'middle';
}

// Excel's General alignment, for a cell without its own: a number right, a boolean or an error centered, and a text
// left, which the td already says.
function generalAlign(value: Literal | null): number | undefined {
    if (typeof value === 'number') return 2;
    return typeof value === 'boolean' || (typeof value === 'object' && value !== null) ? 0 : undefined;
}

// A number never wraps, whatever its look says.
function wrapsText(look: Readonly<CellAttrs>, value: Literal | null): boolean {
    return look.tb === '2' && typeof value !== 'number';
}

// Only a string the color parser reads reaches the CSS, since a collaborator's `red;position:fixed;inset:0` would add
// declarations of its own. A bare keyword can't add one, so it passes as CSS reads it.
function cssColor(color: unknown): string | undefined {
    if (typeof color !== 'string' || !color) return undefined;
    return cssColorToHex(color) !== undefined || isTransparentCssColor(color) || /^[a-z]+$/i.test(color)
        ? color
        : undefined;
}

// The content turned as the canvas turns it, pinned to the corner it turns around and shifted right by sin(rt) em so it
// doesn't swing past the cell's left edge. CSS turns clockwise and rt anticlockwise, so the angle is negated.
export function wrapForRotation(look: Readonly<CellAttrs>, inner: string, styles?: StyleRegistry): string {
    if (look.rt === undefined) return inner;
    if (look.rt === 'vertical') {
        return `<span ${styleAttr(styles, 'writing-mode:vertical-rl;text-orientation:upright')}>${inner}</span>`;
    }
    if (isNumericRotation(look)) {
        const { rt } = look;
        const cssAngle = -rt;
        const yPin = rt > 0 ? 'bottom:0' : 'top:0';
        const origin = rt > 0 ? 'left bottom' : 'left top';
        const overhangEm = Math.abs(Math.sin((rt * Math.PI) / 180)).toFixed(3);
        const decl =
            `position:absolute;left:0;${yPin};display:inline-block;white-space:nowrap;text-decoration:inherit;` +
            `transform-origin:${origin};transform:translateX(${overhangEm}em) rotate(${cssAngle}deg)`;
        return `<span ${styleAttr(styles, decl)}>${inner}</span>`;
    }
    return inner;
}

// The data bar as the canvas paints it: a negative value left of the zero line, always red, a positive one right of it.
export function renderDataBar(bar: DataBar, display: string, styles?: StyleRegistry): string {
    const from = cssColor(bar.format[0]) ?? 'transparent';
    const to = cssColor(bar.format[1]) ?? 'transparent';
    let left: number;
    let width: number;
    let fill: string;
    if (bar.valueType === 'minus') {
        left = bar.minusLen * (1 - bar.valueLen) * 100;
        width = bar.minusLen * bar.valueLen * 100;
        fill = bar.format.length > 1 ? 'linear-gradient(to right, #ffffff, #ff0000)' : '#ff0000';
    } else if (bar.plusLen === 1) {
        left = 0;
        width = bar.valueLen * 100;
        fill = bar.format.length > 1 ? `linear-gradient(to right, ${from}, ${to})` : from;
    } else {
        // A positive value in a range with negatives starts at the zero line.
        left = bar.minusLen * 100;
        width = bar.plusLen * bar.valueLen * 100;
        fill = bar.format.length > 1 ? `linear-gradient(to right, ${from}, ${to})` : from;
    }

    const barStyle = `position:absolute;top:0;left:${left}%;width:${width}%;height:100%;background:${fill};z-index:0`;
    const textStyle = 'position:relative;z-index:1;text-decoration:inherit';
    return `<div ${styleAttr(styles, barStyle)}></div><span ${styleAttr(styles, textStyle)}>${display}</span>`;
}

export function styleAttr(styles: StyleRegistry | undefined, declarations: string): string {
    return styles ? `class="${internStyle(styles, declarations)}"` : `style="${declarations}"`;
}

export function internStyle(styles: StyleRegistry, declarations: string): string {
    let cls = styles.get(declarations);
    if (cls === undefined) {
        cls = `s${styles.size}`;
        styles.set(declarations, cls);
    }
    return cls;
}

// What is structural in CSS text and in no real declaration: `<` and `>` end the element, `{` and `}` open a rule, `\`
// spells `url(` past the sanitizer's scan, and `/*` swallows later rules. Every declaration passes here.
const CSS_TEXT_STRUCTURAL = /[<>{}\\]|\/\*|\*\//g;

export function serializeStyleRules(styles: StyleRegistry): string {
    const rules = [`td{${BASE_TD_STYLE}}`];
    for (const [declarations, cls] of styles) {
        rules.push(`.${cls}{${declarations.replace(CSS_TEXT_STRUCTURAL, '')}}`);
    }
    return rules.join('\n');
}
