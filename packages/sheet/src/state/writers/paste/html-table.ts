// The reader of a table another program puts on the clipboard, such as Excel, Google Sheets or a web page: each
// cell's text, look and span, read from the cell, the tags in it such as <b>, and the table's <style> block as such a
// program writes them, and the rows' heights. The HTML is untrusted: it is parsed into an inert document, a look key
// the workbook could refuse is left out, and the style text is read in one pass, as a pattern that backtracks would
// hold the tab on a forged one.

import { GRID_COLUMNS } from '@workspace/formula/text';
import { isHexColor, parseRgb } from '@workspace/lib/constants/colors';
import { bundledFontOfStack, readCssFontSize } from '@workspace/lib/constants/fonts';
import { MAX_LINE_SIZE, MAX_SHORT_TEXT } from '@workspace/lib/sheets/limits';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import type { BorderSide } from '@workspace/lib/sheets/types';
import { HORIZONTAL_ALIGNS, VERTICAL_ALIGNS } from '../../modules/toolbar';

// One cell of the table, placed from its first row and column, with the rows and columns it spans.
export type TableCell = { row: number; column: number; rows: number; columns: number; text: string; look: CellAttrs };
export type PastedTable = { width: number; height: number; cells: TableCell[]; heights: [row: number, size: number][] };

// The look key of each side of a cell, beside its CSS name.
const SIDES = [
    ['bdt', 'top'],
    ['bdb', 'bottom'],
    ['bdl', 'left'],
    ['bdr', 'right'],
] as const;

// The elements whose text a page never shows.
const RAW_TEXT = new Set(['SCRIPT', 'STYLE']);

// The table's cells as a page lays them out, each in the first column no span from above holds, a span stopped at the
// table's foot, at a span it would run into and at the sheet's last column. The widest row gives the width.
export function readHtmlTable(html: string): PastedTable | undefined {
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    const table = parsed.querySelector('table');
    const rows = table ? [...table.rows] : [];
    if (rows.length === 0) return undefined;
    const rules = readStyleRules(parsed.querySelector('style')?.textContent ?? '');
    const height = rows.length;
    const cells: TableCell[] = [];
    const heights: [number, number][] = [];
    // The spans of the rows above that reach this row, by their first column.
    let above: { first: number; last: number; until: number }[] = [];
    for (const [row, tr] of rows.entries()) {
        const size = Number.parseInt(tr.getAttribute('height') ?? '', 10);
        if (size > 0) heights.push([row, Math.min(size, MAX_LINE_SIZE.row)]);
        above = above.filter(({ until }) => until >= row);
        const added: typeof above = [];
        let column = 0;
        let next = 0;
        for (const td of tr.cells) {
            for (; next < above.length && above[next].first <= column; next += 1) {
                column = Math.max(column, above[next].last + 1);
            }
            if (column >= GRID_COLUMNS) break;
            const end = above[next]?.first ?? GRID_COLUMNS;
            const columns = Math.min(Math.max(1, td.colSpan), end - column);
            const spanned = Math.min(Math.max(1, td.rowSpan), height - row);
            cells.push({ row, column, rows: spanned, columns, text: cellText(td), look: cellLook(td, rules) });
            if (spanned > 1) added.push({ first: column, last: column + columns - 1, until: row + spanned - 1 });
            column += columns;
        }
        above = [...above, ...added].sort((a, b) => a.first - b.first);
    }
    const width = cells.reduce((widest, { column, columns }) => Math.max(widest, column + columns), 0);
    return { width, height, cells, heights };
}

// What a cell shows as text: its text with the white space a page collapses collapsed, and a line break where it
// has a <br>, as Google writes one. A script's or a style's text is never shown.
function cellText(td: HTMLTableCellElement): string {
    const walker = td.ownerDocument.createTreeWalker(td);
    let text = '';
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.nodeName === 'BR') text += '\n';
        else if (node.nodeType === node.TEXT_NODE && !RAW_TEXT.has(node.parentNode?.nodeName ?? '')) {
            text += (node.nodeValue ?? '').replace(/\s+/g, ' ');
        }
    }
    return text.replace(/ *\n */g, '\n').trim();
}

// A cell's look, from its inline style first and its classes' rules after, each key one the workbook takes.
function cellLook(td: HTMLTableCellElement, rules: ReadonlyMap<string, Record<string, string>>): CellAttrs {
    const declared: Record<string, string> = { ...rules.get('td') };
    for (const name of td.classList) Object.assign(declared, rules.get(`.${name}`));
    // The browser's parser takes the rules under the inline style, and reads the shorthands and colors once.
    const { style } = td;
    for (const [property, value] of Object.entries(declared)) {
        if (!style.getPropertyValue(property)) style.setProperty(property, value);
    }
    const look: CellAttrs = {};
    // A tag inside the cell, such as a bare <b>, wears its look over the cell's style, as a page shows it.
    const weight = style.fontWeight || (td.tagName === 'TH' ? 'bold' : '');
    if (weight === 'bold' || weight === 'bolder' || Number(weight) >= 600 || td.querySelector('b, strong')) look.bl = 1;
    if (style.fontStyle === 'italic' || td.querySelector('i, em')) look.it = 1;
    const decoration = style.textDecoration || style.getPropertyValue('text-decoration-line');
    if (decoration.includes('underline') || td.querySelector('u')) look.un = 1;
    if (decoration.includes('line-through') || td.querySelector('s, strike')) look.cl = 1;
    const font = bundledFontOfStack(style.fontFamily);
    if (font) look.ff = font;
    const size = readCssFontSize(style.fontSize);
    if (size) look.fs = size;
    const color = cssColor(style.color);
    if (color) look.fc = color;
    const fill = cssColor(style.backgroundColor);
    if (fill) look.bg = fill;
    // A cell without an alignment is left to its value, so a number lands on the right.
    const ht = HORIZONTAL_ALIGNS.findIndex((align) => align === style.textAlign);
    if (ht >= 0) look.ht = ht;
    // An alignment the sheet has no name for, such as baseline, lands at the bottom.
    const vertical = style.verticalAlign || 'top';
    const vt = VERTICAL_ALIGNS.findIndex((align) => align === (vertical === 'text-top' ? 'top' : vertical));
    look.vt = vt >= 0 ? vt : VERTICAL_ALIGNS.indexOf('bottom');
    const rotate = Number.parseFloat(declared['mso-rotate'] ?? '');
    if (rotate >= -90 && rotate <= 90) look.rt = rotate;
    for (const [key, side] of SIDES) {
        const border = borderSide(
            style.getPropertyValue(`border-${side}-width`),
            style.getPropertyValue(`border-${side}-style`),
            style.getPropertyValue(`border-${side}-color`),
        );
        if (border) look[key] = border;
    }
    return look;
}

// A plain color, or none for a transparent one or a name the workbook does not store.
function cssColor(value: string): string | undefined {
    const rgb = parseRgb(value);
    if (rgb) return rgb.alpha > 0 ? rgb.hex : undefined;
    return isHexColor(value, [3, 6]) ? value.toLowerCase() : undefined;
}

// A side as the workbook's border style that draws it, thin, medium or thick by its width in px, or in pt as Office
// writes it. A color it cannot read, such as Office's windowtext, is black; a side it cannot draw is none.
function borderSide(width: string, kind: string, color: string): BorderSide | undefined {
    const size = Number.parseFloat(width);
    if (!(size > 0)) return undefined;
    const [medium, thick] = width.endsWith('pt') ? [1, 1.5] : [2, 3];
    const weight = size < medium ? 0 : size < thick ? 1 : 2;
    const styles: Record<string, readonly number[]> = {
        solid: [1, 8, 13],
        dashed: [4, 9, 9],
        dotted: [3, 3, 3],
        double: [7, 7, 7],
    };
    const style = styles[kind]?.[weight];
    return style === undefined ? undefined : { style, color: cssColor(color) ?? '#000000' };
}

// A <style> block's declarations by selector, `td.xl65` as `.xl65`, read here as a browser's parser drops what Office
// writes, such as mso-rotate. A value past the bound of a short text is one no look takes.
function readStyleRules(css: string): Map<string, Record<string, string>> {
    const rules = new Map<string, Record<string, string>>();
    const text = withoutComments(css);
    let at = 0;
    while (at < text.length) {
        while (at < text.length && /\s/.test(text[at])) at += 1;
        if (text[at] === '@') {
            at = pastAtRule(text, at);
            continue;
        }
        const open = text.indexOf('{', at);
        const close = text.indexOf('}', open);
        if (open < 0 || close < 0) break;
        const declarations: Record<string, string> = {};
        for (const declaration of declarationsOf(text.slice(open + 1, close))) {
            const colon = declaration.indexOf(':');
            const value = declaration.slice(colon + 1).trim();
            if (colon > 0 && value.length <= MAX_SHORT_TEXT) {
                declarations[declaration.slice(0, colon).trim().toLowerCase()] = value;
            }
        }
        for (const selector of text.slice(at, open).split(',')) {
            const key = selector.trim().replace(/^td(?=\.)/, '');
            rules.set(key, { ...rules.get(key), ...declarations });
        }
        at = close + 1;
    }
    return rules;
}

// The text without its comments and the HTML comment marks Office wraps a block in.
function withoutComments(css: string): string {
    const parts: string[] = [];
    let at = 0;
    for (let open = css.indexOf('/*'); open >= 0; open = css.indexOf('/*', at)) {
        parts.push(css.slice(at, open));
        const close = css.indexOf('*/', open + 2);
        at = close < 0 ? css.length : close + 2;
    }
    parts.push(css.slice(at));
    return parts.join(' ').replaceAll('<!--', ' ').replaceAll('-->', ' ');
}

// Where an at-rule from `at` ends: past its semicolon, or past the block it opens, nested blocks included.
function pastAtRule(text: string, at: number): number {
    let depth = 0;
    for (let index = at; index < text.length; index += 1) {
        const char = text[index];
        if (char === ';' && depth === 0) return index + 1;
        if (char === '{') depth += 1;
        if (char === '}') {
            depth -= 1;
            if (depth <= 0) return index + 1;
        }
    }
    return text.length;
}

// The declarations of a rule's body, cut at each semicolon outside quotes.
function declarationsOf(body: string): string[] {
    const declarations: string[] = [];
    let start = 0;
    let quote = '';
    for (let index = 0; index < body.length; index += 1) {
        const char = body[index];
        if (quote) {
            if (char === quote) quote = '';
        } else if (char === '"' || char === "'") quote = char;
        else if (char === ';') {
            declarations.push(body.slice(start, index));
            start = index + 1;
        }
    }
    declarations.push(body.slice(start));
    return declarations;
}
