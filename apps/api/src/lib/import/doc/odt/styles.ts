// What an odt paragraph is to the doc, off the styles it names: a heading and its level, how deep it is quoted, and
// the look those roles draw by themselves, which no mark then carries. Many paragraphs name one style, so what a style
// alone decides is worked out once.

import { MAX_HEADING_LEVEL } from '@workspace/lib/docs/eigendoc';
import type { XmlElement } from '../../../core/xml';
import { nodeLook } from '../../../document/looks';
import { odfAttr, odfName, readCount } from '../../../odf/odf';
import type { OdfStyle, StyleChain } from '../../../odf/styles';
import { readTextProperties } from '../../../odf/text';
import type { Reader } from './paragraphs';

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

// `read` with each answer kept, since every word of a small file can name one long style or link.
export function oncePer<K, V>(read: (key: K) => V): (key: K) => V {
    const answers = new Map<K, { value: V }>();
    return (key) => {
        const answer = answers.get(key) ?? { value: read(key) };
        answers.set(key, answer);
        return answer.value;
    };
}

// How deep a style quotes its paragraphs and the heading it makes them, each undefined where its parent decides.
export type StyleRole = { quote: number | undefined; level: number | 'none' | undefined };

export function styleRole({ name, element }: OdfStyle): StyleRole {
    const key = name.toLowerCase();
    const quotations = key.match(QUOTATIONS);
    const level = odfAttr(element, 'style:default-outline-level') ?? key.match(/^heading (\d+)$/)?.[1];
    return {
        quote: quotations ? Math.min(Number(quotations[1] ?? 1), MAX_QUOTE_DEPTH) : QUOTES.has(key) ? 1 : undefined,
        level: level === undefined ? undefined : heldLevel(level),
    };
}

// An empty level says that the style is no heading, whatever its parent is.
function heldLevel(level: string): number | 'none' {
    return level === '' ? 'none' : Math.min(readCount(level), MAX_HEADING_LEVEL);
}

// How deep the paragraph is quoted, 0 for not at all, and the level of the heading it is. The nearest of its styles that
// says so decides, but a heading element states its own level.
export function paragraphRole(
    { roleOf }: Reader,
    element: XmlElement,
    { styles }: StyleChain,
): { quote: number; level: number | undefined } {
    const roles = styles.map(roleOf);
    const level =
        odfName(element) === 'text:h'
            ? heldLevel(odfAttr(element, 'text:outline-level') ?? '1')
            : roles.find((role) => role.level !== undefined)?.level;
    return {
        quote: roles.find((role) => role.quote !== undefined)?.quote ?? 0,
        level: level === 'none' ? undefined : level,
    };
}

// What the paragraph's styles give its text, and whether its node draws italic by itself, where the mark draws upright.
export type TextLook = { bold: boolean; italic: boolean; drawnItalic: boolean };

// A heading's and a quote's named style is the look of the node itself, so there only what the place states counts.
export function textLook(chain: StyleChain, level: number | undefined, quote: number): TextLook {
    const { bold, italic } = readTextProperties(level !== undefined || quote > 0 ? chain.direct : chain);
    const drawnItalic = level !== undefined && !!nodeLook('heading', level).italic;
    return { bold: bold ?? false, italic: italic ?? drawnItalic, drawnItalic };
}
