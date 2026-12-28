// The numbers an odt gives its lists: what a level of a list style draws before an item, and the count each list goes
// on from. OpenDocument counts by the list style, so a list that says it continues picks up where the last one of its
// style stopped, but for a level inside an item that came after it, which starts again.

import type { XmlElement } from '../../../core/xml';
import { NUMBER_FORMATS, odfAttr, odfChild, odfName, odfWork, readLength } from '../../../odf/odf';

// `type` is the doc's own for a numbered level, and undefined for a bullet. `text` is where its items' text starts, in
// points, and 0 where the file doesn't say.
export type ListLevel = { type: string | undefined; start: number; text: number };

// A level with no number format draws nothing before its items, so they are no list. A level the file doesn't define
// draws a bullet.
export function readListLevel(level: XmlElement | undefined): ListLevel | undefined {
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
    if (!format) return undefined;
    return {
        ...bullet,
        // A format of another script, such as the Chinese one, draws as plain numbers.
        type: NUMBER_FORMATS.has(format) ? format : '1',
        start: startOf(level) ?? 1,
    };
}

// The number a level or an item states. A larger one than Word counts to would make no list the editor could number.
export function startOf(element: XmlElement): number | undefined {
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
};

export type ListCounts = (style: string | undefined) => StyleCounts;

export function listCounts(): ListCounts {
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
