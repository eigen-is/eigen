// The odt writer's blocks: each eigendoc block as OpenDocument text, with the spacing between them that Eigen draws.
// Whatever holds blocks writes them through blocksOf, such as the document, a list item or a table cell. A part of a
// list or a table that stands loose keeps its text as paragraphs and is counted, and a block of no known kind throws.

import type { JSONContent } from '@tiptap/core';
import {
    figurePlacement,
    isFigureFrameNode,
    MAX_HEADING_LEVEL,
    readFigureFrameAttrs,
    readParagraphFormat,
} from '@workspace/lib/docs/eigendoc';
import { readIntIn } from '@workspace/lib/guards';
import { codeTokens } from '../../../document/code-block';
import { docSchema } from '../../../document/doc-schema';
import {
    autoLine,
    BLOCK_MARGINS,
    CODE_BLOCK_LOOK,
    nodeLook,
    ownTextLook,
    QUOTE_LOOK,
    SINGLE_LINE,
    twips,
} from '../../../document/looks';
import { lowlight } from '../../../document/lowlight';
import { textXml } from '../../../odf/text';
import { isInFlow } from './drawings';
import { checkboxXml, listOf } from './numbering';
import type { Context } from './package';
import { runsXml, spanXml } from './runs';
import type { Kind, OwnFormat } from './styles';
import { faceOf, HORIZONTAL_RULE, PARAGRAPH, paragraphStyle, SPACER, spacingOf } from './styles';
import { tableOfContentsBlocks, withBookmark } from './table-of-contents';
import { tableOf } from './tables';
import { isHanging } from './text-boxes';

// `outside` is a table or a table of contents, which can't stand in a list.
export type Block = { xml: string; outside?: true };

const BLOCKS = new Map<string, (node: JSONContent, context: Context) => Block[]>([
    ['paragraph', textblockOf],
    ['heading', textblockOf],
    ['title', textblockOf],
    ['subtitle', textblockOf],
    ['bulletList', listOf],
    ['orderedList', listOf],
    ['taskList', listOf],
    ['table', tableOf],
    ['tableOfContents', tableOfContentsBlocks],
    [
        'blockquote',
        (node, context) =>
            blocksOf(node.content ?? [], {
                ...context,
                indent: context.indent + QUOTE_LOOK.indent,
                quotes: context.quotes + 1,
                closing: Math.max(context.closing, BLOCK_MARGINS.blockquote),
                after: undefined,
            }),
    ],
    ['horizontalRule', (_node, context) => [{ xml: paragraphXml(paragraphStyle(context, HORIZONTAL_RULE)) }]],
    ['pageBreak', pageBreakOf],
    ['codeBlock', (node, context) => [{ xml: codeXml(node, context) }]],
    ['listItem', flattened],
    ['taskItem', flattened],
    ['tableRow', flattened],
    ['tableCell', flattened],
    ['tableHeader', flattened],
]);

const paragraphXml = (style: string, content = '') => `<text:p text:style-name="${style}">${content}</text:p>`;

// A flow whose last block is a page break ends with an empty paragraph that starts the page.
export function flowXml(nodes: JSONContent[], context: Context): string {
    const blocks = blocksOf(nodes, context).map(({ xml }) => xml);
    return blocks.join('') + (context.pkg.pageBreak ? emptyParagraph(context) : '');
}

const emptyParagraph = (context: Context) => paragraphXml(paragraphStyle(context, PARAGRAPH));

// Nothing stands before a break that opens the doc, nor between two in a row, but the editor shows an empty page there.
function pageBreakOf(_node: JSONContent, context: Context): Block[] {
    const { pkg, firstInFlow, list, quotes, cell } = context;
    const opensDoc = firstInFlow && !list && quotes === 0 && !cell;
    const blocks = opensDoc || pkg.pageBreak ? [{ xml: emptyParagraph(context) }] : [];
    pkg.pageBreak = true;
    return blocks;
}

// Programs draw boxes and quote bars that touch as one, so a spacer stands between them, in the space of the first.
const BOXED = new Set(['codeBlock', 'blockquote']);
const touches = ({ previous }: Context) => BOXED.has(previous ?? '');

// One paragraph, so its box is one however many lines it has.
function codeXml(node: JSONContent, context: Context): string {
    const { pkg, list } = context;
    const stored = node.attrs?.['language'];
    // Only a name lowlight knows is written, as a style's name carries it.
    const language = typeof stored === 'string' && lowlight.registered(stored) ? stored : undefined;
    const { indent } = CODE_BLOCK_LOOK;
    const kind: Kind = { type: 'codeBlock', level: 0, language };
    const face = faceOf(context, kind);
    const style = paragraphStyle(context, kind, {
        ...(list && { left: indent, right: indent }),
        ...(touches(context) && { before: 0 }),
    });
    let collapsing = true;
    const spans = codeTokens(pkg.highlight(language ?? '', textOf(node))).map(({ text, look }) => {
        const xml = textXml(text, collapsing);
        if (text) collapsing = /\s$/.test(text);
        return spanXml(xml, { ...look, color: look.color && `#${look.color}` }, pkg, face);
    });
    return paragraphXml(style, spans.join(''));
}

const textOf = (node: JSONContent): string => node.text ?? (node.content ?? []).map(textOf).join('');

// Never fails on structure, which no schema checked: inline content where a block belongs gets a paragraph.
export function blocksOf(nodes: JSONContent[], context: Context): Block[] {
    const blocks: Block[] = [];
    let inline: JSONContent[] = [];
    const flush = (closing: number) => {
        if (inline.length > 0)
            blocks.push(...textblockOf({ type: 'paragraph', content: inline }, { ...context, closing }));
        inline = [];
    };
    for (const [index, node] of nodes.entries()) {
        if (isInline(node)) {
            inline.push(node);
            continue;
        }
        flush(0);
        const last = index === nodes.length - 1;
        const write = BLOCKS.get(node.type ?? '');
        if (!write) throw new Error(`no odt mapping for ${node.type}`);
        const place: Context = {
            ...context,
            firstInFlow: index === 0,
            opensItem: index === 0 && context.opensItem,
            previous: nodes[index - 1]?.type,
            next: nodes[index + 1]?.type,
            closing: last ? context.closing : 0,
            ends: last && context.ends,
        };
        if (BOXED.has(node.type ?? '') && touches(place))
            blocks.push({ xml: paragraphXml(paragraphStyle({ ...context, closing: 0 }, SPACER)) });
        for (const block of write(node, place)) blocks.push(block);
    }
    flush(context.closing);
    return blocks;
}

const isInline = (node: JSONContent) => docSchema().nodes[node.type ?? '']?.isInline ?? false;

function flattened(node: JSONContent, context: Context): Block[] {
    context.pkg.lost('blocks-flattened');
    return blocksOf(node.content ?? [], context);
}

function textblockOf(node: JSONContent, context: Context): Block[] {
    const content = node.content ?? [];
    if (!content.every(isInline)) return blocksOf(content, context);
    const kind = kindOf(node);
    const { type, level } = kind;
    const sizePt = type === 'paragraph' ? undefined : ownTextLook(type, level, context.pkg.normal, false)?.sizePt;
    const look = { node, italic: !!nodeLook(type, level).italic, sizePt, face: faceOf(context, kind) };
    const checkbox = context.opensItem && context.checkbox !== undefined ? checkboxXml(context.checkbox, context) : '';
    const format = formatOf(node, context);
    const { before, after: below } = spacingOf(context, kind, format);
    const pieces = piecesOf(content, context);
    // A heading that a figure splits is one in the navigator.
    const headed = type === 'heading' ? pieces.findIndex((piece) => !aloneIn(piece, context)) : -1;
    const number = context.pkg.outline.numbers.get(node);
    return pieces.map((piece, index) => {
        const [first, last] = [index === 0, index === pieces.length - 1];
        const alone = aloneIn(piece, context);
        // The pieces share the space around the textblock, with none between them, and its first line its indent. The
        // style comes before what the piece holds, whose blocks have styles too.
        const style = paragraphStyle(
            { ...context, closing: last ? context.closing : 0, ends: last && context.ends },
            alone ? (isHanging(alone) ? SPACER : PARAGRAPH) : kind,
            {
                ...format,
                ...(!first && { firstLine: undefined }),
                ...(alone && aloneLook(alone)),
                before: first ? before : 0,
                after: last ? below : 0,
            },
        );
        const xml = runsXml(piece, context, look);
        const block =
            index === headed
                ? `<text:h text:style-name="${style}" text:outline-level="${level}">${number === undefined ? xml : withBookmark(xml, number)}</text:h>`
                : paragraphXml(style, (first ? checkbox : '') + xml);
        return { xml: block };
    });
}

// A figure in the flow or a displayed equation, which the editor gives a line of its own.
const isAlone = ({ type, attrs }: JSONContent, context: Context) =>
    isFigureFrameNode(type) ? isInFlow(readFigureFrameAttrs(attrs ?? {}), context) : isDisplayed({ type, attrs });

const isDisplayed = ({ type, attrs }: JSONContent) => type === 'equation' && attrs?.['display'] === true;

const aloneIn = (piece: JSONContent[], context: Context) => piece.find((node) => isAlone(node, context));

// The paragraphs that write a textblock: what has a line of its own has one. What floats beside or over the text stays
// with the text, or goes with the figure where there is none.
function piecesOf(content: JSONContent[], context: Context): JSONContent[][] {
    const pieces: JSONContent[][] = [];
    const piece: JSONContent[] = [];
    for (const node of content) {
        if (isAlone(node, context)) {
            if (!piece.every(({ type }) => isFigureFrameNode(type))) pieces.push(piece.splice(0));
            pieces.push([...piece.splice(0), node]);
        } else piece.push(node);
    }
    const last = pieces.at(-1);
    if (last && piece.every(({ type }) => isFigureFrameNode(type))) for (const node of piece) last.push(node);
    else pieces.push(piece);
    return pieces;
}

function kindOf({ type, attrs }: JSONContent): Kind {
    if (type === 'heading') return { type, level: readIntIn(attrs?.['level'], 1, MAX_HEADING_LEVEL) ?? 1 };
    return type === 'title' || type === 'subtitle' ? { type, level: 0 } : PARAGRAPH;
}

// A stored left holds in a cell aligned another way.
export const ALIGNMENTS: ReadonlyMap<unknown, OwnFormat['align']> = new Map([
    ['left', 'start'],
    ['center', 'center'],
    ['right', 'end'],
    ['justify', 'justify'],
]);

// What the textblock stores of its own. An item, a quote and a cell own the spacing of what they hold, and an item's
// first line its indent, as the editor draws it.
function formatOf(node: JSONContent, { quotes, after, cell, opensItem }: Context): OwnFormat {
    const format = readParagraphFormat(node.attrs ?? {});
    const { lineSpacing, spaceBefore, spaceAfter, indentLeft, indentRight, indentFirstLine } = format;
    const twipsOf = (value: number | undefined) => (value === undefined ? undefined : twips(value));
    return {
        line: lineSpacing === undefined ? undefined : autoLine(lineSpacing),
        align: ALIGNMENTS.get(node.attrs?.['textAlign']),
        ...(quotes === 0 &&
            after === undefined &&
            !cell && { before: twipsOf(spaceBefore), after: twipsOf(spaceAfter) }),
        ...(!opensItem && {
            left: twipsOf(indentLeft),
            right: twipsOf(indentRight),
            firstLine: twipsOf(indentFirstLine),
        }),
    };
}

// A figure's line is no taller than it is, and starts where the paragraph does. An equation's is the same, with the
// equation in the middle.
function aloneLook(node: JSONContent): OwnFormat {
    const alignment = isDisplayed(node) ? 'center' : figurePlacement(readFigureFrameAttrs(node.attrs ?? {})).alignment;
    return { line: SINGLE_LINE, align: ALIGNMENTS.get(alignment), firstLine: undefined };
}
