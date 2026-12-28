// A doc as a file of another program gives it back: each difference the export or the import makes is named once here, so
// a round trip compares everything else exactly.

import type { JSONContent } from '@tiptap/core';
import { FLAT_CHART_LOOK, newChartSpecParts, readChartSpec } from '@workspace/lib/charts';
import { DEFAULT_NORMAL_STYLE } from '@workspace/lib/docs/eigendoc';
import { CHART_LOOK_FIELDS } from '@workspace/lib/types/chart';
import { writeMathml } from '@workspace/math';
import { readStoredEquation } from '../../lib/document/equation';
import { HEADER_CELL_LOOK, SMALL_LOOK } from '../../lib/document/looks';
import type { ImportedMedia } from '../../lib/import/media';
import { seriesIdsByPlace } from '../../scripts/office-audit';
import { buildAllFeaturesDocMedia } from './golden-documents';

export const HEADER_GREY = `#${HEADER_CELL_LOOK.fill.toLowerCase()}`;

export type Mark = NonNullable<JSONContent['marks']>[number];

// Each imported media name is the source's whose bytes it holds.
export function sourceNames(media: ImportedMedia[]): Map<string, string> {
    const sources = buildAllFeaturesDocMedia();
    return new Map(
        media.flatMap((image) => {
            const source = sources.find((item) => Buffer.from(item.data).equals(image.data));
            return source ? [[image.name, source.name]] : [];
        }),
    );
}

// The source as the import of a docx gives it back, and that of an odt but for (6) and (7). (1) The import keeps no
// comment marks and no figure comment card. (2) The writer gives a column or an image without a width the one it lays
// it out at, and an image without a height the one its ratio draws, which the import keeps (Word's extent is what Word
// drew). (3) Media are named by order, matched here by bytes. (4) Left, the default, comes back as no alignment. (5)
// Black, the default, comes back as no color. (6) The writer percent-encodes a space in an href. (7) A run of empty
// paragraphs right before a page break goes. (8) A chart is a paragraph of its own in Word, as a display equation is
// (11), and its series ids are compared by place (byPlace). (9) Small is written as its look and comes back as that
// size. (10) OMML has no slot for the typed LaTeX. (11) In Word a display equation is a paragraph of its own, and every
// piece but the last keeps the writer's no space after, so the pieces draw as one paragraph. (12) A header cell beside
// a body cell is marked by the Table Header style on its plain paragraphs, so one holding none, only quotes, code,
// headings, rules or done tasks, comes back a body cell in the header's grey. (13) A paragraph's format is what it sets
// apart from the Normal, so a value equal to the Normal's comes back as none. (14) The chart part holds the look it
// draws, so a chart's unset background, label colour and stroke come back flat. (15) The import gives every note and
// text box a fresh story id.
export function expected(
    source: JSONContent,
    imported: JSONContent | undefined,
    format: 'docx' | 'odt' = 'docx',
): JSONContent {
    const attrs = source.attrs && { ...source.attrs };
    if (attrs) {
        if (source.type === 'paragraph')
            for (const name of ['lineSpacing', 'spaceBefore', 'spaceAfter'] as const)
                if (attrs[name] === DEFAULT_NORMAL_STYLE[name]) attrs[name] = null;
        for (const name of ['colwidth', 'width', ...(source.type === 'figure' ? ['height'] : [])])
            if (name in attrs && attrs[name] === null) attrs[name] = imported?.attrs?.[name] ?? null;
        if ('commentCardId' in attrs) attrs['commentCardId'] = null;
        if (source.type === 'footnote' || source.type === 'textBox') attrs['id'] = imported?.attrs?.['id'] ?? null;
        if (attrs['textAlign'] === 'left') attrs['textAlign'] = null;
        if (source.type === 'equation') attrs['mathml'] = writeMathml(readStoredEquation(attrs).row);
        // A chart's look comes back whole, flat where it stored none, but for its seed.
        if (source.type === 'chart')
            for (const name of CHART_LOOK_FIELDS) if (name !== 'seed') attrs[name] ??= FLAT_CHART_LOOK[name];
    }
    const small = source.marks?.some((mark) => mark.type === 'small');
    const styled = source.marks?.some((mark) => mark.type === 'textStyle');
    const smallSize = (attrs: Mark['attrs']): Mark => ({
        type: 'textStyle',
        attrs: { color: null, fontFamily: null, caps: null, ...attrs, fontSize: SMALL_LOOK.sizePt },
    });
    const marks = source.marks?.flatMap((mark): Mark[] => {
        if (mark.type === 'comment') return [];
        // Small's rank is right before textStyle's, so its place in the marks is the size's.
        if (mark.type === 'small') return styled ? [] : [smallSize({})];
        if (mark.type === 'textStyle' && small) return [smallSize(mark.attrs)];
        if (format === 'docx' && mark.type === 'link' && typeof mark.attrs?.['href'] === 'string')
            return [{ ...mark, attrs: { ...mark.attrs, href: mark.attrs['href'].replaceAll(' ', '%20') } }];
        if (mark.type === 'textStyle' && mark.attrs?.['color'] === '#000000') {
            return mark.attrs['fontFamily'] ? [{ ...mark, attrs: { ...mark.attrs, color: null } }] : [];
        }
        return [mark];
    });
    const mixed = source.type === 'tableRow' && source.content?.some((cell) => cell.type === 'tableCell');
    const kept = source.content
        ?.filter((_, index, siblings) => format === 'odt' || !blankBeforeBreak(siblings, index))
        .flatMap(splitAtOwnParagraphs)
        .map((child) =>
            mixed && child.type === 'tableHeader' && !child.content?.some(isPlain) ? asBodyCell(child) : child,
        );
    const content = kept?.map((child, index) => expected(child, imported?.content?.[index], format));
    return {
        ...source,
        ...(attrs && { attrs }),
        ...(marks && (marks.length > 0 ? { marks } : { marks: undefined })),
        ...(content && { content }),
    };
}

const isPlain = (block: JSONContent): boolean =>
    ['paragraph', 'bulletList', 'orderedList'].includes(block.type ?? '') ||
    (block.type === 'taskList' && !!block.content?.some((item) => !item.attrs?.['checked']));

export const asBodyCell = (cell: JSONContent): JSONContent => ({
    ...cell,
    type: 'tableCell',
    attrs: { ...cell.attrs, backgroundColor: cell.attrs?.['backgroundColor'] ?? HEADER_GREY },
});

const isOwnParagraph = (node: JSONContent) =>
    node.type === 'chart' || (node.type === 'equation' && node.attrs?.['display'] === true);

function splitAtOwnParagraphs(node: JSONContent): JSONContent[] {
    if (!node.content?.some(isOwnParagraph)) return [node];
    const pieces: JSONContent[][] = [[]];
    for (const child of node.content) {
        if (isOwnParagraph(child)) pieces.push([child], []);
        else pieces.at(-1)?.push(child);
    }
    return pieces
        .filter((piece) => piece.length > 0)
        .map((content, index, all) =>
            index < all.length - 1
                ? { ...node, attrs: { ...node.attrs, spaceAfter: 0 }, content }
                : { ...node, content },
        );
}

function blankBeforeBreak(siblings: JSONContent[], index: number): boolean {
    const next = siblings
        .slice(index)
        .find((sibling) => sibling.type !== 'paragraph' || (sibling.content ?? []).length > 0);
    return siblings[index]?.type === 'paragraph' && next?.type === 'pageBreak';
}

export function withSourceNames(node: JSONContent, names: Map<string, string>): JSONContent {
    const mediaName = node.attrs?.['mediaName'];
    return {
        ...node,
        ...(typeof mediaName === 'string' && {
            attrs: { ...node.attrs, mediaName: names.get(mediaName) ?? mediaName },
        }),
        ...(node.content && { content: node.content.map((child) => withSourceNames(child, names)) }),
    };
}

// A series id is identity, not content, and the writer writes none, so a chart's parts compare with its ids by place.
export function byPlace(node: JSONContent): JSONContent {
    const { spec } = node.type === 'chart' ? readChartSpec(node.attrs ?? {}) : { spec: null };
    return {
        ...node,
        ...(spec && { attrs: { ...node.attrs, ...newChartSpecParts(seriesIdsByPlace(spec)) } }),
        ...(node.content && { content: node.content.map(byPlace) }),
    };
}

// JSON round trips drop undefined keys, so both sides compare as stored.
export const stored = (json: JSONContent): JSONContent => JSON.parse(JSON.stringify(json));
