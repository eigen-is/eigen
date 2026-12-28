// Turns the flow of blocks the odt reader made into the doc's nodes. OpenDocument nests its lists itself but has no
// quote, only paragraphs of a quote's style, so each block carries how deep it is quoted and adjacent ones share the
// blockquotes around them, a list the depth all its blocks have. LibreOffice holds no table in a list, so a table
// between two parts of one goes back into the item its margin lines up with.

import type { JSONContent } from '@tiptap/core';
import { twipsToPt } from '@workspace/lib/docs/eigendoc';
import { QUOTE_LOOK, untypedListType } from '../../../document/looks';
import type { ListLevel } from './numbering';

// `level` counts from 1. Each item holds the blocks of its own flow.
export type ListBlock = ListLevel & { kind: 'list'; style: string | undefined; level: number; items: Block[][] };
type Quoted = { node: JSONContent; quote: number };
export type Block = ({ kind: 'block' } & Quoted) | ListBlock;

export function assembleBlocks(blocks: Block[]): JSONContent[] {
    return inQuotes(
        blocks.map((block) => built(block, 0)),
        0,
    );
}

// `numbered` counts the numbered lists around the block, which decide the numbers a list of no type draws in.
function built(block: Block, numbered: number): Quoted {
    if (block.kind === 'block') return block;
    const { type, start } = block;
    const items = block.items.map((item) =>
        item.map((inner) => built(inner, type === undefined ? numbered : numbered + 1)),
    );
    const depths = items.flatMap((item) => item.map(({ quote }) => quote));
    const quote = depths.reduce((least, depth) => Math.min(least, depth), depths[0] ?? 0);
    const content = items.map((item) => {
        const inner = inQuotes(item, quote);
        // The doc's item opens with a paragraph.
        return {
            type: 'listItem',
            content: inner[0]?.type === 'paragraph' ? inner : [{ type: 'paragraph' }, ...inner],
        };
    });
    if (type === undefined) return { node: { type: 'bulletList', content }, quote };
    const attrs = { start, type: type === untypedListType(numbered) ? null : type };
    return { node: { type: 'orderedList', attrs, content }, quote };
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
            nodes.push(block.node);
        }
    }
    close();
    return nodes;
}

// Puts a block at least this deep in quotes. The style of a note's own paragraph doesn't say that the note stands in a
// quote.
export function quoteBlock(block: Block, depth: number): void {
    if (block.kind === 'block') block.quote = Math.max(block.quote, depth);
    else for (const item of block.items) for (const inner of item) quoteBlock(inner, depth);
}

const QUOTE_INDENT_PT = twipsToPt(QUOTE_LOOK.indent);

// Puts a table on the flow, or in the last list item and the quote its margin lines up with, to a point.
export function placeTable(tables: JSONContent[], marginPt: number, into: Block[]): void {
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
    for (const node of tables) flow.push({ kind: 'block', node, quote });
}

// How deep a block stands in quotes, a list as its first block does.
function quoteOf(block: Block | undefined): number {
    if (block?.kind !== 'list') return block?.quote ?? 0;
    return quoteOf(block.items[0]?.[0]);
}
