// What an odt paragraph is to the doc, off the styles it names: a heading, a title or plain text, how deep it is quoted,
// the look its text has under what its spans state, and the format it sets apart from the doc's Normal. OpenDocument
// has no default style, so the Normal is the one most of the body builds on.

import { DOCUMENT_FONT, readFontSize } from '@workspace/lib/constants/fonts';
import type { Border, BorderStyle, NormalStyle } from '@workspace/lib/docs/eigendoc';
import {
    fitBorderPx,
    MAX_HEADING_LEVEL,
    ptToPx,
    readNormalStyle,
    readParagraphFormat,
    twipsToPt,
} from '@workspace/lib/docs/eigendoc';
import type { XmlElement } from '../../../core/xml';
import { codeBlockLanguage } from '../../../document/code-block';
import { nodeLook, ownTextLook, SINGLE_LINE } from '../../../document/looks';
import type { OdfName } from '../../../odf/odf';
import { odfAttr, odfElements, odfName, readBorder, readCount, readLength } from '../../../odf/odf';
import type { OdfStyle, OdfStyles, StyleChain } from '../../../odf/styles';
import type { TextPiece, TextProperties } from '../../../odf/text';
import { readTextProperties } from '../../../odf/text';
import { CODE_PARAGRAPH_STYLES } from '../code-styles';
import { isBodySizedRun } from '../marks';

// Each quote nests a node, and deep nesting overflows the transform process's stack.
const MAX_QUOTE_DEPTH = 8;

// LibreOffice's Quotations, whose deeper levels and what is in them Eigen's own files add, and Word's two quotes, which
// it writes in the language it runs in.
const QUOTATIONS = /^quotations(?: (\d+))?(?: (.+))?$/;
const QUOTES = new Set([
    'quote',
    'intense quote',
    'citaat',
    'duidelijk citaat',
    'citation',
    'citation intense',
    'zitat',
    'intensives zitat',
]);

const TITLES = new Map<string, 'title' | 'subtitle'>([
    ['title', 'title'],
    ['titel', 'title'],
    ['titre', 'title'],
    ['название', 'title'],
    ['subtitle', 'subtitle'],
    ['ondertitel', 'subtitle'],
    ['sous-titre', 'subtitle'],
    ['untertitel', 'subtitle'],
    ['подзаголовок', 'subtitle'],
]);

// LibreOffice's, which its Figure, Table and other captions build on, and Word's in the languages above.
const CAPTIONS = ['caption', 'bijschrift', 'beschriftung', 'légende', 'название объекта'];

// The node a paragraph becomes. The level is a heading's. Only a paragraph in one monospace font is code, and `language`
// is the one its style names.
type RoleNode = {
    type: 'paragraph' | 'heading' | 'title' | 'subtitle' | 'codeBlock' | 'spacer';
    level: number;
    language?: string;
    // In the style of a done task, whose strike and color are the node's.
    done?: true;
    // In the style of a caption.
    caption?: true;
};
// `quote` is how many quotes it stands in, 0 for none.
export type Role = RoleNode & { quote: number };

const PLAIN: RoleNode = { type: 'paragraph', level: 0 };
const headingOf = (level: number): RoleNode => ({ type: 'heading', level });
const CODE_BLOCK: RoleNode = { type: 'codeBlock', level: 0 };

const STYLED = new Map<string, RoleNode>([
    ...[...TITLES].map(([name, type]): [string, RoleNode] => [name, { type, level: 0 }]),
    ...['Code Block', 'Preformatted Text', ...CODE_PARAGRAPH_STYLES].map((name): [string, RoleNode] => [
        name.toLowerCase(),
        CODE_BLOCK,
    ]),
    ['task done', { ...PLAIN, done: true }],
    ...CAPTIONS.map((name): [string, RoleNode] => [name, { ...PLAIN, caption: true }]),
    ['spacer', { type: 'spacer', level: 0 }],
]);

// Most paragraphs of a file share a few styles, so what one says is read once.
function perStyle<Style extends object, Value>(read: (style: Style) => Value): (style: Style) => Value {
    const known = new WeakMap<Style, { value: Value }>();
    return (style) => {
        const found = known.get(style) ?? { value: read(style) };
        known.set(style, found);
        return found.value;
    };
}

// How deep a style quotes its paragraphs and the node it makes them, each undefined where its parent decides.
const styleRole = perStyle(({ name, element }: OdfStyle): { quote: number | undefined; node: RoleNode | undefined } => {
    const own = name.toLowerCase();
    const quotations = own.match(QUOTATIONS);
    const key = quotations?.[2] ?? own;
    const level = odfAttr(element, 'style:default-outline-level') ?? key.match(/^heading (\d+)$/)?.[1];
    const language = codeBlockLanguage(key);
    const node = language ? { ...CODE_BLOCK, language } : STYLED.get(key);
    return {
        quote: quotations ? Math.min(Number(quotations[1] ?? 1), MAX_QUOTE_DEPTH) : QUOTES.has(key) ? 1 : undefined,
        node: node ?? (level === undefined ? undefined : heldLevel(level)),
    };
});

// An empty level says that the style is no heading, whatever its parent is.
function heldLevel(level: string): RoleNode {
    return level === '' ? PLAIN : headingOf(readCount(level, MAX_HEADING_LEVEL));
}

// The nearest of a paragraph's styles that says so decides, but a heading element states its own level. In a style that
// is no heading it is body text somebody gave a place in the outline, as in Word.
export function paragraphRole(element: XmlElement, { styles }: StyleChain): Role {
    const roles = styles.map(styleRole);
    const styled = roles.find((role) => role.node !== undefined)?.node;
    const isHeading = odfName(element) === 'text:h' && (styled?.type === 'heading' || styles.length === 0);
    const node = isHeading ? heldLevel(odfAttr(element, 'text:outline-level') ?? '1') : (styled ?? PLAIN);
    return { ...node, quote: roles.find((role) => role.quote !== undefined)?.quote ?? 0 };
}

const textOf = perStyle(readTextProperties);

// What a file draws its body in. The chain is the style's, for what a paragraph sets apart from it.
export type Normal = { style: NormalStyle; chain: StyleChain; color: string | undefined };

// LibreOffice draws text of no size at this one.
const DEFAULT_SIZE_PT = 12;

export const fontSizeOf = ({ sizePt }: TextProperties) => readFontSize(sizePt ?? DEFAULT_SIZE_PT) ?? DEFAULT_SIZE_PT;

export function readNormal(styles: OdfStyles, body: XmlElement): Normal {
    const chain = normalChain(styles, body);
    const text = textOf(chain);
    const { line = 1, before, after } = readFormat(chain);
    const color = hexOf(text.color);
    return {
        chain,
        color,
        style: readNormalStyle({
            font: (text.font && styles.bundledFont(text.font)) ?? DOCUMENT_FONT,
            size: fontSizeOf(text),
            lineSpacing: line,
            spaceBefore: before,
            spaceAfter: after,
            color: color && `#${color.toLowerCase()}`,
        }),
    };
}

// The style without a parent that most of the paragraphs go back to: Word names its Normal in the language it runs in.
function normalChain(styles: OdfStyles, body: XmlElement): StyleChain {
    const counts = new Map<string, number>();
    const walk = (parent: XmlElement) => {
        for (const element of odfElements(parent)) {
            if (odfName(element) !== 'text:p') {
                walk(element);
                continue;
            }
            const root = styles.chain('paragraph', odfAttr(element, 'text:style-name')).styles.at(-1);
            const name = root && odfAttr(root.element, 'style:name');
            if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
        }
    };
    walk(body);
    const [used] = [...counts].sort(([, a], [, b]) => b - a);
    const names = [...(used ? [used[0]] : []), 'Standard', 'Normal'];
    const chains = names.map((name) => styles.chain('paragraph', name));
    return chains.find((chain) => chain.styles.length > 0) ?? styles.chain('paragraph', undefined);
}

// What a paragraph gives its text, and which of it the node draws by itself, so no mark carries it.
export type TextLook = {
    // Under what the spans state.
    around: TextProperties;
    // Whether a style colors the text, which then is not the program's own black.
    colored: boolean;
    // The sizes that need no mark: the style's, and the one Eigen gives the node.
    sizes: readonly number[];
    // An italic mark in a node that draws italic draws upright.
    italic: boolean;
    color: string | undefined;
    // The paragraph stands on a fill, which the doc drops.
    onFill: boolean;
};

// The node draws a heading's bold and size, a title's size, and a quote's italic and color. There only what somebody gave
// the one place counts.
export function textLook(chain: StyleChain, { type, level, quote }: Role, normal: NormalStyle): TextLook {
    const full = textOf(chain);
    const direct = textOf(chain.direct);
    const node = nodeLook(type, level);
    const italic = !!node.italic;
    // An element that names no style is all the node's.
    const slant = quote > 0 ? (direct.italic ?? italic) : (full.italic ?? (chain.styles.length === 0 && italic));
    const own = ownTextLook(type, level, normal, false);
    const named = type === 'paragraph' ? normal.size : fontSizeOf(textOf(chain.named));
    return {
        around: {
            ...full,
            italic: slant,
            ...(type === 'heading' && { bold: direct.bold }),
            ...(quote > 0 && { color: direct.color }),
        },
        colored: hexOf(full.color) !== undefined,
        sizes: own ? [named, own.sizePt] : [named],
        italic,
        color: node.color,
        onFill: hexOf(chain.property('style:paragraph-properties', 'fo:background-color')) !== undefined,
    };
}

// Whether somebody set all text of a heading no larger than the body, which then reads as body text.
export function isBodySized(pieces: readonly TextPiece[], chain: StyleChain, body: number): boolean {
    const heading = fontSizeOf(textOf(chain.named));
    const direct = textOf(chain.direct).sizePt;
    const texts = pieces.flatMap((piece) => (piece.kind === 'text' && piece.text.trim() ? [piece.properties] : []));
    return texts.length > 0 && texts.every(({ sizePt = direct }) => isBodySizedRun(sizePt, heading, body));
}

// A color as six digits, or none for a transparent one and the program's own.
export function hexOf(color: string | null | undefined): string | undefined {
    return color?.startsWith('#') ? color.slice(1).toUpperCase() : undefined;
}

// Lengths in points. The line is a multiple of the font's own, and undefined where the file sets it in points.
type Format = {
    line: number | undefined;
    before: number;
    after: number;
    left: number;
    right: number;
    firstLine: number;
};

const readFormat = perStyle((chain: Pick<StyleChain, 'property'>): Format => {
    const property = (...names: OdfName[]) => chain.property('style:paragraph-properties', ...names);
    const line = property('fo:line-height', 'style:line-height-at-least') ?? 'normal';
    return {
        line: line === 'normal' ? 1 : line.endsWith('%') ? Number.parseFloat(line) / 100 : undefined,
        before: readLength(property('fo:margin-top', 'fo:margin')) ?? 0,
        after: readLength(property('fo:margin-bottom', 'fo:margin')) ?? 0,
        left: readLength(property('fo:margin-left', 'fo:margin')) ?? 0,
        right: readLength(property('fo:margin-right', 'fo:margin')) ?? 0,
        firstLine: readLength(property('fo:text-indent')) ?? 0,
    };
});

export const spaceBeforeOf = (chain: StyleChain) => readFormat(chain).before;

// Where a paragraph stands: whether it opens the document, whether nothing around it owns its spacing, and where the
// text around it starts in points, undefined for the first of a list item, whose indent holds its number.
export type Place = { first: boolean; free: boolean; edge: number | undefined };

// Closer to the text around it than this, an indent is that text's own.
const INDENT_TOLERANCE_PT = 3;

// The attributes of a paragraph that is set apart from the Normal, or of a heading or a quote set apart from its style.
export function formatAttrs(
    chain: StyleChain,
    { type, level, quote }: Role,
    { first, free, edge }: Place,
    normal: Normal,
): Record<string, string | number | null> {
    const format = readFormat(chain);
    const base = readFormat(type === 'paragraph' && quote === 0 ? normal.chain : chain.named);
    const own = ownTextLook(type, level, normal.style, false);
    const apart = (value: number, ...drawn: (number | undefined)[]) =>
        drawn.some((other) => other !== undefined && Math.abs(value - other) < 0.05) ? undefined : value;
    const line = format.line && Math.round(format.line * 100);
    const drawnLines = [base.line ?? 1, own && own.line / SINGLE_LINE];
    const { left, right, firstLine } = format;
    const past = edge === undefined || quote > 0 ? undefined : left - edge;
    return {
        textAlign: textAlignOf(chain),
        ...readParagraphFormat({
            lineSpacing: drawnLines.some((drawn) => drawn !== undefined && Math.round(drawn * 100) === line)
                ? undefined
                : format.line,
            ...(free &&
                quote === 0 && {
                    // The page's top has no space above it.
                    spaceBefore:
                        first && format.before === 0
                            ? undefined
                            : apart(format.before, base.before, own && twipsToPt(own.before)),
                    spaceAfter: apart(format.after, base.after, own && twipsToPt(own.after)),
                }),
            ...(past !== undefined && {
                indentLeft: past > INDENT_TOLERANCE_PT ? past : undefined,
                indentRight: right > 0 ? right : undefined,
                indentFirstLine: firstLine === 0 ? undefined : firstLine,
            }),
        }),
    };
}

// The editor's unset alignment is left, which start is unless the text runs from the right.
export function textAlignOf(chain: StyleChain): 'center' | 'right' | 'justify' | null {
    const property = (name: OdfName) => chain.property('style:paragraph-properties', name);
    const align = property('fo:text-align') ?? 'start';
    if (align === 'center' || align === 'right' || align === 'justify') return align;
    const fromRight = property('style:writing-mode')?.startsWith('rl');
    return align === (fromRight ? 'start' : 'end') ? 'right' : null;
}

// The page a paragraph or a table starts, and whether it is the last on its own. A style that names a page style starts
// a page in it.
export function readBreaks(
    chain: StyleChain,
    group: 'style:paragraph-properties' | 'style:table-properties',
): { before: boolean; after: boolean } {
    return {
        before: chain.property(group, 'fo:break-before') === 'page' || !!firstStated(chain, 'style:master-page-name'),
        after: chain.property(group, 'fo:break-after') === 'page',
    };
}

// What sets a paragraph off from the ones around it: a page it starts or ends, a line under it alone, a fill, and whether
// it shares its box with a neighbor of the same look.
export type Edges = {
    breaks: { before: boolean; after: boolean };
    ruled: boolean;
    fill: string | undefined;
    joins: boolean;
};

export const readEdges = perStyle((chain: StyleChain): Edges => {
    const property = (...names: OdfName[]) => chain.property('style:paragraph-properties', ...names);
    const drawn = (side: 'left' | 'bottom') =>
        !/^(none|hidden)|^$/.test(property(`fo:border-${side}`, 'fo:border') ?? '');
    return {
        breaks: readBreaks(chain, 'style:paragraph-properties'),
        ruled: drawn('bottom') && !drawn('left'),
        fill: hexOf(property('fo:background-color')),
        joins: property('style:join-border') !== 'false',
    };
});

// An attribute of the nearest style that has it, which may state that it has none.
export function firstStated({ styles }: StyleChain, name: OdfName): string | undefined {
    for (const { element } of styles) {
        const value = odfAttr(element, name);
        if (value !== undefined) return value;
    }
    return undefined;
}

// Any other style, such as a 3-D one, is a solid line.
const BORDER_STYLES = new Map<string, BorderStyle>([
    ['dotted', 'dotted'],
    ['dashed', 'dashed'],
    ['fine-dashed', 'dashed'],
    ['dash-dot', 'dashed'],
    ['dash-dot-dot', 'dashed'],
    ['double', 'double'],
    ['double-thin', 'double'],
]);

// Word writes its half a point as 0.0069in, and it has no finer step than an eighth.
export const borderPx = (points: number) => fitBorderPx(ptToPx(Math.round(points * 8) / 8));

// The border of a cell or a frame, as the doc holds it.
export function borderOf(value: string | undefined): Border {
    const line = readBorder(value);
    if (!line) return 'none';
    return { width: borderPx(line.width), style: BORDER_STYLES.get(line.style) ?? 'solid', color: line.color };
}
