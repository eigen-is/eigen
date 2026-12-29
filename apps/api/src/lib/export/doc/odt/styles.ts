// The odt writer's paragraph styles: a named one for each kind of block, in the look eigen-prose.css gives its node,
// and an automatic one where a block stands where its named style doesn't fit, such as last in a list. LibreOffice's own
// names are used where it has one, so its style list shows them and the reader knows a quote or a header cell again.

import type { JSONContent } from '@tiptap/core';
import type { Border, NormalStyle, TitleType } from '@workspace/lib/docs/eigendoc';
import { pxToPt, readTocLevelStyle, twipsToPt } from '@workspace/lib/docs/eigendoc';
import { codeBlockStyleName } from '../../../document/code-block';
import {
    CAPTION_LOOK,
    CODE_BLOCK_LOOK,
    CODE_LOOK,
    cssPt,
    HEADING_LOOKS,
    INNER_MARGINS,
    LINK_LOOK,
    nodeLook,
    normalTextLook,
    noteTextLook,
    OWN_STYLES,
    QUOTE_LOOK,
    quoteStyleName,
    RULE_LOOK,
    SINGLE_LINE,
    TASK_DONE_LOOK,
    TITLE_SELECTORS,
    TOC_ENTRY_LOOKS,
    textMetrics,
    twips,
} from '../../../document/looks';
import { proseValue } from '../../../document/prose-css';
import { strokeResourcesXml } from '../../../odf/drawing';
import { pt, styleNameOf } from '../../../odf/odf';
import type { TextProperties } from '../../../odf/text';
import { textPropertiesXml } from '../../../odf/text';
import type { Context } from './package';

// Lengths in twips, as every look in the export is, and the line in 240ths of the font's own.
type ParagraphLook = {
    before?: number;
    after?: number;
    left?: number;
    right?: number;
    firstLine?: number;
    line?: number;
    align?: 'start' | 'center' | 'end' | 'justify';
    bar?: true;
    // The box of a code block, the line of a rule.
    box?: true;
    rule?: true;
    breakBefore?: true;
    keepNext?: true;
    unbroken?: true;
    // Its position counts from the start of the column.
    rightTab?: { position: number; leader: 'dot' | 'none' };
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
    const { before, after, left, right = 0, firstLine = 0, line, align, bar, box, rule, rightTab } = look;
    const attributes = [
        // LibreOffice takes one of the three that a style leaves out for none, not for its parent's.
        left !== undefined &&
            ` fo:margin-left="${length(left)}" fo:margin-right="${length(right)}" fo:text-indent="${length(firstLine)}"`,
        before !== undefined && ` fo:margin-top="${length(before)}"`,
        after !== undefined && ` fo:margin-bottom="${length(after)}"`,
        line !== undefined && ` fo:line-height="${Math.round((line / SINGLE_LINE) * 100)}%"`,
        align !== undefined && ` fo:text-align="${align}"`,
        bar && ` fo:border-left="${borderOf(QUOTE_LOOK.border)}" fo:padding-left="${pt(QUOTE_LOOK.border.space)}"`,
        box && CODE_BOX,
        rule && ` fo:border-bottom="${borderOf(RULE_LOOK.border)}"`,
        look.breakBefore && ' fo:break-before="page"',
        look.keepNext && ' fo:keep-with-next="always"',
        look.unbroken && ' fo:keep-together="always"',
    ].filter(Boolean);
    const leader = rightTab?.leader === 'dot' ? ' style:leader-style="dotted" style:leader-text="."' : '';
    const tabs = rightTab
        ? `<style:tab-stops><style:tab-stop style:position="${length(rightTab.position)}" style:type="right"${leader}/></style:tab-stops>`
        : '';
    return `<style:paragraph-properties${attributes.join('')}>${tabs}</style:paragraph-properties>`;
}

// A border's width is in eighths of a point.
export function borderOf({ sz, color }: { sz: number; color: string }): string {
    return `${pt(sz / 8)} solid #${color}`;
}

// One of a cell or a text box, whose width is in px.
export function pxBorder({ width, style, color }: Exclude<Border, 'none'>): string {
    return `${pt(pxToPt(width))} ${style} ${color}`;
}

const CODE_BOX = [
    ` fo:background-color="#${CODE_BLOCK_LOOK.fill}"`,
    ...Object.entries(CODE_BLOCK_LOOK.borders).map(
        ([side, border]) => ` fo:border-${side}="${borderOf(border)}" fo:padding-${side}="${pt(border.space)}"`,
    ),
].join('');

// The kind of textblock a style is for. The level is a heading's or an entry's and the language a code block's.
export type Kind = {
    type: 'paragraph' | 'heading' | TitleType | 'codeBlock' | 'horizontalRule' | 'caption' | 'spacer' | 'tocEntry';
    level: number;
    language?: string;
};

export const PARAGRAPH: Kind = { type: 'paragraph', level: 0 };
const CODE_BLOCK: Kind = { type: 'codeBlock', level: 0 };
export const HORIZONTAL_RULE: Kind = { type: 'horizontalRule', level: 0 };
export const CAPTION: Kind = { type: 'caption', level: 0 };
// Stands between two boxes that touch, which programs draw as one.
export const SPACER: Kind = { type: 'spacer', level: 0 };

// The style a textblock takes where it stands.
function namedStyle({ quotes, cell, done, note, pkg: { normal, outline } }: Context, kind: Kind): NamedStyle {
    if (kind.type === 'tocEntry') return tocEntryStyle(kind.level, outline.first?.attrs);
    if (quotes > 0) return quoteStyle(quotes, kind, normal);
    const own = ownStyle(kind, normal);
    if (own) return own;
    if (note) return noteStyle(normal);
    if (done) return doneStyle(normal);
    return cell ? { name: cell, parent: 'Standard', look: { before: 0, after: 0 } } : standardStyle(normal);
}

function doneStyle(normal: NormalStyle): NamedStyle {
    const { strike, color } = TASK_DONE_LOOK;
    return {
        name: OWN_STYLES.taskDone,
        parent: 'Standard',
        look: standardStyle(normal).look,
        text: { strike, color: `#${color}` },
    };
}

// LibreOffice's own names, so the first table of contents' look is every one's, as in Word.
function tocEntryStyle(level: number, attrs: JSONContent['attrs'] = {}): NamedStyle {
    const { after, left } = TOC_ENTRY_LOOKS[level - 1] ?? { after: 0 };
    const { font, size, bold, italic } = readTocLevelStyle(attrs[`level${level}`]) ?? {};
    return {
        name: `Contents ${level}`,
        parent: 'Standard',
        look: { before: 0, after, ...(left && { left }) },
        // Off is what the text around it is.
        text: { font, sizePt: size, bold: bold || undefined, italic: italic || undefined },
    };
}

export function tocStyleName(level: number, context: Context): string {
    const named = namedStyle(context, { type: 'tocEntry', level });
    context.pkg.ownStyles.set(named.name, namedStyleXml(named));
    return styleNameOf(named.name);
}

// LibreOffice's own name.
function noteStyle(normal: NormalStyle): NamedStyle {
    const { sizePt, before, after, line } = noteTextLook(normal);
    return { name: 'Footnote', parent: 'Standard', look: { before, after, line }, text: { sizePt } };
}

// The style of every kind but a plain paragraph.
function ownStyle(kind: Kind, normal: NormalStyle): NamedStyle | undefined {
    if (kind.type === 'codeBlock') return codeStyle(kind.language);
    if (kind.type === 'spacer') return SPACER_STYLE;
    if (kind.type === 'caption') return CAPTION_STYLE;
    return kind.type === 'horizontalRule' ? RULE_STYLE : displayStyle(kind, normal);
}

function codeStyle(language: string | undefined): NamedStyle {
    const { indent, before, after, line, sizePt, color } = CODE_BLOCK_LOOK;
    return {
        name: language === undefined ? OWN_STYLES.codeBlock : codeBlockStyleName(language),
        parent: language === undefined ? 'Standard' : OWN_STYLES.codeBlock,
        look: { before, after, left: indent, right: indent, line, box: true },
        text: { font: CODE_LOOK.font, sizePt, color: `#${color}` },
    };
}

// A paragraph that holds no text of its own is still a line of it, so that one is as low as it can be.
const HAIRLINE: TextProperties = { sizePt: 1 };

// LibreOffice's name for one, which its menu inserts.
const RULE_STYLE: NamedStyle = {
    name: 'Horizontal Line',
    parent: 'Standard',
    next: 'Standard',
    look: { before: RULE_LOOK.before, after: RULE_LOOK.after, line: SINGLE_LINE, rule: true },
    text: HAIRLINE,
};

const SPACER_STYLE: NamedStyle = {
    name: OWN_STYLES.spacer,
    parent: 'Standard',
    look: { before: 0, after: 0, line: SINGLE_LINE },
    text: HAIRLINE,
};

// The figure around it has the space below it.
const CAPTION_STYLE: NamedStyle = {
    name: 'Caption',
    parent: 'Standard',
    look: { before: twips(cssPt(proseValue('.eigen-prose figcaption', 'margin-top'), CAPTION_LOOK.sizePt)), after: 0 },
    text: { sizePt: CAPTION_LOOK.sizePt, color: `#${CAPTION_LOOK.color}` },
};

function standardStyle(normal: NormalStyle): NamedStyle {
    const { sizePt, before, after, line } = normalTextLook(normal);
    return {
        name: 'Standard',
        look: { before, after, line },
        text: { font: normal.font, sizePt, color: normal.color, bold: false, italic: false },
    };
}

const DISPLAY_NAMES = { title: 'Title', subtitle: 'Subtitle' };

// A heading's or a title's style, in LibreOffice's name for it. None for any other kind.
function displayStyle({ type, level }: Kind, normal: NormalStyle): NamedStyle | undefined {
    if (type !== 'heading' && type !== 'title' && type !== 'subtitle') return undefined;
    const isHeading = type === 'heading';
    const { sizePt, before, after, line, tracking } = textMetrics(
        isHeading ? `.eigen-prose h${level}` : TITLE_SELECTORS[type],
        normal.size,
    );
    const { color, italic } = nodeLook(type, level);
    return {
        name: isHeading ? `Heading ${level}` : DISPLAY_NAMES[type],
        parent: 'Standard',
        next: 'Standard',
        outlineLevel: isHeading ? level : undefined,
        look: { before, after, line, keepNext: true, unbroken: true },
        text: {
            sizePt,
            letterSpacingPt: tracking === undefined ? undefined : twipsToPt(tracking),
            color: color && `#${color}`,
            italic,
        },
    };
}

// OpenDocument has no quote around a heading or another quote, so a deeper one and any other block in one have styles of
// their own, which the reader knows by name. Code keeps its box there, and a rule its line, without the bar, and a
// spacer shows nothing.
function quoteStyle(depth: number, kind: Kind, normal: NormalStyle): NamedStyle {
    const bar = { left: depth * QUOTE_LOOK.indent, bar: true } as const;
    const text = { color: `#${QUOTE_LOOK.color}`, italic: QUOTE_LOOK.italic };
    const own = ownStyle(kind, normal);
    const name = quoteStyleName(depth, own?.name);
    if (!own) return { name, parent: 'Standard', look: { before: 0, after: INNER_MARGINS.blockquote, ...bar }, text };
    const { box, rule, left = 0, right } = own.look;
    return {
        ...own,
        name,
        // A code style of a language is written only where a block outside a quote has it.
        parent: kind.language === undefined ? own.name : own.parent,
        look: { ...own.look, ...(box || rule || kind.type === 'spacer' ? { left: bar.left + left, right } : bar) },
        // One with a color of its own keeps it, as in the editor.
        text: { ...own.text, ...text, color: own.text?.color ?? text.color },
    };
}

// OpenDocument has no page break of its own, only a block that starts a page. So a break waits in the package for the
// next block's style, which is the first one asked for after it.
export function takePageBreak(pkg: Context['pkg']): true | undefined {
    const waits = pkg.pageBreak;
    pkg.pageBreak = false;
    return waits || undefined;
}

// What a textblock sets apart from its style. The indents count from the text of what holds it.
export type OwnFormat = Pick<
    ParagraphLook,
    'before' | 'after' | 'left' | 'right' | 'firstLine' | 'line' | 'align' | 'rightTab'
>;

// What the text of a textblock draws in where its marks say nothing.
export type Face = { font: string; bold: boolean; italic: boolean };

export function faceOf(context: Context, kind: Kind): Face {
    const { font = context.pkg.normal.font, bold = false, italic = false } = namedStyle(context, kind).text ?? {};
    return { font, bold, italic };
}

// The space around a textblock where it stands, without what its container keeps below its last block.
export function spacingOf(
    context: Context,
    kind: Kind,
    own: Pick<OwnFormat, 'before' | 'after'>,
): { before: number; after: number } {
    const { look } = namedStyle(context, kind);
    const plain = kind.type === 'paragraph';
    // A heading keeps its own space in a list item, but takes none above where it opens its flow.
    const opens = plain ? context.after !== undefined : kind.type === 'heading' && context.firstInFlow;
    return {
        before: own.before ?? (opens ? 0 : look.before),
        after: own.after ?? (plain ? context.after : undefined) ?? look.after,
    };
}

// The name of the style a textblock takes, with what its own place, format or content changes.
export function paragraphStyle(context: Context, kind: Kind, own: OwnFormat = {}): string {
    const { quotes, closing, ends, list, indent, pkg } = context;
    const named = namedStyle(context, kind);
    if (quotes > 1 || (quotes > 0 && kind.type !== 'paragraph') || kind.language)
        pkg.ownStyles.set(named.name, namedStyleXml(named));
    const { before, after } = spacingOf(context, kind, own);
    const below = ends ? 0 : Math.max(after, closing);
    const { left, right, firstLine, line, align = context.align, rightTab } = own;
    const indented = left !== undefined || right !== undefined || firstLine !== undefined;
    const look: ParagraphLook = {
        // LibreOffice takes the one a style leaves out for none, not for its parent's.
        ...((before !== named.look.before || below !== named.look.after) && { before, after: below }),
        // In a list the level places the text, but for a quote in it.
        ...((indented || (list && indent !== list.text)) && { left: indent + (left ?? 0), right, firstLine }),
        ...(line !== undefined && line !== named.look.line && { line }),
        align,
        breakBefore: takePageBreak(pkg),
        rightTab,
    };
    const properties = paragraphPropertiesXml(look);
    const parent = styleNameOf(named.name);
    if (!list && properties === paragraphPropertiesXml({})) return parent;
    // LibreOffice needs no list here, but AbiWord indents an item only by the one its style names.
    const inList = list ? ` style:list-style-name="${list.style}"` : '';
    return pkg.automatic.use(
        'P',
        (name) =>
            `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${parent}"${inList}>${properties}</style:style>`,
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

const OWN_KINDS: Kind[] = [
    CODE_BLOCK,
    HORIZONTAL_RULE,
    CAPTION,
    SPACER,
    { type: 'title', level: 0 },
    { type: 'subtitle', level: 0 },
    ...HEADING_LOOKS.map((_look, index): Kind => ({ type: 'heading', level: index + 1 })),
];

// `ownStyles` are the styles the walk needed beyond these.
export function commonStylesXml(normal: NormalStyle, ownStyles: ReadonlyMap<string, string>): string {
    const cell = { parent: 'Standard', look: { before: 0, after: 0 } };
    const named: NamedStyle[] = [
        standardStyle(normal),
        ...OWN_KINDS.flatMap((kind) => ownStyle(kind, normal) ?? []),
        doneStyle(normal),
        noteStyle(normal),
        quoteStyle(1, PARAGRAPH, normal),
        { ...cell, name: 'Table Contents' },
        { ...cell, name: 'Table Heading' },
        { ...cell, name: 'Frame contents' },
    ];
    const code = textPropertiesXml({
        font: CODE_LOOK.font,
        sizePt: CODE_LOOK.sizePt,
        color: `#${CODE_LOOK.color}`,
        background: `#${CODE_LOOK.shading}`,
    });
    const raised = textPropertiesXml({ position: 'superscript' });
    const link = textPropertiesXml({ color: `#${LINK_LOOK.color}`, underline: LINK_LOOK.underline });
    return [
        PARAGRAPH_DEFAULTS,
        NOTES_CONFIGURATION,
        strokeResourcesXml(),
        ...named.map(namedStyleXml),
        ...ownStyles.values(),
        ...Object.entries({
            [CODE_STYLE]: code,
            [LINK_STYLE]: link,
            [VISITED_LINK_STYLE]: link,
            [NOTE_NUMBER_STYLE]: raised,
            [TOC_LINK_STYLE]: '',
        }).map(
            ([name, look]) =>
                `<style:style style:name="${styleNameOf(name)}" style:display-name="${name}" style:family="text">${look}</style:style>`,
        ),
        // Every picture's style has the first as its parent and every square box's the second, or LibreOffice takes a
        // default of its own for what the style leaves out.
        '<style:style style:name="Graphics" style:family="graphic"/>',
        // Its middle stands at the middle of the text.
        `<style:style style:name="${FORMULA_STYLE}" style:family="graphic"><style:graphic-properties text:anchor-type="as-char" style:vertical-pos="middle" style:vertical-rel="text"/></style:style>`,
        `<style:style style:name="${styleNameOf(BOX_STYLE)}" style:display-name="${BOX_STYLE}" style:family="graphic"><style:graphic-properties draw:stroke="none" draw:fill="none" fo:border="none" fo:padding="0pt"/></style:style>`,
    ].join('');
}

// LibreOffice's own name.
export const FORMULA_STYLE = 'Formula';
// The parent of a square text box and of a frame around a picture and its caption.
export const BOX_STYLE = 'Text Box';

// No line of a paragraph stands alone on a page, and a tab goes as far as in the docx.
const PARAGRAPH_DEFAULTS = `<style:default-style style:family="paragraph"><style:paragraph-properties fo:orphans="2" fo:widows="2" style:tab-stop-distance="36pt"/></style:default-style>`;

// LibreOffice's own name.
const NOTE_NUMBER_STYLE = 'Footnote anchor';

// The number is raised in the text and at the note, where a space follows it.
const NOTES_CONFIGURATION = `<text:notes-configuration text:note-class="footnote" text:citation-style-name="${styleNameOf(NOTE_NUMBER_STYLE)}" text:citation-body-style-name="${styleNameOf(NOTE_NUMBER_STYLE)}" text:default-style-name="Footnote" style:num-format="1" style:num-suffix=" " text:start-value="0" text:footnotes-position="page" text:start-numbering-at="document"/>`;

export const CODE_STYLE = 'Source Text';
// A link that draws as the text around it.
export const TOC_LINK_STYLE = 'Index Link';
export const LINK_STYLE = 'Internet link';
export const VISITED_LINK_STYLE = 'Visited Internet Link';
