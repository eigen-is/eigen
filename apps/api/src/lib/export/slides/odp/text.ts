// An element's paragraphs and runs as OpenDocument text, laid out as the canvas's text stylesheet lays them out: its
// lists, quotes, links and marks, with sizes and spacing in points. A paragraph in a list has the level's indent as its
// own margin, because PowerPoint takes no indent from a level. The marker hangs before it twice: by the level for
// LibreOffice, and by a parent style's first line for PowerPoint.

import { escapeXml } from '@workspace/lib/xml';
import { colorAndOpacity, pt } from '../../../odf/odf';
import { textPropertiesXml, textXml } from '../../../odf/text';
import type { Marks, Paragraph, TextBox } from '../text';
import {
    LIST_INDENT_EM,
    MARKER_EM,
    NO_MARKS,
    PARAGRAPH_GAP_EM,
    QUOTE_BAR_PX,
    QUOTE_INDENT_EM,
    QUOTE_OPACITY,
} from '../text';
import type { Deck } from './package';

// `box` is what the drawing's graphic style says of the text, and `grows` whether the drawing grows to it.
export type TextBody = { xml: string; box: string; grows: boolean };

// A list style defines ten levels; a list nested deeper indents no further.
const LEVELS = 10;

const ALIGNS: Record<TextBox['textAlign'], string> = {
    left: 'start',
    center: 'center',
    right: 'end',
    justify: 'justify',
};
const VERTICAL_ALIGNS: Record<TextBox['verticalAlign'], string> = { top: 'top', center: 'middle', bottom: 'bottom' };

export function textBody(paragraphs: Paragraph[], box: TextBox, deck: Deck): TextBody {
    deck.fonts.add(box.fontFamily);
    let xml = '';
    // The kind of each list that is open.
    const open: ('bullet' | 'number')[] = [];
    const close = () => {
        open.pop();
        xml += '</text:list-item></text:list>';
    };
    for (const paragraph of paragraphs) {
        const { depth, marker } = paragraph;
        while (open.length > depth) close();
        if (marker && open.length === depth) {
            if (open.at(-1) === marker) xml += '</text:list-item><text:list-item>';
            else close();
        }
        while (open.length < depth) {
            const kind = marker ?? 'bullet';
            open.push(kind);
            xml += `<text:list text:style-name="${listStyle(kind, box, deck)}"><text:list-item>`;
        }
        xml += paragraphXml(paragraph, box, deck);
    }
    while (open.length > 0) close();
    const inset = pt(box.inset * deck.scale);
    return {
        xml,
        box: `${['top', 'right', 'bottom', 'left'].map((side) => ` fo:padding-${side}="${inset}"`).join('')} fo:wrap-option="${box.wrap ? 'wrap' : 'no-wrap'}" draw:textarea-horizontal-align="${box.wrap ? 'justify' : 'center'}" draw:textarea-vertical-align="${VERTICAL_ALIGNS[box.verticalAlign]}" draw:auto-grow-width="false"`,
        grows: box.autoFit,
    };
}

function paragraphXml(paragraph: Paragraph, box: TextBox, deck: Deck): string {
    const { scale } = deck;
    const size = box.fontSize * scale;
    const opacity = box.opacity * QUOTE_OPACITY ** paragraph.quotes;
    const quoted = paragraph.quotes * (QUOTE_INDENT_EM * size + QUOTE_BAR_PX * scale);
    const indent = quoted + Math.min(paragraph.depth, LEVELS) * LIST_INDENT_EM * size;
    const above = paragraph.spaceBefore ? PARAGRAPH_GAP_EM * size : 0;
    const { marker } = paragraph;
    // LibreOffice adds a first line the paragraph states itself to the level's, but not one it inherits.
    const hang =
        marker &&
        deck.common.use(
            'Hang',
            (name) =>
                `<style:style style:name="${name}" style:family="paragraph"><style:paragraph-properties fo:text-indent="${pt(-MARKER_EM[marker] * size)}"/></style:style>`,
        );
    // An exact pitch, as CSS sets it, because what a reader takes as a single line varies.
    const properties = [
        ` fo:margin-left="${pt(indent)}" fo:margin-right="0pt" fo:margin-top="${pt(above)}" fo:margin-bottom="0pt"${hang ? '' : ' fo:text-indent="0pt"'}`,
        ` fo:line-height="${pt(box.lineHeight * size)}" fo:text-align="${ALIGNS[box.textAlign]}" style:writing-mode="lr-tb"`,
    ].join('');
    // An empty line is as high as the paragraph's own text.
    const style = deck.automatic.use(
        'P',
        (name) =>
            `<style:style style:name="${name}" style:family="paragraph"${hang ? ` style:parent-style-name="${hang}"` : ''}><style:paragraph-properties${properties}/>${lookXml(box, NO_MARKS, opacity, scale)}</style:style>`,
    );
    let xml = '';
    // Nothing but white space or a break stands before the first text of a line.
    let collapsing = true;
    for (const { text, marks } of paragraph.runs) {
        const look = lookXml(box, marks, opacity, scale);
        const span = deck.automatic.use(
            'T',
            (name) => `<style:style style:name="${name}" style:family="text">${look}</style:style>`,
        );
        const run = textXml(text, collapsing);
        // LibreOffice loses the text of a span in a link, so the link is in the span.
        const linked = marks.href
            ? `<text:a xlink:type="simple" xlink:href="${escapeXml(marks.href)}">${run}</text:a>`
            : run;
        xml += `<text:span text:style-name="${span}">${linked}</text:span>`;
        collapsing = /\s$/.test(text);
    }
    return `<text:p text:style-name="${style}">${xml}</text:p>`;
}

function lookXml(box: TextBox, marks: Marks, opacity: number, scale: number): string {
    const paint = colorAndOpacity(box.color, opacity);
    return textPropertiesXml({
        font: box.fontFamily,
        sizePt: box.fontSize * scale,
        color: paint?.color ?? '#000000',
        opacity: paint?.opacity ?? 0,
        letterSpacingPt: box.letterSpacing * scale,
        bold: box.bold || marks.bold,
        italic: box.italic || marks.italic,
        underline: box.underline || marks.underline,
        strike: box.strike || marks.strike,
    });
}

// The marker is a plain bullet of the text's own font, since PowerPoint draws one of LibreOffice's symbol font as an
// empty box.
function listStyle(kind: 'bullet' | 'number', box: TextBox, deck: Deck): string {
    const size = box.fontSize * deck.scale;
    const hang = MARKER_EM[kind] * size;
    const paint = colorAndOpacity(box.color)?.color ?? '#000000';
    const properties = `<style:list-level-properties text:space-before="${pt(-hang)}" text:min-label-width="${pt(hang)}"/><style:text-properties fo:color="${paint}" fo:font-size="100%"/>`;
    const levels = Array.from({ length: LEVELS }, (_, index) => {
        const level = index + 1;
        return kind === 'bullet'
            ? `<text:list-level-style-bullet text:level="${level}" text:bullet-char="•">${properties}</text:list-level-style-bullet>`
            : `<text:list-level-style-number text:level="${level}" style:num-format="1" style:num-suffix=".">${properties}</text:list-level-style-number>`;
    });
    return deck.automatic.use(
        'L',
        (name) => `<text:list-style style:name="${name}">${levels.join('')}</text:list-style>`,
    );
}
