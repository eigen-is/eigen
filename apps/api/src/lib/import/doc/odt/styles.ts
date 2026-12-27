// What an odt paragraph is to the doc, off the styles it names: a heading and its level, how deep it is quoted, and
// the look those roles draw by themselves, which no mark then carries.

import { MAX_HEADING_LEVEL } from '@workspace/lib/docs/eigendoc';
import type { XmlElement } from '../../../core/xml';
import { nodeLook } from '../../../document/looks';
import { odfAttr, odfName, readCount } from '../../../odf/odf';
import type { StyleChain } from '../../../odf/styles';
import { readTextProperties } from '../../../odf/text';

// Each quote nests a node, and deep nesting overflows the transform process's stack.
const MAX_QUOTE_DEPTH = 8;

// LibreOffice's Quotations, whose deeper levels and headings Eigen's own files number, and Word's two quotes, which it
// writes in the language it runs in.
const QUOTATIONS = /^quotations(?: (\d+))?(?: heading \d)?$/;
const QUOTES = new Set([
    'quote',
    'intense quote',
    'citaat',
    'duidelijk citaat',
    'citation',
    'citation intense',
    'zitat',
    'intensives zitat',
]);

// 0 for a paragraph no style of its chain quotes.
export function quoteDepth(chain: StyleChain): number {
    for (const { name } of chain.styles) {
        const key = name.toLowerCase();
        const quotations = key.match(QUOTATIONS);
        if (quotations) return Math.min(Number(quotations[1] ?? 1), MAX_QUOTE_DEPTH);
        if (QUOTES.has(key)) return 1;
    }
    return 0;
}

// The outline level the element states or, on a plain paragraph, the nearest of its styles that is a heading's.
export function headingLevel(element: XmlElement, chain: StyleChain): number | undefined {
    if (odfName(element) === 'text:h') return heldLevel(odfAttr(element, 'text:outline-level') ?? '1');
    for (const { name, element: style } of chain.styles) {
        const stated = odfAttr(style, 'style:default-outline-level') ?? name.match(/^heading (\d+)$/i)?.[1];
        if (stated !== undefined) return heldLevel(stated);
    }
    return undefined;
}

// An empty level says that the style is no heading, whatever its parent is.
function heldLevel(level: string): number | undefined {
    return level === '' ? undefined : Math.min(readCount(level), MAX_HEADING_LEVEL);
}

// What the paragraph's styles give its text, and whether its node draws italic by itself, where the mark draws upright.
export type TextLook = { bold: boolean; italic: boolean; drawnItalic: boolean };

// A heading's and a quote's named style is the look of the node itself, so there only what the place states counts.
export function textLook(chain: StyleChain, level: number | undefined, quote: number): TextLook {
    const { bold, italic } = readTextProperties(level !== undefined || quote > 0 ? chain.direct : chain);
    const drawnItalic = level !== undefined && !!nodeLook('heading', level).italic;
    return { bold: bold ?? false, italic: italic ?? drawnItalic, drawnItalic };
}
