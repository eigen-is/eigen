// An element's paragraphs and runs as a DrawingML text body, laid out as the canvas's text stylesheet lays them out:
// its lists, quotes, links and marks, and its sizes and spacing in the deck's points. Its caller says whether the body
// grows its shape to its text or leaves the shape its size.

import { slidePxToPt } from '@workspace/lib/vector';
import { escapeXml } from '@workspace/lib/xml';
import { ALGN_BY_ALIGN, ANCHOR_BY_ALIGN, clampTextSize, solidFillXml } from '../../../ooxml/drawingml';
import { AHYP_NS } from '../../../ooxml/ooxml';
import { uriReference } from '../../../ooxml/opc';
import { MAX_SLIDE_EMU } from '../../../ooxml/presentationml';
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
import type { Slide } from './package';
import { toEmu } from './shapes';

// Text sizes and spacing in 100ths of a point, at the deck's scale.
function centipoints(slide: Slide, px: number): number {
    return Math.round(slidePxToPt(px, slide.deck.slideWidth) * 100);
}

// ST_TextSpacingPoint's ceiling, which a tall line passes. A deep nesting's margin stops at ST_TextMargin's,
// MAX_SLIDE_EMU.
const MAX_SPACING = 158_400;
// ST_TextIndentLevelType's deepest level.
const MAX_LEVEL = 8;

export function textBodyXml(slide: Slide, paragraphs: Paragraph[], box: TextBox): string {
    const em = (n: number) => toEmu(slide, n * box.fontSize);
    const inset = toEmu(slide, box.inset);
    // An exact pitch, as CSS sets it, because what a reader takes as a single line varies. LibreOffice, for
    // example, draws 1.2 em for every face.
    const pitch = Math.min(MAX_SPACING, centipoints(slide, box.lineHeight * box.fontSize));
    const lineSpacing = `<a:lnSpc><a:spcPts val="${pitch}"/></a:lnSpc>`;
    const body = paragraphs.map((paragraph) => {
        const margin = Math.min(
            MAX_SLIDE_EMU,
            em(paragraph.depth * LIST_INDENT_EM) +
                paragraph.quotes * (em(QUOTE_INDENT_EM) + toEmu(slide, QUOTE_BAR_PX)),
        );
        const indent = paragraph.marker ? -em(MARKER_EM[paragraph.marker]) : 0;
        const level = Math.min(MAX_LEVEL, Math.max(0, paragraph.depth - 1));
        const attrs = [
            margin ? ` marL="${margin}"` : '',
            indent ? ` indent="${indent}"` : '',
            level ? ` lvl="${level}"` : '',
            ` algn="${ALGN_BY_ALIGN[box.textAlign]}"`,
        ].join('');
        const spacing = paragraph.spaceBefore
            ? `<a:spcBef><a:spcPts val="${centipoints(slide, PARAGRAPH_GAP_EM * box.fontSize)}"/></a:spcBef>`
            : '';
        const marker =
            paragraph.marker === 'bullet'
                ? '<a:buChar char="•"/>'
                : paragraph.marker === 'number'
                  ? '<a:buAutoNum type="arabicPeriod"/>'
                  : '<a:buNone/>';
        const opacity = box.opacity * QUOTE_OPACITY ** paragraph.quotes;
        const runs = paragraph.runs.map((run) => {
            const props = runPropsXml(slide, 'a:rPr', box, run.marks, opacity);
            return run.text === '\n' ? `<a:br>${props}</a:br>` : `<a:r>${props}<a:t>${escapeXml(run.text)}</a:t></a:r>`;
        });
        const end = runPropsXml(slide, 'a:endParaRPr', box, NO_MARKS, opacity);
        return `<a:p><a:pPr${attrs}>${lineSpacing}${spacing}${marker}</a:pPr>${runs.join('')}${end}</a:p>`;
    });
    const wrap = box.wrap ? 'square' : 'none';
    const fit = box.autoFit ? '<a:spAutoFit/>' : '<a:noAutofit/>';
    return `<p:txBody><a:bodyPr wrap="${wrap}" lIns="${inset}" tIns="${inset}" rIns="${inset}" bIns="${inset}" anchor="${ANCHOR_BY_ALIGN[box.verticalAlign]}" rtlCol="0">${fit}</a:bodyPr><a:lstStyle/>${body.join('')}</p:txBody>`;
}

function runPropsXml(slide: Slide, tag: 'a:rPr' | 'a:endParaRPr', box: TextBox, marks: Marks, opacity: number): string {
    const size = clampTextSize(centipoints(slide, box.fontSize));
    const spacing = centipoints(slide, box.letterSpacing);
    const attrs = [
        ` sz="${size}"`,
        box.bold || marks.bold ? ' b="1"' : '',
        box.italic || marks.italic ? ' i="1"' : '',
        box.underline || marks.underline ? ' u="sng"' : '',
        box.strike || marks.strike ? ' strike="sngStrike"' : '',
        spacing !== 0 ? ` spc="${spacing}"` : '',
    ].join('');
    const fill = solidFillXml(box.color, opacity);
    const face = escapeXml(box.fontFamily);
    const fonts = `<a:latin typeface="${face}"/><a:ea typeface="${face}"/><a:cs typeface="${face}"/>`;
    // A link draws in the run's color, as canvas-text.css draws it: PowerPoint's own extension for that.
    const link =
        marks.href && tag === 'a:rPr'
            ? `<a:hlinkClick r:id="${slide.part.relate('hyperlink', uriReference(marks.href), true)}"><a:extLst><a:ext uri="{A12FA001-AC4F-418D-AE19-62706E023703}"><ahyp:hlinkClr xmlns:ahyp="${AHYP_NS}" val="tx"/></a:ext></a:extLst></a:hlinkClick>`
            : '';
    return `<${tag}${attrs} dirty="0">${fill}${fonts}${link}</${tag}>`;
}
