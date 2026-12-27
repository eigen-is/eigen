// The odt writer's paragraph styles: a named one for each kind of block, in the look eigen-prose.css gives its node,
// and an automatic one where a block stands where its named style doesn't fit, such as last in a list. LibreOffice's own
// names are used where it has one, so its style list shows them and the reader knows a quote or a header cell again.

import type { NormalStyle, PageSetup } from '@workspace/lib/docs/eigendoc';
import { mmToPt, twipsToPt } from '@workspace/lib/docs/eigendoc';
import {
    BODY,
    boxSide,
    cssPt,
    HEADING_LOOKS,
    LINK_LOOK,
    normalTextLook,
    QUOTE_LOOK,
    textMetrics,
    twips,
} from '../../../document/looks';
import { proseValue } from '../../../document/prose-css';
import { pt, styleNameOf } from '../../../odf/odf';
import type { TextProperties } from '../../../odf/text';
import { textPropertiesXml } from '../../../odf/text';
import { SINGLE_LINE } from '../../../ooxml/wordml';
import type { Context } from './paragraphs';

// Lengths in twips, as every look in the export is, and the line in 240ths of the font's own.
type ParagraphLook = {
    before?: number;
    after?: number;
    left?: number;
    line?: number;
    align?: 'center' | 'end';
    bar?: true;
    keepNext?: true;
    unbroken?: true;
};

type NamedStyle = {
    name: string;
    parent?: string;
    next?: string;
    outlineLevel?: number;
    look: ParagraphLook & { before: number; after: number };
    text?: TextProperties;
};

const length = (value: number) => pt(twipsToPt(value));

function paragraphPropertiesXml(look: ParagraphLook): string {
    const { before, after, left, line, align, bar, keepNext, unbroken } = look;
    const attributes = [
        left !== undefined && ` fo:margin-left="${length(left)}" fo:margin-right="0pt" fo:text-indent="0pt"`,
        before !== undefined && ` fo:margin-top="${length(before)}"`,
        after !== undefined && ` fo:margin-bottom="${length(after)}"`,
        line !== undefined && ` fo:line-height="${Math.round((line / SINGLE_LINE) * 100)}%"`,
        align !== undefined && ` fo:text-align="${align}"`,
        bar && ` fo:border-left="${borderValue(QUOTE_LOOK.border)}" fo:padding-left="${pt(QUOTE_LOOK.border.space)}"`,
        keepNext && ' fo:keep-with-next="always"',
        unbroken && ' fo:keep-together="always"',
    ].filter(Boolean);
    return `<style:paragraph-properties${attributes.join('')}/>`;
}

// A border's width is in eighths of a point.
export function borderValue({ sz, color }: { sz: number; color: string }): string {
    return `${pt(sz / 8)} solid #${color}`;
}

// How far left of its text a quoted paragraph starts, as its bar and the space beside it stand inside the margin.
export const barInset = (quotes: number) => (quotes > 0 ? QUOTE_LOOK.indent : 0);

// The style a paragraph, or a heading of the level, takes where it stands.
function namedStyle(context: Context, level: number | undefined): NamedStyle {
    const { quotes, cell } = context;
    if (quotes > 0) return quoteStyle(quotes, level, context.pkg.normal);
    if (level !== undefined) return headingStyle(level, context.pkg.normal);
    return cell ? { name: cell, parent: 'Standard', look: { before: 0, after: 0 } } : standardStyle(context.pkg.normal);
}

function standardStyle(normal: NormalStyle): NamedStyle {
    const { sizePt, before, after, line } = normalTextLook(normal);
    return {
        name: 'Standard',
        look: { before, after, line },
        text: { font: normal.font, sizePt, color: normal.color, bold: false, italic: false },
    };
}

function headingStyle(level: number, normal: NormalStyle): NamedStyle {
    const { sizePt, before, after, line, tracking } = textMetrics(`.eigen-prose h${level}`, normal.size);
    const { color, italic } = HEADING_LOOKS[level - 1] ?? {};
    return {
        name: `Heading ${level}`,
        parent: 'Standard',
        next: 'Standard',
        outlineLevel: level,
        look: { before, after, line, keepNext: true, unbroken: true },
        text: {
            sizePt,
            letterSpacingPt: tracking === undefined ? undefined : twipsToPt(tracking),
            color: color && `#${color}`,
            italic,
        },
    };
}

const QUOTE_AFTER = twips(cssPt(boxSide(proseValue('.eigen-prose blockquote p', 'margin'), 'bottom'), BODY.sizePt));

// OpenDocument has no quote around a heading or another quote, so a deeper one and a heading in one have styles of
// their own, which the reader knows by name.
function quoteStyle(depth: number, level: number | undefined, normal: NormalStyle): NamedStyle {
    const name = `Quotations${depth > 1 ? ` ${depth}` : ''}`;
    const bar = { left: (depth - 1) * QUOTE_LOOK.indent, bar: true } as const;
    const text = { color: `#${QUOTE_LOOK.color}`, italic: QUOTE_LOOK.italic };
    if (level === undefined) return { name, parent: 'Standard', look: { before: 0, after: QUOTE_AFTER, ...bar }, text };
    const heading = headingStyle(level, normal);
    return {
        ...heading,
        name: `${name} ${heading.name}`,
        parent: heading.name,
        look: { ...heading.look, ...bar },
        // A heading with a color of its own keeps it, as in the editor.
        text: { ...text, color: heading.text?.color ?? text.color },
    };
}

// The name of the style a paragraph takes, or a heading of the level, with what its own place or content changes.
export function paragraphStyle(
    context: Context,
    level: number | undefined,
    own: Pick<ParagraphLook, 'line' | 'align'> = {},
): string {
    const { quotes, closing, after, list, indent, pkg } = context;
    const named = namedStyle(context, level);
    if (quotes > 1 || (quotes > 0 && level !== undefined)) pkg.quoteStyles.set(named.name, namedStyleXml(named));
    // A heading keeps its own space in a list item, but takes none above where it opens its flow.
    const before = level === undefined ? after === undefined : !context.first;
    const below = Math.max((level === undefined ? after : undefined) ?? named.look.after, closing);
    const look: ParagraphLook = {
        // LibreOffice takes the one a style leaves out for none, not for its parent's.
        ...(((!before && named.look.before !== 0) || below !== named.look.after) && {
            before: before ? named.look.before : 0,
            after: below,
        }),
        // In a list the level places the text, but for a quote in it.
        ...(list && indent !== list.text && { left: indent - barInset(quotes) }),
        ...own,
    };
    const properties = paragraphPropertiesXml(look);
    const parent = styleNameOf(named.name);
    if (properties === paragraphPropertiesXml({})) return parent;
    return pkg.automatic.use(
        'P',
        (name) =>
            `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${parent}">${properties}</style:style>`,
    );
}

function namedStyleXml({ name, parent, next, outlineLevel, look, text }: NamedStyle): string {
    const attributes = [
        ` style:name="${styleNameOf(name)}" style:display-name="${name}" style:family="paragraph" style:class="text"`,
        parent && ` style:parent-style-name="${styleNameOf(parent)}"`,
        next && ` style:next-style-name="${styleNameOf(next)}"`,
        outlineLevel && ` style:default-outline-level="${outlineLevel}"`,
    ].filter(Boolean);
    return `<style:style${attributes.join('')}>${paragraphPropertiesXml(look)}${textPropertiesXml(text ?? {})}</style:style>`;
}

// `quoteStyles` are the styles the walk needed beyond these.
export function commonStylesXml(normal: NormalStyle, quoteStyles: ReadonlyMap<string, string>): string {
    const cell = { parent: 'Standard', look: { before: 0, after: 0 } };
    const named: NamedStyle[] = [
        standardStyle(normal),
        ...HEADING_LOOKS.map((_look, index) => headingStyle(index + 1, normal)),
        quoteStyle(1, undefined, normal),
        { ...cell, name: 'Table Contents' },
        { ...cell, name: 'Table Heading' },
    ];
    const link = textPropertiesXml({ color: `#${LINK_LOOK.color}`, underline: LINK_LOOK.underline });
    return [
        PARAGRAPH_DEFAULTS,
        ...named.map(namedStyleXml),
        ...quoteStyles.values(),
        ...[LINK_STYLE, VISITED_LINK_STYLE].map(
            (name) =>
                `<style:style style:name="${styleNameOf(name)}" style:display-name="${name}" style:family="text">${link}</style:style>`,
        ),
        // Every picture's style has this parent, or LibreOffice takes a default of its own for what the style leaves out.
        '<style:style style:name="Graphics" style:family="graphic"/>',
    ].join('');
}

// No line of a paragraph stands alone on a page, and a tab goes as far as in the docx.
const PARAGRAPH_DEFAULTS = `<style:default-style style:family="paragraph"><style:paragraph-properties fo:orphans="2" fo:widows="2" style:tab-stop-distance="36pt"/></style:default-style>`;

export const LINK_STYLE = 'Internet link';
export const VISITED_LINK_STYLE = 'Visited Internet Link';

export function pageLayoutXml({ width, height, margin }: PageSetup): string {
    const mm = (value: number) => pt(mmToPt(value));
    const sides = `fo:margin-top="${mm(margin.top)}" fo:margin-right="${mm(margin.right)}" fo:margin-bottom="${mm(margin.bottom)}" fo:margin-left="${mm(margin.left)}"`;
    const properties = `<style:page-layout-properties fo:page-width="${mm(width)}" fo:page-height="${mm(height)}" ${sides}/>`;
    return `<office:automatic-styles><style:page-layout style:name="Page">${properties}</style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles>`;
}
