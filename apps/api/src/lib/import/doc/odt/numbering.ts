// The odt reader's lists, nested as the file nests them, and their numbers: what a level of a list style draws before an
// item, and the count each list goes on from. OpenDocument counts by the list style, so a list that says it continues
// picks up where the last one of its style stopped, but for a level inside an item that came after it, which starts
// again.

import type { XmlElement } from '../../../core/xml';
import { spellListNumber } from '../../../document/list-number';
import {
    NUMBER_FORMATS,
    odfAttr,
    odfChild,
    odfElements,
    odfName,
    odfWork,
    readCount,
    readLength,
} from '../../../odf/odf';
import type { StyleChain } from '../../../odf/styles';
import type { Block } from './assemble';
import { isPageBreak, placePageBreak, quoteOf } from './assemble';
import type { Reader, Scope } from './package';
import { readBlocks, scopeInside } from './paragraphs';
import type { Role } from './styles';
import { firstStated } from './styles';

// The list a nested one stands in, and where the text of its items starts, in points. `continues` says that what is read
// goes on in the item before it, so the first list in it goes on too.
export type Around = { level: number; style: string | undefined; text: number; continues: boolean };

// A deeper list is read as its paragraphs.
const UNDRAWN: ListLevel = { type: '', start: 1, text: 0 };

// The nodes no list of the doc holds.
export const UNLISTED = new Set(['heading', 'title', 'subtitle']);

export function readList(reader: Reader, element: XmlElement, into: Block[], scope: Scope, around: Around): void {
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
        if (!isTask && (drawn.type === '' || UNLISTED.has(opener?.node.type ?? ''))) {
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

// `type` is the doc's own for a numbered level, undefined for a bullet and empty for one that draws nothing before its
// items. `text` is where its items' text starts, in points, and 0 where the file doesn't say.
export type ListLevel = { type: string | undefined; start: number; text: number };

// A level the file doesn't define draws a bullet.
function readListLevel(level: XmlElement | undefined): ListLevel {
    if (!level) return { type: undefined, start: 1, text: 0 };
    const properties = odfChild(level, 'style:list-level-properties');
    const label = properties && odfChild(properties, 'style:list-level-label-alignment');
    const text = label
        ? readLength(odfAttr(label, 'fo:margin-left'))
        : (readLength(properties && odfAttr(properties, 'text:space-before')) ?? 0) +
          (readLength(properties && odfAttr(properties, 'text:min-label-width')) ?? 0);
    const bullet = { type: undefined, start: 1, text: text ?? 0 };
    if (odfName(level) !== 'text:list-level-style-number') return bullet;
    const format = odfAttr(level, 'style:num-format');
    return {
        ...bullet,
        // A format of another script, such as the Chinese one, draws as plain numbers.
        type: !format || NUMBER_FORMATS.has(format) ? (format ?? '') : '1',
        start: startOf(level) ?? 1,
    };
}

// The number a level or an item states. A larger one than Word counts to would make no list the editor could number.
function startOf(element: XmlElement): number | undefined {
    const value = odfAttr(element, 'text:start-value');
    return value !== undefined && /^\d{1,5}$/.test(value) ? Number(value) : undefined;
}

// The numbers the lists of one style have reached, by level.
export type StyleCounts = {
    // A list starts at the level: from `start`, unless it goes on from the last one there.
    open(level: number, start: number, continues: boolean): void;
    // The number the next item there would take, and the item itself, which may state another.
    expected(level: number): number;
    add(level: number, value: number): void;
    // The number of the last item there, if any.
    reached(level: number): number | undefined;
};

// The levels LibreOffice's lists have.
export const LIST_LEVELS = 10;

export type ListCounts = (style: string | undefined) => StyleCounts;

// For a flow whose lists and headings count on their own.
export const freshCounts = () => ({ counts: listCounts(), outline: listCounts()(undefined) });

function listCounts(): ListCounts {
    const styles = new Map<string | undefined, StyleCounts>();
    // Of every style, by level.
    const items: number[] = [];
    const above = (level: number) => items.slice(0, level).reduce((sum, count) => sum + (count ?? 0), 0);
    const styleCounts = (): StyleCounts => {
        // The last number per level, and how many items stood on the levels above it then.
        const last: { value: number; above: number }[] = [];
        return {
            open: (level, start, continues) => {
                if (!continues || last[level]?.above !== above(level))
                    last[level] = { value: start - 1, above: above(level) };
            },
            expected: (level) => (last[level]?.value ?? 0) + 1,
            add: (level, value) => {
                last[level] = { value, above: above(level) };
                items[level] = (items[level] ?? 0) + 1;
            },
            reached: (level) => last[level]?.value,
        };
    };
    return (style) => {
        // A list inside another takes that one's style without reading its name again.
        odfWork.charge(style?.length ?? 0);
        const counts = styles.get(style) ?? styleCounts();
        styles.set(style, counts);
        return counts;
    };
}

// The number of a heading the document's outline counts. A list style of its own, or an empty one, takes it out.
export function outlineLabel(reader: Reader, element: XmlElement, chain: StyleChain, { type }: Role): string {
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

// A bullet in a symbol font's own area, which only that font draws.
const SYMBOL = /[\uf000-\uf0ff]/;

// What a level draws before an item, for a heading, which has no number of its own in the doc and keeps it as text.
function labelOf(level: number, levelStyle: (level: number) => XmlElement | undefined, counts: StyleCounts): string {
    const own = levelStyle(level);
    if (!own) return '';
    if (odfName(own) === 'text:list-level-style-bullet')
        return `${(odfAttr(own, 'text:bullet-char') ?? '•').replace(SYMBOL, '•')} `;
    if (!odfAttr(own, 'style:num-format')) return '';
    const numbers: string[] = [];
    for (let at = level - readCount(odfAttr(own, 'text:display-levels'), level) + 1; at <= level; at++) {
        const style = levelStyle(at);
        const format = style && odfAttr(style, 'style:num-format');
        if (format) numbers.push(spellListNumber(counts.reached(at) ?? startOf(style) ?? 1, format));
    }
    const label = `${odfAttr(own, 'style:num-prefix') ?? ''}${numbers.join('.')}${odfAttr(own, 'style:num-suffix') ?? ''}`;
    // A large number in letters is thousands of them.
    odfWork.charge(label.length);
    return `${label} `;
}
