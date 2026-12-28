// The paragraphs of an odp's text box or shape as the text of one element: its HTML and its typography. A run takes what
// it leaves unsaid from its paragraph, then from the shape, and in an outline from the master's style for its level. It
// leaves out what the pptx reader does: a run's own size, color, font and spacing, and a paragraph's size and indents.
// Eigen has no capitals of a style's making, so text shown in them is written in them.

import { readableTextColor } from '@workspace/lib/constants/colors';
import { LIGHT_EDITOR_HREF } from '@workspace/lib/html';
import type { TextAlign, Textual, VerticalAlign } from '@workspace/lib/vector';
import { SLIDES_STYLE_DEFAULTS } from '@workspace/lib/vector';
import type { XmlElement } from '../../../core/xml';
import type { Lost } from '../../../document/transform/protocol';
import type { OdfName } from '../../../odf/odf';
import { odfAttr, odfElements, odfName, readColor, readLength } from '../../../odf/odf';
import type { OdfStyles, StyleChain } from '../../../odf/styles';
import type { TextProperties } from '../../../odf/text';
import { AUTO_COLOR, readText, readTextProperties, textAlignOf } from '../../../odf/text';
import type { ListTag, RunStyle } from '../text';
import { SINGLE_LINE_HEIGHT, textBody } from '../text';
import type { DeckWalk } from './package';

export type TextSource = {
    // The text box, or the shape that holds its text by itself.
    holder: XmlElement;
    styles: OdfStyles;
    // The shape's graphic or presentation style, and the paragraph style it names for its text.
    chain: StyleChain;
    paragraphStyle: string | undefined;
    // The color behind the text, which LibreOffice's automatic one is black or white by.
    ground: string;
    // What a field shows on this slide, whatever the file says it does.
    fields: ReadonlyMap<string, string>;
};

// LibreOffice's size and side inset where no style states one.
const DEFAULT_SIZE_PT = 18;
const DEFAULT_SIDE_INSET_PT = 7.1;

// A list nested deeper is of the last.
const MAX_LEVELS = 10;

const BOX_ALIGNS: ReadonlyMap<string, TextAlign> = new Map([
    ['left', 'left'],
    ['center', 'center'],
    ['right', 'right'],
]);
const VERTICAL_ALIGNS: ReadonlyMap<string, VerticalAlign> = new Map([
    ['middle', 'center'],
    ['bottom', 'bottom'],
]);

type Lookup = Pick<StyleChain, 'property'>;

// The element's text, and its words as one line, for a title. Undefined when it shows no text. A caller that keeps only
// the HTML, such as the speaker notes', asks for every mark in it.
export function richTextOf(
    source: TextSource,
    deck: Pick<DeckWalk, 'scale' | 'slideWidth'>,
    lost: Lost,
    marksInHtml = false,
): { text: Textual; line: string } | undefined {
    const { holder, styles, chain, fields } = source;
    const outline = outlineStyles(chain);
    const boxStyle = styles.chain('paragraph', source.paragraphStyle);
    const text = textBody();
    let line = '';
    // What the first paragraph with text takes its alignment and line height from.
    let first: Lookup[] | undefined;

    const readParagraph = (paragraph: XmlElement, list: ListTag | undefined, level: number) => {
        const own = styles.chain('paragraph', odfAttr(paragraph, 'text:style-name'));
        const inherited: Lookup[] = [
            own,
            boxStyle,
            ...(outline ? [chain.direct, styles.chain('presentation', `${outline}${level + 1}`)] : [chain]),
        ];
        let base: TextProperties = {};
        for (const link of inherited) base = { ...readTextProperties(link), ...base };
        text.paragraph(list, level);
        for (const piece of readText(paragraph, styles, 'collapsed', fields)) {
            if (piece.kind === 'break') {
                text.lineBreak();
                line += ' ';
            }
            if (piece.kind !== 'text') continue;
            const value = piece.text.replace(/\t/g, ' ');
            const href = piece.link?.href;
            const link = href && LIGHT_EDITOR_HREF.test(href) ? href : undefined;
            const properties = { ...base, ...piece.properties };
            if (properties.caps === 'small') lost('text-simplified');
            const style = runStyle(properties, source, deck.scale);
            // The canvas underlines every link by itself.
            text.run(
                properties.caps === 'all' ? value.toUpperCase() : value,
                link ? { ...style, underline: false } : style,
                link,
            );
            line += value;
            first ??= inherited;
        }
        line += ' ';
    };
    // `depth` lists stand around the blocks, of the innermost's style.
    const readBlocks = (blocks: XmlElement[], depth: number, list: ListTag | undefined, listStyle?: string) => {
        for (const block of blocks) {
            const name = odfName(block);
            if (name === 'text:p' || name === 'text:h') {
                readParagraph(block, list, Math.max(0, depth - 1));
                continue;
            }
            if (name !== 'text:list') continue;
            const level = Math.min(depth + 1, MAX_LEVELS);
            const style = odfAttr(block, 'text:style-name') ?? listStyle;
            const tag = listTag(styles.listLevel(style, level) ?? chain.listLevel(level));
            for (const item of odfElements(block)) {
                // The first paragraph of an item draws its marker, and a header has none.
                const [first, ...rest] = odfElements(item);
                if (first) readBlocks([first], level, odfName(item) === 'text:list-item' ? tag : undefined, style);
                readBlocks(rest, level, undefined, style);
            }
        }
    };
    readBlocks(odfElements(holder), 0, undefined);
    const read = text.read(deck.slideWidth, marksInHtml);
    if (!read) return undefined;
    const { mixed, ...bodyText } = read;
    if (mixed) lost('text-simplified');

    const paragraph: Lookup = {
        property: (group, ...names) =>
            first?.map((link) => link.property(group, ...names)).find((value) => value !== undefined),
    };
    const graphic = (...names: OdfName[]) => chain.property('style:graphic-properties', ...names);
    // LibreOffice sets text that names no side of its own by where its box puts it.
    const named = !['start', 'left', undefined].includes(
        paragraph.property('style:paragraph-properties', 'fo:text-align'),
    );
    const boxed = named ? undefined : BOX_ALIGNS.get(graphic('draw:textarea-horizontal-align') ?? '');
    const inset = (side: 'left' | 'right') => {
        const value = readLength(graphic(`fo:padding-${side}`, 'fo:padding'));
        return value !== undefined && value >= 0 ? value : DEFAULT_SIDE_INSET_PT;
    };
    return {
        text: {
            ...bodyText,
            textAlign: boxed ?? textAlignOf(paragraph) ?? 'left',
            verticalAlign: VERTICAL_ALIGNS.get(graphic('draw:textarea-vertical-align') ?? '') ?? 'top',
            lineHeight: lineHeight(
                paragraph.property('style:paragraph-properties', 'fo:line-height'),
                deck.scale / bodyText.fontSize,
            ),
            padding: ((inset('left') + inset('right')) / 2) * deck.scale,
        },
        line: line.replace(/\s+/g, ' ').trim(),
    };
}

// `perPoint` is how many times the text's size a point is.
function lineHeight(value: string | undefined, perPoint: number): number {
    const points = readLength(value);
    if (points !== undefined && points > 0) return points * perPoint;
    const percent = Number(value?.match(/^(\d+(?:\.\d+)?)%$/)?.[1]);
    return SINGLE_LINE_HEIGHT * (percent > 0 ? percent / 100 : 1);
}

function runStyle(properties: TextProperties, { styles, ground }: TextSource, scale: number): RunStyle {
    const { font, sizePt = DEFAULT_SIZE_PT, color = AUTO_COLOR, opacity, letterSpacingPt = 0 } = properties;
    // Text nobody can see is worse than a color that differs.
    const shown = color === AUTO_COLOR ? undefined : readColor(color, opacity || 1);
    return {
        fontFamily: (font && styles.bundledFont(font)) ?? SLIDES_STYLE_DEFAULTS.fontFamily,
        size: sizePt * scale,
        color: shown ?? automaticColor(ground),
        letterSpacing: letterSpacingPt * scale,
        bold: properties.bold ?? false,
        italic: properties.italic ?? false,
        underline: properties.underline ?? false,
        strike: properties.strike ?? false,
    };
}

// The color LibreOffice gives text that states none of its own.
export function automaticColor(ground: string): string {
    return readableTextColor(ground) === '#000' ? '#000000' : '#ffffff';
}

// The name of a master's outline styles without the level it ends in, for a shape that builds on them.
function outlineStyles(chain: StyleChain): string | undefined {
    for (const { element } of chain.styles) {
        const name = odfAttr(element, 'style:name') ?? '';
        if (/^-outline\d$/.test(name.slice(-9))) return name.slice(0, -1);
    }
    return undefined;
}

// A level with no number format draws nothing before its items, so they are no list, and one the file doesn't define
// draws a bullet.
function listTag(level: XmlElement | undefined): ListTag | undefined {
    if (!level || odfName(level) !== 'text:list-level-style-number') return 'ul';
    return odfAttr(level, 'style:num-format') ? 'ol' : undefined;
}

// The fields that show something of the slide they are on.
const SLIDE_FIELDS = new Set(['text:page-number', 'presentation:footer', 'presentation:date-time']);

export function hasSlideField(element: XmlElement): boolean {
    return odfElements(element).some((child) => SLIDE_FIELDS.has(odfName(child) ?? '') || hasSlideField(child));
}
