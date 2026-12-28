// What a reader of a document file does with the blocks it made, before they become a doc: it weighs them against what
// a doc may hold, flattens the ones the schema refuses, numbers the lists of a table that stands in one, makes the
// headers and footers, and keeps only the pictures a figure still names. Blocks are ProseMirror JSON, so the readers share this whatever their format.

import type { JSONContent } from '@tiptap/core';
import type { Node } from '@tiptap/pm/model';
import type { BandRoot, NormalStyle, PageSetup } from '@workspace/lib/docs/eigendoc';
import { BAND_EXCLUDED_NODES, bandHasContent, PROSE_TEXTBLOCKS } from '@workspace/lib/docs/eigendoc';
import { CHARS_PER_UNIT } from '../../core/budget';
import { ApiError, isOutOfMemory } from '../../core/errors';
import { docSchema } from '../../document/doc-schema';
import { readStoredEquation } from '../../document/equation';
import { untypedListType } from '../../document/looks';
import type { Lost, TransformWarning } from '../../document/transform/protocol';
import type { ImportedMedia } from '../media';
import { UNSHOWN_IMAGE_TYPES } from '../media';

// Links into this instance come back root-relative through the public origin.
export type ReadOptions = { publicOrigin: string | undefined; maxMediaBytes: number };

// A document file as a reader gives it back.
export type ReadDoc = {
    doc: Node;
    bands: Partial<Record<BandRoot, Node>>;
    page: PageSetup;
    style: NormalStyle;
    media: ImportedMedia[];
    warnings: TransformWarning[];
};

// Each node and mark a reader emits is a Yjs item: 1.3 to 2.4 KB of peak memory through the transform per unit of
// weight, 3.8 KB for a cell's 63 column widths. At this budget the heaviest file met peaks near 1 GB, and the docx
// corpus's heaviest weighs 57,688.
export const MAX_DOC_WEIGHT = 150_000;

// The update holds every character, a string attribute's too (a link's href is spelled out for every text node it
// marks), and a client opens it in one WebSocket message of at most 128 MB: three bytes a character at most. The docx
// corpus's most is 511,898.
export const MAX_DOC_TEXT = 16_000_000;

// y-tiptap spreads a paragraph's children into one call, which overflows near 500,000; the docx corpus's most is 274.
export const MAX_INLINE_NODES = 50_000;

// Each table nests three nodes and each quote one, and deep nesting overflows the transform process's stack.
export const MAX_TABLE_DEPTH = 8;
export const MAX_QUOTE_DEPTH = 8;

// A TableMap slot, a column of a row however spanned or padded, costs about 16 bytes, a unit 1.3 KB and more.
export const SLOTS_PER_UNIT = 64;

// The weight is every node and mark, and every table's area; the text every character, string attributes' included.
export function sizeOf(nodes: JSONContent[]): { weight: number; text: number } {
    let weight = 0;
    let slots = 0;
    let text = 0;
    const strings = (attrs: Record<string, unknown> | undefined) => {
        for (const value of Object.values(attrs ?? {}))
            if (typeof value === 'string') {
                weight += Math.floor(value.length / CHARS_PER_UNIT);
                text += value.length;
            }
    };
    const stack = [...nodes];
    for (let node = stack.pop(); node; node = stack.pop()) {
        weight += 1 + (node.marks?.length ?? 0);
        text += node.text?.length ?? 0;
        slots += (node.attrs?.['colspan'] ?? 0) * (node.attrs?.['rowspan'] ?? 1);
        strings(node.attrs);
        for (const mark of node.marks ?? []) strings(mark.attrs);
        for (const child of node.content ?? []) stack.push(child);
    }
    return { weight: weight + Math.floor(slots / SLOTS_PER_UNIT), text };
}

// Refuses blocks heavier than a doc may be, in the format's words.
export function weighBlocks(blocks: JSONContent[], tooLarge: string): void {
    const { weight, text } = sizeOf(blocks);
    if (weight > MAX_DOC_WEIGHT || text > MAX_DOC_TEXT) throw new ApiError(413, tooLarge);
}

// The blocks as a doc. One the schema refuses keeps its text and equations as paragraphs, so a reader's slip never
// fails the import.
export function checkedDoc(blocks: JSONContent[], lost: Lost): Node {
    const kept = blocks.flatMap((block) => {
        if (fits(block)) return [block];
        lost('blocks-flattened');
        return asParagraphs(block);
    });
    const doc = docSchema().nodeFromJSON({
        type: 'doc',
        content: kept.length > 0 ? kept : [{ type: 'paragraph' }],
    });
    doc.check();
    return doc;
}

function fits(block: JSONContent): boolean {
    try {
        docSchema().nodeFromJSON(block).check();
        return true;
    } catch (error) {
        if (isOutOfMemory(error)) throw error;
        return false;
    }
}

// A block's text and equations, a paragraph per textblock.
function asParagraphs(block: JSONContent): JSONContent[] {
    const lines: JSONContent[] = [];
    const walk = (node: JSONContent, line: JSONContent[]) => {
        if (node.type === 'text' && node.text) line.push({ type: 'text', text: node.text });
        else if (node.type === 'equation') line.push(node);
        else if (PROSE_TEXTBLOCKS.includes(node.type ?? '') || node.type === 'codeBlock') {
            const own: JSONContent[] = [];
            for (const child of node.content ?? []) walk(child, own);
            lines.push({ type: 'paragraph', content: own });
        } else for (const child of node.content ?? []) walk(child, line);
    };
    walk(block, []);
    return lines.filter((line) => (line.content ?? []).length > 0);
}

// A table and a quote are read as flows of their own, so a list in one took its type by its depth there, and `numbered`
// numbered lists more surround it. A copy, as repeated cells share what they hold.
export function numberedWithin(node: JSONContent, numbered: number, depth = 0): JSONContent {
    if (numbered === 0) return node;
    const ordered = node.type === 'orderedList';
    const type = ordered && (node.attrs?.['type'] ?? untypedListType(depth));
    const within = ordered ? depth + 1 : depth;
    return {
        ...node,
        ...(ordered && { attrs: { ...node.attrs, type: type === untypedListType(depth + numbered) ? null : type } }),
        ...(node.content && { content: node.content.map((child) => numberedWithin(child, numbered, within)) }),
    };
}

// The blocks a header or footer may hold, whose schema has none of BAND_EXCLUDED_NODES: each of those keeps its text.
export function bandBlocks(blocks: JSONContent[], lost: Lost): JSONContent[] {
    return blocks.flatMap((block) => {
        if (BAND_EXCLUDED_NODES.has(block.type ?? '')) {
            lost('blocks-flattened');
            return asParagraphs(block);
        }
        return [block.content ? { ...block, content: bandBlocks(block.content, lost) } : block];
    });
}

// The headers and footers as docs. One that shows nothing is none. The last block of one draws no space after
// (PAGE_BAND_CLASS), so one the file sets there isn't kept.
export function checkedBands(
    content: readonly [BandRoot, JSONContent[]][],
    lost: Lost,
): Partial<Record<BandRoot, Node>> {
    const bands: Partial<Record<BandRoot, Node>> = {};
    for (const [root, blocks] of content) {
        const last = blocks.at(-1);
        const spaced = last?.attrs?.['spaceAfter'] != null;
        const kept = spaced
            ? [...blocks.slice(0, -1), { ...last, attrs: { ...last.attrs, spaceAfter: null } }]
            : blocks;
        const band = checkedDoc(kept, lost);
        if (bandHasContent(band, readStoredEquation)) bands[root] = band;
    }
    return bands;
}

// Only the media a kept figure names, since a flattened block's figures went with it. Each figure of an unshown type
// shows its alt text in a broken image.
export function shownMedia(docs: Node[], media: ImportedMedia[], lost: Lost): ImportedMedia[] {
    const unshown = new Set(
        media.filter((image) => UNSHOWN_IMAGE_TYPES.has(image.contentType)).map((image) => image.name),
    );
    const named = new Set<string>();
    for (const doc of docs)
        doc.descendants((child) => {
            if (child.type.name !== 'figure') return;
            named.add(child.attrs['mediaName']);
            if (unshown.has(child.attrs['mediaName'])) lost('images-unshown');
        });
    return media.filter((image) => named.has(image.name));
}
