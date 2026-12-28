// The odt writer's blocks: each eigendoc block as OpenDocument text, with the spacing between them that Eigen draws.
// Whatever holds blocks writes them through blocksOf, such as the document, a list item or a table cell. A block the
// writer has no form for yet, such as a code block, keeps its text as paragraphs and is counted.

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
import { docSchema } from '../../../document/doc-schema';
import {
    autoLine,
    BLOCK_MARGINS,
    nodeLook,
    ownTextLook,
    QUOTE_LOOK,
    SINGLE_LINE,
    twips,
} from '../../../document/looks';
import type { LossCounter } from '../../../document/transform/protocol';
import type { OdfPackageFile } from '../../../odf/package';
import type { StylePool } from '../../../odf/style-pool';
import type { PackageImages } from '../../export-image';
import { listOf } from './numbering';
import { inlinesXml } from './runs';
import type { Kind, OwnFormat } from './styles';
import { PARAGRAPH, paragraphStyle } from './styles';
import { tableOf } from './tables';

type Package = {
    normal: NormalStyle;
    automatic: StylePool;
    // The fonts its marks name, beside the ones of its styles.
    fonts: Set<string>;
    // The styles of the deeper quotes and the quoted headings the doc holds, by name.
    quoteStyles: Map<string, string>;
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
    // The type of the block that follows it.
    next?: string;
    // The list level that holds it, from 1, and where that level's text starts.
    list?: { level: number; text: number };
    // The style a table cell gives its paragraphs.
    cell?: 'Table Contents' | 'Table Heading';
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
]);

export function flowXml(nodes: JSONContent[], context: Context): string {
    return blocksOf(nodes, context)
        .map(({ xml }) => xml)
        .join('');
}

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
            next: nodes[index + 1]?.type,
            closing: last ? context.closing : 0,
            ends: last && context.ends,
        };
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
    const { xml, after } = inlinesXml(content, context, { italic: !!nodeLook(type, level).italic, sizePt });
    const style = paragraphStyle(context, kind, { ...formatOf(node, context), ...figureLook(content) });
    const block =
        type === 'heading'
            ? `<text:h text:style-name="${style}" text:outline-level="${level}">${xml}</text:h>`
            : `<text:p text:style-name="${style}">${xml}</text:p>`;
    return [{ xml: block }, ...after];
}

function kindOf({ type, attrs }: JSONContent): Kind {
    if (type === 'heading') return { type, level: readIntIn(attrs?.['level'], 1, MAX_HEADING_LEVEL) ?? 1 };
    return type === 'title' || type === 'subtitle' ? { type, level: 0 } : PARAGRAPH;
}

// Text starts at the left by itself.
const ALIGNMENTS = new Map<unknown, OwnFormat['align']>([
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

// A paragraph that holds figures alone is aligned as the first one is, on a line no taller than they are.
function figureLook(content: JSONContent[]): OwnFormat | undefined {
    const shown = content.filter((node) => node.type !== 'text' || node.text?.trim());
    const [figure] = shown;
    if (!figure || shown.some(({ type }) => !isFigureFrameNode(type))) return undefined;
    const { alignment } = figurePlacement(readFigureFrameAttrs(figure.attrs ?? {}));
    return { line: SINGLE_LINE, align: ALIGNMENTS.get(alignment) };
}
