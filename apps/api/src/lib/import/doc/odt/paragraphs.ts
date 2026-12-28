// The odt reader's walk through a flow of blocks: the body, a header, a table cell or a text box. Each paragraph,
// heading, list and table becomes a block, and what only wraps blocks, such as a section, is read through. A list keeps
// the nesting the file gives it, and goes on in the list before it where the file says that it continues.

import type { JSONContent } from '@tiptap/core';
import type { PageSetup } from '@workspace/lib/docs/eigendoc';
import { isFigureFrameNode } from '@workspace/lib/docs/eigendoc';
import type { Budget } from '../../../core/budget';
import { ApiError } from '../../../core/errors';
import type { XmlElement } from '../../../core/xml';
import type { LossCounter } from '../../../document/transform/protocol';
import { odfAttr, odfElements, odfName } from '../../../odf/odf';
import type { OdfPackage } from '../../../odf/package';
import type { OdfStyles } from '../../../odf/styles';
import { readText } from '../../../odf/text';
import type { MediaFiles } from '../../media';
import { IMPORT_MESSAGES } from '../../messages';
import { MAX_INLINE_NODES } from '../blocks';
import type { Block } from './assemble';
import { assembleBlocks, placeTable, quoteBlock } from './assemble';
import { readDrawing } from './drawings';
import type { ListCounts } from './numbering';
import { readListLevel, startOf } from './numbering';
import { FIELDS, readInlines } from './runs';
import type { Normal, Place, Role } from './styles';
import { formatAttrs, isBodySized, paragraphRole, textAlignOf, textLook } from './styles';
import { marginOf, readTable } from './tables';

export type Reader = {
    pkg: OdfPackage;
    styles: OdfStyles;
    files: MediaFiles;
    counts: ListCounts;
    normal: Normal;
    page: PageSetup;
    // The text column's width.
    columnPx: number;
    // Charged for what a repeated column, cell or row adds to the doc, before it is made.
    repeats: Budget;
    publicOrigin: string | undefined;
    lost: LossCounter['lost'];
};

// Whether a flow is the document's or a header's or footer's, the tables and the flows of any kind around it, and the
// width in px and the fill of the cell that holds it.
export type Scope = {
    story: 'body' | 'band';
    tables: number;
    flows: number;
    room: number | undefined;
    fill?: string;
};

// Each flow hands its blocks to the one around it, so every level costs a file its whole length again. Real files stop
// at 10.
const MAX_FLOWS = 50;

// For the flow of a cell, a list item, a note or a text box in this one.
export function scopeInside(scope: Scope): Scope {
    if (scope.flows >= MAX_FLOWS) throw new ApiError(413, IMPORT_MESSAGES.odt.tooLarge);
    return { ...scope, flows: scope.flows + 1 };
}

// The list a nested one stands in, and where the text of its items starts, in points. `continues` says that what is read
// goes on in the item before it, so the first list in it goes on too.
type Around = { level: number; style: string | undefined; text: number; continues: boolean };

const TOP: Around = { level: 0, style: undefined, text: 0, continues: false };

// A deeper list is read as its paragraphs: LibreOffice has no more levels.
const MAX_LIST_LEVEL = 10;

// The nodes no list of the doc holds.
const SIZED = new Set(['heading', 'title', 'subtitle']);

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
        if (name === 'text:p' || name === 'text:h') {
            const opensItem = around.level > 0 && !around.continues && index === 0;
            readParagraph(reader, element, into, scope, {
                first: into.length === 0 && scope.flows === 0,
                free: around.level === 0 && scope.flows === 0,
                edge: opensItem ? undefined : around.text,
            });
        } else if (name === 'text:list')
            readList(reader, element, into, scope, { ...around, continues: around.continues && index === 0 });
        else if (name === 'table:table') placeTable(readTable(reader, element, scope), marginOf(reader, element), into);
        else if (name.startsWith('draw:')) {
            const figures: JSONContent[] = [];
            const after: Block[] = [];
            readDrawing(reader, element, figures, after, scope);
            if (figures.length > 0) into.push({ kind: 'block', node: figureParagraph(figures, null), quote: 0 });
            for (const block of after) into.push(block);
        } else if (INDEXES.has(name)) {
            // Eigen reads no table of contents from an odt yet, so its entries stand as text.
            reader.lost('blocks-flattened');
            readBlocks(reader, odfElements(element), into, scope, around);
        } else if (WRAPPERS.has(name) && odfAttr(element, 'text:display') !== 'none')
            readBlocks(reader, odfElements(element), into, scope, around);
    }
}

function readParagraph(reader: Reader, element: XmlElement, into: Block[], scope: Scope, place: Place): void {
    const chain = reader.styles.chain('paragraph', odfAttr(element, 'text:style-name'));
    if (chain.property('style:text-properties', 'text:display') === 'none') return;
    const { normal } = reader;
    const pieces = readText(element, reader.styles, 'collapsed', FIELDS);
    const stated = paragraphRole(element, chain);
    // In a list it is the structure of the document, whatever its size.
    const inList = place.edge !== 0;
    const bodySized = stated.type !== 'paragraph' && !inList && isBodySized(pieces, chain, normal.style.size);
    const role: Role = bodySized ? { ...stated, type: 'paragraph' } : stated;
    const { inlines, after } = readInlines(reader, pieces, textLook(chain, role, normal.style), scope);
    if (inlines.length > MAX_INLINE_NODES) throw new ApiError(413, IMPORT_MESSAGES.odt.tooLarge);
    const shown = inlines.filter((node) => node.type !== 'text' || node.text?.trim());
    // A paragraph that only anchors a text box draws an empty line, which its text now fills.
    if (inlines.length > 0 || after.length === 0) {
        const figures = shown.length > 0 && shown.every(({ type }) => isFigureFrameNode(type));
        // An empty heading is the blank line the file draws, not one of a heading's height.
        const type = role.type === 'heading' && shown.length === 0 ? 'paragraph' : role.type;
        const attrs = {
            ...(type === 'heading' && { level: role.level }),
            ...formatAttrs(chain, role, place, normal),
        };
        const node = figures
            ? figureParagraph(inlines, textAlignOf(chain))
            : { type, attrs, ...(inlines.length > 0 && { content: inlines }) };
        into.push({ kind: 'block', node, quote: role.quote });
    }
    for (const block of after) {
        quoteBlock(block, role.quote);
        into.push(block);
    }
}

// A figure or a chart alone in its paragraph stands where the paragraph's text would, but for one with a side of its
// own.
function figureParagraph(inlines: JSONContent[], textAlign: string | null): JSONContent {
    const alignment = textAlign === 'center' || textAlign === 'right' ? textAlign : 'left';
    return {
        type: 'paragraph',
        content: inlines.map((node) =>
            isFigureFrameNode(node.type) ? { ...node, attrs: { alignment, ...node.attrs } } : node,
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
        const drawn = level > MAX_LIST_LEVEL ? undefined : readListLevel(reader.styles.listLevel(style, level));
        const counts = reader.counts(style);
        const last = into.at(-1);
        const list = continues && last?.kind === 'list' && last.style === style && last.level === level;
        if (!list) counts.open(level, drawn?.start ?? 1, continues);
        return { style, drawn, counts, list: list ? last : undefined };
    };
    let { style, drawn, counts, list } = opened(own);
    for (const item of odfElements(element)) {
        const header = odfName(item) === 'text:list-header';
        if (!header && odfName(item) !== 'text:list-item') continue;
        const children = odfElements(item);
        // LibreOffice writes one list for neighbours of two styles, and names the other style on its items.
        const itemStyle = odfAttr(item, 'text:style-override') ?? own;
        if (itemStyle !== style) ({ style, drawn, counts, list } = opened(itemStyle));
        // A header draws no number, nor does an item that only opens a deeper list: both go on in the item before them.
        if (header || (children.length > 0 && children.every((child) => odfName(child) === 'text:list'))) {
            const before = into.at(-1);
            const open = before?.kind === 'list' && before.level <= level ? before.items.at(-1) : undefined;
            readBlocks(reader, children, open ?? into, scope, {
                level,
                style,
                text: drawn?.text ?? 0,
                continues: true,
            });
            continue;
        }
        const blocks: Block[] = [];
        readBlocks(reader, children, blocks, scopeInside(scope), {
            level,
            style,
            text: drawn?.text ?? 0,
            continues: false,
        });
        const [first] = blocks;
        // A heading keeps being one, which the doc's lists hold none of, and a level that draws no label is no list.
        const hoisted = first?.kind === 'block' && SIZED.has(first.node.type ?? '');
        if (!drawn || hoisted) {
            if (drawn) counts.add(level, counts.expected(level));
            for (const block of blocks) into.push(block);
            list = undefined;
            continue;
        }
        const expected = counts.expected(level);
        const value = startOf(item) ?? expected;
        counts.add(level, value);
        // The doc's list counts on by itself, so an item that states another number opens a new one.
        if (!list || value !== expected) {
            list = { ...drawn, kind: 'list', style, level, start: value, items: [] };
            into.push(list);
        }
        list.items.push(blocks);
    }
}
