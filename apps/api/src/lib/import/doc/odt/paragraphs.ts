// The odt reader's walk through a flow of blocks: the body, a header, a table cell or a text box. Each paragraph,
// heading, list and table becomes a block, and what only wraps blocks, such as a section, is read through. A list keeps
// the nesting the file gives it, and goes on in the list before it where the file says that it continues.

import type { JSONContent } from '@tiptap/core';
import type { PageSetup } from '@workspace/lib/docs/eigendoc';
import { isFigureFrameNode, ptToPx } from '@workspace/lib/docs/eigendoc';
import type { Budget } from '../../../core/budget';
import { ApiError } from '../../../core/errors';
import type { XmlElement } from '../../../core/xml';
import { CODE_LOOK, TASK_DONE_LOOK } from '../../../document/looks';
import { lowlight } from '../../../document/lowlight';
import type { LossCounter } from '../../../document/transform/protocol';
import { odfAttr, odfElements, odfName, readCount } from '../../../odf/odf';
import type { OdfPackage } from '../../../odf/package';
import type { OdfStyles, StyleChain } from '../../../odf/styles';
import type { TextPiece } from '../../../odf/text';
import { readText } from '../../../odf/text';
import { IMPORT_MESSAGES } from '../../messages';
import type { odfPictures } from '../../odf-media';
import { MAX_INLINE_NODES } from '../blocks';
import { isLightNeutral, markColor } from '../colors';
import { isFigureOnly, isFrameOnly, isInFlowFigure } from '../figures';
import { dropOwn, isSmallPrint } from '../marks';
import { openingCheckbox, trimStart } from '../tasks';
import type { Block, ParagraphBlock } from './assemble';
import {
    assembleBlocks,
    captionOf,
    isPageBreak,
    placePageBreak,
    placeTable,
    placeTask,
    quoteBlock,
    quoteOf,
} from './assemble';
import { readDrawing } from './drawings';
import type { ListCounts, ListLevel, StyleCounts } from './numbering';
import { LIST_LEVELS, labelOf, readListLevel, startOf } from './numbering';
import { FIELDS, readInlines } from './runs';
import type { Edges, Normal, Place, Role, TextLook } from './styles';
import {
    firstStated,
    fontSizeOf,
    formatAttrs,
    isBodySized,
    paragraphRole,
    readBreaks,
    readEdges,
    spaceBeforeOf,
    textAlignOf,
    textLook,
} from './styles';
import { marginOf, readTable } from './tables';

export type Reader = {
    pkg: OdfPackage;
    styles: OdfStyles;
    picture: ReturnType<typeof odfPictures>;
    counts: ListCounts;
    // The numbers the headings have reached.
    outline: StyleCounts;
    normal: Normal;
    page: PageSetup;
    // The text column's width.
    columnPx: number;
    // Charged for what a repeated column, cell or row adds to the doc, before it is made.
    repeats: Budget;
    publicOrigin: string | undefined;
    lost: LossCounter['lost'];
};

// Whether a flow is the document's or a header's or footer's, the tables and the flows of any kind around it, the width in
// px and the fill of the cell or box that holds it, whether that is a text box or a frame, and the space in px before the
// paragraph a drawing hangs from.
export type Scope = {
    story: 'body' | 'band';
    tables: number;
    flows: number;
    room: number | undefined;
    fill?: string;
    box?: true;
    spaceBefore?: number;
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

// A deeper list is read as its paragraphs.
const UNDRAWN: ListLevel = { type: '', start: 1, text: 0 };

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
    // An empty paragraph that ends the flow is there for the break before it.
    const last = blocks.at(-1);
    if (isPageBreak(blocks.at(-2)) && last?.kind === 'block' && last.node.type === 'paragraph' && !last.node.content)
        blocks.pop();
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
        else if (name === 'table:table') {
            const tables = readTable(reader, element, scope);
            const { before, after } = readBreaks(
                reader.styles.chain('table', odfAttr(element, 'table:style-name')),
                'style:table-properties',
            );
            const paged = scope.story === 'body';
            if (paged && before && into.length > 0 && !isPageBreak(into.at(-1))) tables.unshift({ type: 'pageBreak' });
            if (paged && after) tables.push({ type: 'pageBreak' });
            placeTable(tables, marginOf(reader, element), into);
        } else if (name.startsWith('draw:')) {
            const figures: JSONContent[] = [];
            const after: Block[] = [];
            readDrawing(reader, element, figures, after, scope);
            if (figures.length > MAX_INLINE_NODES) throw new ApiError(413, IMPORT_MESSAGES.odt.tooLarge);
            if (figures.length > 0) into.push({ kind: 'block', node: figureParagraph(figures, null, {}), quote: 0 });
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
    const edges = readEdges(chain);
    // A header starts no page.
    const paged = scope.story === 'body';
    const pieces = readText(element, reader.styles, 'collapsed', FIELDS);
    const role = paragraphRole(element, chain);
    if (paged && edges.breaks.before && !place.first) placePageBreak(role.quote, into);
    // An item's text takes its look from the list.
    const fill = place.edge === undefined ? undefined : edges.fill;
    const code = codeOf(reader, pieces, textLook(chain, role, reader.normal.style), role, fill);
    // Its break ends what floats beside the text above.
    if (role.type === 'spacer' && pieces.every(({ kind }) => kind === 'break'))
        into.push({ kind: 'spacer', quote: role.quote });
    else if (code === undefined) readTextblock(reader, element, { chain, edges, pieces, role }, into, scope, place);
    else pushCode(code, role, edges, into);
    if (paged && edges.breaks.after) placePageBreak(role.quote, into);
}

type Paragraph = { chain: StyleChain; edges: Edges; pieces: readonly TextPiece[]; role: Role };

function readTextblock(
    reader: Reader,
    element: XmlElement,
    { chain, edges, pieces, role: stated }: Paragraph,
    into: Block[],
    scope: Scope,
    place: Place,
): void {
    const { normal } = reader;
    const label = place.edge === 0 ? outlineLabel(reader, element, chain, stated) : '';
    // A numbered heading is the structure of the document whatever its size, and so is one in a list.
    const isBody =
        SIZED.has(stated.type) && place.edge === 0 && !label && isBodySized(pieces, chain, normal.style.size);
    const role: Role =
        isBody || stated.type === 'codeBlock' || stated.type === 'spacer' ? { ...stated, type: 'paragraph' } : stated;
    const look = textLook(chain, role, normal.style);
    const { inlines, after } = readInlines(reader, pieces, look, {
        ...scope,
        spaceBefore: ptToPx(spaceBeforeOf(chain)),
    });
    if (label) inlines.unshift({ type: 'text', text: label });
    if (inlines.length > MAX_INLINE_NODES) throw new ApiError(413, IMPORT_MESSAGES.odt.tooLarge);
    const task = takeCheckbox(inlines);
    if (task || role.done) for (const node of inlines) dropDoneLook(node);
    const shown = inlines.filter((node) => node.type !== 'text' || node.text?.trim());
    // A paragraph that only anchors a text box draws an empty line, which its text now fills.
    if (inlines.length > 0 || after.length === 0) {
        // An empty heading is the blank line the file draws, not one of a heading's height, and a task is no heading.
        const isPlain = role.type === 'heading' && (shown.length === 0 || task !== undefined);
        const type = isPlain ? 'paragraph' : role.type;
        const at = task === undefined ? place : { ...place, free: false, edge: undefined };
        const attrs = { ...(type === 'heading' && { level: role.level }), ...formatAttrs(chain, role, at, normal) };
        const node = isFrameOnly(inlines)
            ? figureParagraph(inlines, textAlignOf(chain), attrs)
            : edges.ruled && shown.length === 0 && after.length === 0
              ? { type: 'horizontalRule' }
              : { type, attrs, ...(inlines.length > 0 && { content: inlines }) };
        const isSmall = () =>
            pieces.every(
                (piece) =>
                    piece.kind !== 'text' ||
                    isSmallPrint(fontSizeOf({ ...look.around, ...piece.properties }), normal.style.size),
            );
        const caption = type === 'paragraph' && task === undefined && (role.caption || (scope.box && isSmall()));
        const block: ParagraphBlock = { kind: 'block', node, quote: role.quote, task, ...(caption && { caption }) };
        if (role.caption && after.length === 0 && takesCaption(into.at(-1), block)) return;
        if (task === undefined || place.edge === undefined) into.push(block);
        else placeTask(block, task, into);
    }
    for (const block of after) {
        quoteBlock(block, role.quote);
        into.push(block);
    }
}

// The text of a paragraph that is code: in a style of code or on a light gray, and all of it in a monospace font. An
// empty one is a line of it by the font it would have.
function codeOf(
    { styles }: Reader,
    pieces: readonly TextPiece[],
    { around }: TextLook,
    { type }: Role,
    fill: string | undefined,
): string | undefined {
    if (type !== 'codeBlock' && !(type === 'paragraph' && isLightNeutral(fill))) return undefined;
    let text = '';
    const fonts = new Set<string | undefined>();
    for (const piece of pieces) {
        if (piece.kind === 'object') return undefined;
        text += piece.kind === 'break' ? '\n' : piece.text;
        if (piece.kind === 'text' && piece.text.trim()) fonts.add(piece.properties.font ?? around.font);
    }
    if (fonts.size === 0) fonts.add(around.font);
    return [...fonts].every((font) => font && styles.bundledFont(font) === CODE_LOOK.font) ? text : undefined;
}

// Other programs give each line of code a paragraph.
function pushCode(text: string, { language, quote }: Role, { joins, breaks }: Edges, into: Block[]): void {
    const known = language && lowlight.registered(language) ? language : null;
    const last = into.at(-1);
    const open =
        last?.kind === 'block' && last.node.type === 'codeBlock' && last.quote === quote ? last.node : undefined;
    if (open && joins && !breaks.before && open.attrs?.['language'] === known)
        open.content = [{ type: 'text', text: `${open.content?.[0]?.text ?? ''}\n${text}` }];
    else {
        const content = text ? [{ type: 'text', text }] : [];
        into.push({ kind: 'block', node: { type: 'codeBlock', attrs: { language: known }, content }, quote });
    }
}

// The number of a heading the document's outline counts. A list style of its own, or an empty one, takes it out.
function outlineLabel(reader: Reader, element: XmlElement, chain: StyleChain, { type }: Role): string {
    if (type !== 'heading' || odfName(element) !== 'text:h') return '';
    if (odfAttr(element, 'text:is-list-header') === 'true') return '';
    if (firstStated(chain, 'style:list-style-name') !== undefined) return '';
    const { styles, outline } = reader;
    const level = readCount(odfAttr(element, 'text:outline-level'), LIST_LEVELS);
    const style = styles.outlineLevel(level);
    if (!style) return '';
    const start = startOf(style) ?? 1;
    outline.open(level, start, odfAttr(element, 'text:restart-numbering') !== 'true');
    outline.add(level, startOf(element) ?? outline.expected(level));
    return labelOf(level, styles.outlineLevel, outline);
}

// A checkbox before the text makes the paragraph a task, which draws its own.
function takeCheckbox(inlines: JSONContent[]): boolean | undefined {
    const index = inlines.findIndex(({ type, text }) => type !== 'text' || text?.trim());
    const opener = inlines[index];
    const box = opener?.type === 'text' ? openingCheckbox(opener.text ?? '') : undefined;
    if (!opener || !box) return undefined;
    opener.text = box.rest;
    inlines.splice(0, index);
    trimStart(inlines);
    return box.checked;
}

const DONE_COLOR = markColor(TASK_DONE_LOOK.color);

function dropDoneLook(node: JSONContent): void {
    if (node.marks) node.marks = node.marks.filter(({ type }) => type !== 'strike');
    dropOwn(node, 'color', DONE_COLOR);
}

// A figure or a chart alone in its paragraph stands where the paragraph's text would, but for one with a side of its
// own.
function figureParagraph(
    inlines: JSONContent[],
    textAlign: string | null,
    { spaceBefore, spaceAfter, indentLeft, indentRight }: Record<string, string | number | null>,
): JSONContent {
    const alignment = textAlign === 'center' || textAlign === 'right' ? textAlign : 'left';
    return {
        type: 'paragraph',
        attrs: { spaceBefore, spaceAfter, indentLeft, indentRight },
        content: inlines.map((node) =>
            isFigureFrameNode(node.type) && !node.attrs?.['layout']
                ? { ...node, attrs: { alignment, ...node.attrs } }
                : node,
        ),
    };
}

// Gives a picture or a chart alone in its paragraph the caption that follows it, if it has none.
function takesCaption(above: Block | undefined, caption: ParagraphBlock): boolean {
    const text = captionOf([caption]);
    if (above?.kind !== 'block' || above.quote !== caption.quote || !text) return false;
    const inlines = above.node.content ?? [];
    const [figure, second] = inlines.filter(isInFlowFigure);
    if (!figure?.attrs || second || !isFigureOnly(inlines)) return false;
    if (figure.attrs['layout'] || figure.attrs['caption']) return false;
    figure.attrs['caption'] = text;
    return true;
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
        const drawn = level > LIST_LEVELS ? UNDRAWN : readListLevel(reader.styles.listLevel(style, level));
        const counts = reader.counts(style);
        const last = into.at(-1);
        const list = continues && last?.kind === 'list' && last.style === style && last.level === level;
        if (!list) counts.open(level, drawn.start, continues);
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
            readBlocks(reader, children, open ?? into, scope, { level, style, text: drawn.text, continues: true });
            continue;
        }
        const blocks: Block[] = [];
        const place = { level, style, text: drawn.text, continues: false };
        readBlocks(reader, children, blocks, scopeInside(scope), place);
        // The item that starts a page numbers after the break, which ends what is before it.
        if (isPageBreak(blocks[0])) {
            blocks.shift();
            if (into.length > 0 || scope.flows > 0) placePageBreak(quoteOf(blocks[0]), list?.items.at(-1) ?? into);
        }
        const [first] = blocks;
        const opener = first?.kind === 'block' ? first : undefined;
        const expected = counts.expected(level);
        const value = startOf(item) ?? expected;
        const isTask = opener?.task !== undefined;
        if (drawn.type !== '') counts.add(level, value);
        // A heading keeps being one, which the doc's lists hold none of, with its number as text, and a level that draws
        // no label is no list but one of tasks.
        if (!isTask && (drawn.type === '' || SIZED.has(opener?.node.type ?? ''))) {
            const label = labelOf(level, (at) => reader.styles.listLevel(style, at), counts);
            if (opener && label) opener.node.content = [{ type: 'text', text: label }, ...(opener.node.content ?? [])];
            for (const block of blocks) into.push(block);
            list = undefined;
            continue;
        }
        // The doc's list counts on by itself, so an item that states another number opens a new one.
        if (!list || value !== expected || !!list.done !== isTask) {
            list = { ...drawn, kind: 'list', style, level, start: value, items: [], ...(isTask && { done: [] }) };
            into.push(list);
        }
        list.items.push(blocks);
        list.done?.push(!!opener?.task);
    }
}
