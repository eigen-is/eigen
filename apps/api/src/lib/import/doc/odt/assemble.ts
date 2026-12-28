// Turns the flow of blocks the odt reader made into the doc's nodes. OpenDocument nests its lists itself but has no
// quote, only paragraphs of a quote's style, so each block carries how deep it is quoted and adjacent ones share the
// blockquotes around them, a list the depth all its blocks have. LibreOffice holds no table in a list, so a table
// between two parts of one goes back into the item its margin lines up with.

import type { JSONContent } from '@tiptap/core';
import { twipsToPt } from '@workspace/lib/docs/eigendoc';
import { QUOTE_LOOK, untypedListType } from '../../../document/looks';
import { inlineText } from '../figures';
import type { ListLevel } from './numbering';

// `level` counts from 1. Each item holds the blocks of its own flow, and `done` says of each whether it is, in a list of
// tasks.
type ListBlock = ListLevel & {
    kind: 'list';
    style: string | undefined;
    level: number;
    items: Block[][];
    done?: boolean[];
};
type Quoted = { node?: JSONContent; quote: number };
// `task` is a paragraph that opens with a checkbox, and whether it is checked, and `caption` one that captions the picture
// it shares a frame with.
export type ParagraphBlock = { kind: 'block'; node: JSONContent; quote: number; task?: boolean; caption?: boolean };
// `spacer` is what a file holds to keep two quotes or two code blocks apart, and no node.
export type Block = ParagraphBlock | ListBlock | { kind: 'spacer'; quote: number };

export function assembleBlocks(blocks: Block[]): JSONContent[] {
    return inQuotes(
        blocks.map((block) => built(block, 0)),
        0,
    );
}

// `numbered` counts the numbered lists around the block, which decide the numbers a list of no type draws in.
function built(block: Block, numbered: number): Quoted {
    if (block.kind === 'block' && block.node.type === 'table' && numbered > 0)
        return { ...block, node: numberedWithin(block.node, numbered) };
    if (block.kind !== 'list') return block;
    const { type, start, done } = block;
    const within = done || type === undefined ? numbered : numbered + 1;
    const items = block.items.map((item) => item.map((inner) => built(inner, within)));
    const depths = items.flatMap((item) => item.map(({ quote }) => quote));
    const quote = depths.reduce((least, depth) => Math.min(least, depth), depths[0] ?? 0);
    const content = items.map((item, index) => {
        const inner = inQuotes(item, quote);
        // The doc's item opens with a paragraph.
        return {
            ...(done ? { type: 'taskItem', attrs: { checked: done[index] } } : { type: 'listItem' }),
            content: inner[0]?.type === 'paragraph' ? inner : [{ type: 'paragraph' }, ...inner],
        };
    });
    if (done) return { node: { type: 'taskList', content }, quote };
    if (type === undefined) return { node: { type: 'bulletList', content }, quote };
    const attrs = { start, type: type === untypedListType(numbered) ? null : type };
    return { node: { type: 'orderedList', attrs, content }, quote };
}

// A cell is a flow of its own, so a list in one took its type by its depth there, and `numbered` more surround it here. A
// copy, as repeated cells share what they hold.
function numberedWithin(node: JSONContent, numbered: number, depth = 0): JSONContent {
    const ordered = node.type === 'orderedList';
    const type = ordered && (node.attrs?.['type'] ?? untypedListType(depth));
    const within = ordered ? depth + 1 : depth;
    return {
        ...node,
        ...(ordered && { attrs: { ...node.attrs, type: type === untypedListType(depth + numbered) ? null : type } }),
        ...(node.content && { content: node.content.map((child) => numberedWithin(child, numbered, within)) }),
    };
}

// The nodes of one flow, those quoted deeper than `depth` in blockquotes.
function inQuotes(blocks: Quoted[], depth: number): JSONContent[] {
    const nodes: JSONContent[] = [];
    let quoted: Quoted[] = [];
    const close = () => {
        if (quoted.length > 0) nodes.push({ type: 'blockquote', content: inQuotes(quoted, depth + 1) });
        quoted = [];
    };
    for (const block of blocks) {
        if (block.quote > depth) quoted.push(block);
        else {
            close();
            if (block.node) nodes.push(block.node);
        }
    }
    close();
    return nodes;
}

// Puts a block at least this deep in quotes. The style of a note's own paragraph doesn't say that the note stands in a
// quote.
export function quoteBlock(block: Block, depth: number): void {
    if (block.kind !== 'list') block.quote = Math.max(block.quote, depth);
    else for (const item of block.items) for (const inner of item) quoteBlock(inner, depth);
}

const QUOTE_INDENT_PT = twipsToPt(QUOTE_LOOK.indent);

// Puts a table, with a page break before or after it, on the flow, or in the last list item and the quote its margin
// lines up with, to a point.
export function placeTable(nodes: JSONContent[], marginPt: number, into: Block[]): void {
    let flow = into;
    let text = 0;
    for (let last = flow.at(-1); last?.kind === 'list' && last.text > 0; last = flow.at(-1)) {
        const item = last.items.at(-1);
        if (!item || marginPt + 1 < last.text) break;
        flow = item;
        text = last.text;
    }
    const around = text > 0 ? quoteOf(flow[0]) : 0;
    const depth = Math.max(0, around + Math.floor((marginPt - text + 1) / QUOTE_INDENT_PT));
    const quote = Math.min(quoteOf(flow.at(-1)), depth);
    for (const node of nodes) flow.push({ kind: 'block', node, quote });
}

// Whether a block shows something.
export const isFilled = (block: Block) =>
    block.kind === 'list' || (block.kind === 'block' && !!block.node.content?.length);

// A caption is text alone, so a line with a picture or a page number is none.
export const isCaptionText = (inlines: JSONContent[]): boolean =>
    inlines.every(({ type }) => type === 'text' || type === 'hardBreak');

// What blocks that are all captions say, a line for each.
export function captionOf(blocks: Block[]): string | undefined {
    const lines = blocks.map((block) => {
        const inlines = (block.kind === 'block' && block.caption && block.node.content) || undefined;
        return inlines && isCaptionText(inlines) ? inlineText(inlines) : undefined;
    });
    return lines.length > 0 && !lines.includes(undefined) ? lines.join('\n') : undefined;
}

// How deep a block stands in quotes, a list as its first block does.
export function quoteOf(block: Block | undefined): number {
    if (block?.kind !== 'list') return block?.quote ?? 0;
    return quoteOf(block.items[0]?.[0]);
}

// Puts a task that is no item of a list in the list of tasks above it, or in one of its own.
export function placeTask(block: ParagraphBlock, done: boolean, into: Block[]): void {
    const last = into.at(-1);
    if (last?.kind === 'list' && last.done && last.style === undefined) {
        last.items.push([block]);
        last.done.push(done);
        return;
    }
    into.push({
        kind: 'list',
        style: undefined,
        level: 1,
        type: '',
        start: 1,
        text: 0,
        items: [[block]],
        done: [done],
    });
}

export const isPageBreak = (block: Block | undefined) => block?.kind === 'block' && block.node.type === 'pageBreak';

// A page starts here. Two breaks in a row would be an empty page, which a file holds a paragraph for.
export function placePageBreak(quote: number, into: Block[]): void {
    const last = into.at(-1);
    if (!isPageBreak(last))
        into.push({ kind: 'block', node: { type: 'pageBreak' }, quote: Math.min(quote, quoteOf(last)) });
}
