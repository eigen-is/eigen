// The odt reader's walk through a flow of blocks: the body, a table cell or a text box. Each paragraph, heading, list
// and table becomes a block, and what only wraps blocks, such as a section, is read through. A list keeps the nesting
// the file gives it, and goes on in the list before it where the file says that it continues.

import type { JSONContent } from '@tiptap/core';
import { isFigureFrameNode } from '@workspace/lib/docs/eigendoc';
import type { Budget } from '../../../core/budget';
import { ApiError } from '../../../core/errors';
import type { XmlElement } from '../../../core/xml';
import { xmlElements } from '../../../core/xml';
import type { ZipReader } from '../../../core/zip';
import type { LossCounter } from '../../../document/transform/protocol';
import { odfAttr, odfName } from '../../../odf/odf';
import type { OdfCharts } from '../../../odf/odf-chart';
import type { OdfStyle, OdfStyles } from '../../../odf/styles';
import type { MediaFiles } from '../../media';
import { IMPORT_MESSAGES } from '../../messages';
import { MAX_INLINE_NODES } from '../blocks';
import type { Block } from './assemble';
import { assembleBlocks, placeTable, quoteBlock } from './assemble';
import { readDrawing } from './drawings';
import type { ListCounts, ListLevel } from './numbering';
import { startOf } from './numbering';
import { readInlines } from './runs';
import type { StyleRole } from './styles';
import { paragraphRole, textLook } from './styles';
import { marginOf, readTable } from './tables';

export type Reader = {
    zip: ZipReader;
    styles: OdfStyles;
    files: MediaFiles;
    counts: ListCounts;
    roleOf: (style: OdfStyle) => StyleRole;
    listLevel: (level: XmlElement | undefined) => ListLevel | undefined;
    charts: OdfCharts;
    // Spent by each chart before it is read. One it can't cover is left out.
    chartWork: Budget;
    // The text column's width.
    columnPx: number;
    // Charged for each element and character of the text before it is read, and for a repeated column, cell or row
    // before it is made.
    spaces: Budget;
    repeats: Budget;
    publicOrigin: string | undefined;
    lost: LossCounter['lost'];
};

// The tables and the flows of any kind around a flow, and the width in px of the cell that holds it.
export type Scope = { tables: number; flows: number; room: number | undefined };

// Each flow hands its blocks to the one around it, so every level costs a file its whole length again. Real files stop
// at 10.
const MAX_FLOWS = 50;

// For the flow of a cell, a list item, a note or a text box in this one.
export function scopeInside(scope: Scope): Scope {
    if (scope.flows >= MAX_FLOWS) throw new ApiError(413, IMPORT_MESSAGES.odt.tooLarge);
    return { ...scope, flows: scope.flows + 1 };
}

// The list a nested one stands in. `continues` says that the first list in it goes on in the one before it.
type Around = { level: number; style: string | undefined; continues: boolean };

const TOP: Around = { level: 0, style: undefined, continues: false };

// A deeper list is read as its paragraphs: LibreOffice has no more levels.
const MAX_LIST_LEVEL = 10;

const INDEXES = new Set([
    'text:alphabetical-index',
    'text:bibliography',
    'text:illustration-index',
    'text:object-index',
    'text:table-index',
    'text:table-of-content',
    'text:user-index',
]);
const WRAPPERS = new Set(['text:index-body', 'text:index-title', 'text:numbered-paragraph', 'text:section']);

export function readFlow(reader: Reader, elements: XmlElement[], scope: Scope): JSONContent[] {
    const blocks: Block[] = [];
    readBlocks(reader, elements, blocks, scope);
    return assembleBlocks(blocks);
}

// Reads the elements onto the end of `into`. Anything else a flow may hold, such as a tracked deletion, is left out.
export function readBlocks(
    reader: Reader,
    elements: XmlElement[],
    into: Block[],
    scope: Scope,
    around: Around = TOP,
): void {
    for (const [index, element] of elements.entries()) {
        const name = odfName(element) ?? '';
        if (name === 'text:p' || name === 'text:h') readParagraph(reader, element, into, scope);
        else if (name === 'text:list')
            readList(reader, element, into, scope, { ...around, continues: around.continues && index === 0 });
        else if (name === 'table:table') placeTable(readTable(reader, element, scope), marginOf(reader, element), into);
        else if (name.startsWith('draw:')) {
            const figures: JSONContent[] = [];
            const after: Block[] = [];
            readDrawing(reader, element, figures, after, scope);
            if (figures.length > 0) into.push({ kind: 'block', node: figureParagraph(figures, undefined), quote: 0 });
            for (const block of after) into.push(block);
        } else if (INDEXES.has(name)) {
            // Eigen reads no table of contents from an odt yet, so its entries stand as text.
            reader.lost('blocks-flattened');
            readBlocks(reader, xmlElements(element), into, scope, around);
        } else if (WRAPPERS.has(name) && odfAttr(element, 'text:display') !== 'none')
            readBlocks(reader, xmlElements(element), into, scope, around);
    }
}

function readParagraph(reader: Reader, element: XmlElement, into: Block[], scope: Scope): void {
    const chain = reader.styles.chain('paragraph', odfAttr(element, 'text:style-name'));
    if (chain.property('style:text-properties', 'text:display') === 'none') return;
    const { level, quote } = paragraphRole(reader, element, chain);
    const { inlines, after } = readInlines(reader, element, textLook(chain, level, quote), scope);
    if (inlines.length > MAX_INLINE_NODES) throw new ApiError(413, IMPORT_MESSAGES.odt.tooLarge);
    const shown = inlines.filter((node) => node.type !== 'text' || node.text?.trim());
    // A paragraph that only anchors a text box draws an empty line, which its text now fills.
    if (inlines.length > 0 || after.length === 0) {
        const node =
            shown.length > 0 && shown.every(({ type }) => isFigureFrameNode(type))
                ? figureParagraph(inlines, chain.property('style:paragraph-properties', 'fo:text-align'))
                : level !== undefined && shown.length > 0
                  ? { type: 'heading', attrs: { level }, content: inlines }
                  : { type: 'paragraph', ...(inlines.length > 0 && { content: inlines }) };
        into.push({ kind: 'block', node, quote });
    }
    for (const block of after) {
        quoteBlock(block, quote);
        into.push(block);
    }
}

// A figure or a chart alone in its paragraph stands where the paragraph's text would.
function figureParagraph(inlines: JSONContent[], textAlign: string | undefined): JSONContent {
    const side = textAlign === 'end' ? 'right' : textAlign;
    const alignment = side === 'center' || side === 'right' ? side : 'left';
    return {
        type: 'paragraph',
        content: inlines.map((node) =>
            isFigureFrameNode(node.type) ? { ...node, attrs: { ...node.attrs, alignment } } : node,
        ),
    };
}

function readList(reader: Reader, element: XmlElement, into: Block[], scope: Scope, around: Around): void {
    const level = around.level + 1;
    const own = odfAttr(element, 'text:style-name') ?? around.style;
    const stated = odfAttr(element, 'text:continue-numbering');
    const continues =
        stated === 'true' ||
        odfAttr(element, 'text:continue-list') !== undefined ||
        (around.continues && stated !== 'false');
    const opened = (style: string | undefined) => {
        const drawn = level > MAX_LIST_LEVEL ? undefined : reader.listLevel(reader.styles.listLevel(style, level));
        const last = into.at(-1);
        const list = continues && last?.kind === 'list' && last.style === style && last.level === level;
        if (!list) reader.counts.open(style, level, drawn?.start ?? 1, continues);
        return { style, drawn, list: list ? last : undefined };
    };
    let { style, drawn, list } = opened(own);
    for (const item of xmlElements(element)) {
        const header = odfName(item) === 'text:list-header';
        if (!header && odfName(item) !== 'text:list-item') continue;
        const children = xmlElements(item);
        // LibreOffice writes one list for neighbours of two styles, and names the other style on its items.
        const itemStyle = odfAttr(item, 'text:style-override') ?? own;
        if (itemStyle !== style) ({ style, drawn, list } = opened(itemStyle));
        // A header draws no number, nor does an item that only opens a deeper list: both go on in the item before them.
        if (header || (children.length > 0 && children.every((child) => odfName(child) === 'text:list'))) {
            const before = into.at(-1);
            const open = before?.kind === 'list' && before.level <= level ? before.items.at(-1) : undefined;
            readBlocks(reader, children, open ?? into, scope, { level, style, continues: true });
            continue;
        }
        const blocks: Block[] = [];
        readBlocks(reader, children, blocks, scopeInside(scope), { level, style, continues: false });
        const [first] = blocks;
        // A heading keeps being one, which the doc's lists hold none of, and a level that draws no label is no list.
        const hoisted = first?.kind === 'block' && first.node.type === 'heading';
        if (!drawn || hoisted) {
            if (drawn) reader.counts.add(style, level, reader.counts.expected(style, level));
            for (const block of blocks) into.push(block);
            list = undefined;
            continue;
        }
        const expected = reader.counts.expected(style, level);
        const value = startOf(item) ?? expected;
        reader.counts.add(style, level, value);
        // The doc's list counts on by itself, so an item that states another number opens a new one.
        if (!list || value !== expected) {
            list = { ...drawn, kind: 'list', style, level, start: value, items: [] };
            into.push(list);
        }
        list.items.push(blocks);
    }
}
