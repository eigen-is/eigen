// The marks a run of text takes in a doc, off what the run draws apart from its paragraph's node and the doc's Normal. The
// document readers each resolve that look from their own file's styles and hand it over in Eigen's values, so one look
// reads alike whatever the format.

import type { JSONContent } from '@tiptap/core';
import type { Caps } from '@workspace/lib/docs/eigendoc';
import { DEFAULT_HIGHLIGHT, LINK_LOOK } from '../../document/looks';
import { isDark, isFill, isLight, markColor } from './colors';
import type { Link } from './links';

export type Marks = NonNullable<JSONContent['marks']>;

// Colors are six upper-case hex digits. A highlight of white, or of none, is no highlight.
type RunLook = {
    link?: Link;
    underline?: boolean;
    strike?: boolean;
    position?: 'superscript' | 'subscript';
    bold?: boolean;
    color?: string;
    fontFamily?: string;
    fontSize?: number;
    caps?: Caps | null;
    highlight?: string;
};

export function lookMarks(look: RunLook): Marks {
    const { link, underline, strike, position, bold, color, fontFamily, fontSize, caps, highlight } = look;
    const marks: Marks = [];
    if (link?.href) marks.push({ type: 'link', attrs: { href: link.href, title: link.title } });
    if (underline) marks.push({ type: 'underline' });
    if (strike) marks.push({ type: 'strike' });
    if (position) marks.push({ type: position });
    if (bold) marks.push({ type: 'bold' });
    if (color || fontFamily || caps || fontSize)
        marks.push({
            type: 'textStyle',
            attrs: {
                color: color ? markColor(color) : null,
                fontFamily: fontFamily ?? null,
                fontSize: fontSize ?? null,
                caps: caps ?? null,
            },
        });
    if (highlight && isFill(highlight))
        marks.push({
            type: 'highlight',
            attrs: { color: highlight === DEFAULT_HIGHLIGHT ? null : markColor(highlight) },
        });
    return marks;
}

const SMALL_PRINT = 0.85;

// Whether text is small print beside the body, in the unit of both sizes, so a line of it may be a figure's caption. The
// writer's 9 pt in 11 is small, and a body style a point smaller is still body text.
export function isSmallPrint(size: number, body: number): boolean {
    return size <= SMALL_PRINT * body;
}

// The color a run needs a mark for, `hex` being its own and undefined for the program's automatic one. Explicit black is
// the default of Word and Google Docs, and as a mark it would be lost in dark mode. Automatic text is white on a dark
// highlight or cell, the fill `behind` it. On a fill the doc drops, light text would vanish on Eigen's paper.
export function textColor(
    hex: string | undefined,
    { base, behind, onDroppedFill }: { base?: string; behind?: string; onDroppedFill?: boolean },
): string | undefined {
    if (!hex) return behind && isDark(behind) ? 'FFFFFF' : undefined;
    return hex === base || hex === '000000' || (onDroppedFill && isLight(hex)) ? undefined : hex;
}

// Link looks a re-save writes as direct formatting, color to whether it underlines: the editor's, Google Docs' and
// Word's Hyperlink style. The editor draws its own, so on a link they are no mark.
export const LINK_LOOKS: ReadonlyMap<string, boolean> = new Map([
    [LINK_LOOK.color, LINK_LOOK.underline],
    ['1155CC', true],
    ['0563C1', true],
]);

// A link style's colors that are the link look: those, and the defaults of Word's Hyperlink style before themes and of
// LibreOffice's Internet Link. A link style in any other color is a look of its own, which the program draws.
export const LINK_STYLE_COLORS: ReadonlySet<string> = new Set([...LINK_LOOKS.keys(), '0000FF', '000080']);

// Whether a run set by hand below its heading's size, and at most the body's, reads as body text. Sizes in one unit.
export function isBodySizedRun(size: number | undefined, heading: number, body: number): boolean {
    return size !== undefined && size < heading && size <= body;
}

// A font mark's value the node draws itself goes, and the mark with it when nothing else is left.
export function dropOwn(node: JSONContent, key: 'color' | 'fontSize', value: string | number): void {
    if (!node.marks) return;
    node.marks = node.marks.flatMap((mark) => {
        if (mark.type !== 'textStyle' || mark.attrs?.[key] !== value) return [mark];
        const attrs = { ...mark.attrs, [key]: null };
        return Object.values(attrs).some((held) => held !== null) ? [{ ...mark, attrs }] : [];
    });
    if (node.marks.length === 0) delete node.marks;
}
