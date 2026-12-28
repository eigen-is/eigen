// The odt writer's blocks: each eigendoc block as OpenDocument text, with the spacing between them that Eigen draws.
// Whatever holds blocks writes them through blocksOf, such as the document, a list item or a table cell. A block the
// writer has no form for yet, such as a table of contents, keeps its text as paragraphs and is counted.

import type { JSONContent } from '@tiptap/core';
import type { NormalStyle } from '@workspace/lib/docs/eigendoc';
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
import type { CodeHighlighter } from '../../../document/lowlight';
import { lowlight } from '../../../document/lowlight';
import type { LossCounter } from '../../../document/transform/protocol';
import type { OdfPackageFile } from '../../../odf/package';
import type { StylePool } from '../../../odf/style-pool';
import { textXml } from '../../../odf/text';
import type { PackageImages } from '../../export-image';
import type { Faces } from '../font-files';
import { isInFlow } from './drawings';
import { checkboxXml, listOf } from './numbering';
import { inlinesXml, spanXml } from './runs';
import type { Kind, OwnFormat } from './styles';
import { faceOf, HORIZONTAL_RULE, PARAGRAPH, paragraphStyle, SPACER, spacingOf } from './styles';
import { tableOf } from './tables';
import { isHanging } from './text-boxes';

type Package = {
    normal: NormalStyle;
    automatic: StylePool;
    // The faces its text draws in, whose files it carries.
    faces: Faces;
    // The named styles only some docs need, a deeper quote's, a quoted block's and a code language's.
    ownStyles: Map<string, string>;
    // Whether a page break waits for the block after it.
    pageBreak: boolean;
    // The export's one highlighter, so its code blocks share one budget.
    highlight: CodeHighlighter;
    images: PackageImages;
    charts: OdfPackageFile[];
    publicOrigin: string | undefined;
    // The paper's width in px where the doc has no pages, the most a column of its tables takes.
    pagelessPaperPx: number | undefined;
    lost: LossCounter['lost'];
};

// Where a block stands. Lengths are in twips.
export type Context = {
    pkg: Package;
    // The width of the flow, and how far into it the list items and quotes around the block put its text.
    column: number;
    indent: number;
    // The quotes and the numbered lists around it.
    quotes: number;
    numbered: number;
    // The space the container keeps below its last block, which that block takes where its own is less.
    closing: number;
    // Whether it is the last of a header or footer, whose last block has no space after.
    ends?: boolean;
    // The space after each paragraph in a list item, which owns the spacing of what it holds.
    after?: number;
    // Whether it opens its flow, where a heading has no space above.
    first?: boolean;
    // The types of the blocks around it.
    previous?: string;
    next?: string;
    // The list level that holds it, from 1, and where that level's text starts.
    list?: { level: number; text: number };
    // The style a table cell or a frame gives its paragraphs, unless they are in a done task.
    cell?: 'Table Contents' | 'Table Heading' | 'Frame contents';
    // The paper's width in px, which a figure in front of or behind the text may take. None where nothing stands there,
    // such as in a header, a cell or a text box.
    positions?: number;
    // The alignment that cell gives a paragraph that states none.
    align?: OwnFormat['align'];
    done?: boolean;
    // Whether the task that holds it is done, for its first block, which draws the checkbox.
    checkbox?: boolean;
};

// `outside` is a table, which can't stand in a list.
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
    const { pkg, first, list, quotes, cell } = context;
    const opensDoc = first && !list && quotes === 0 && !cell;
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
        const write = BLOCKS.get(node.type ?? '') ?? flattened;
        const place: Context = {
            ...context,
            first: index === 0,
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
    const checkbox = context.first && context.checkbox !== undefined ? checkboxXml(context.checkbox, context) : '';
    const format = formatOf(node, context);
    const { before, after: below } = spacingOf(context, kind, format);
    const pieces = piecesOf(content, context);
    // A heading that a figure splits is one in the navigator.
    const headed = type === 'heading' ? pieces.findIndex((piece) => !frameInFlow(piece, context)) : -1;
    return pieces.flatMap((piece, index) => {
        const [first, last] = [index === 0, index === pieces.length - 1];
        const figure = frameInFlow(piece, context);
        // The pieces share the space around the textblock, with none between them, and its first line its indent. The
        // style comes before what the piece holds, whose blocks have styles too.
        const style = paragraphStyle(
            { ...context, closing: last ? context.closing : 0, ends: last && context.ends },
            figure ? (isHanging(figure) ? SPACER : PARAGRAPH) : kind,
            {
                ...format,
                ...(!first && { firstLine: undefined }),
                ...(figure && figureLook(figure)),
                before: first ? before : 0,
                after: last ? below : 0,
            },
        );
        const { xml, after } = inlinesXml(piece, context, look);
        const block =
            index === headed
                ? `<text:h text:style-name="${style}" text:outline-level="${level}">${xml}</text:h>`
                : paragraphXml(style, (first ? checkbox : '') + xml);
        return [{ xml: block }, ...after];
    });
}

const isFrameInFlow = ({ type, attrs }: JSONContent, context: Context) =>
    isFigureFrameNode(type) && isInFlow(readFigureFrameAttrs(attrs ?? {}), context);

const frameInFlow = (piece: JSONContent[], context: Context) => piece.find((node) => isFrameInFlow(node, context));

// The paragraphs that write a textblock: a figure in the flow has one of its own, as the editor gives it a line. What
// floats beside or over the text stays with the text, or goes with the figure where there is none.
function piecesOf(content: JSONContent[], context: Context): JSONContent[][] {
    const pieces: JSONContent[][] = [];
    const piece: JSONContent[] = [];
    for (const node of content) {
        if (isFrameInFlow(node, context)) {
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
function formatOf(node: JSONContent, { quotes, after, cell, list, first }: Context): OwnFormat {
    const format = readParagraphFormat(node.attrs ?? {});
    const { lineSpacing, spaceBefore, spaceAfter, indentLeft, indentRight, indentFirstLine } = format;
    const twipsOf = (value: number | undefined) => (value === undefined ? undefined : twips(value));
    return {
        line: lineSpacing === undefined ? undefined : autoLine(lineSpacing),
        align: ALIGNMENTS.get(node.attrs?.['textAlign']),
        ...(quotes === 0 &&
            after === undefined &&
            !cell && { before: twipsOf(spaceBefore), after: twipsOf(spaceAfter) }),
        ...(!(list && first) && {
            left: twipsOf(indentLeft),
            right: twipsOf(indentRight),
            firstLine: twipsOf(indentFirstLine),
        }),
    };
}

// A figure's line is no taller than it is, and starts where the paragraph does.
function figureLook({ attrs }: JSONContent): OwnFormat {
    const { alignment } = figurePlacement(readFigureFrameAttrs(attrs ?? {}));
    return { line: SINGLE_LINE, align: ALIGNMENTS.get(alignment), firstLine: undefined };
}
