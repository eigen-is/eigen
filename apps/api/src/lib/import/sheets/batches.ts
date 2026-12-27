// The bytes of an XML part too large to parse whole, such as a sheet's rows: how long a batch of them is, what the
// parts of one workbook may cost to parse, and the few tags a reader finds in the bytes to cut a part before any of it
// is parsed. Bun has no streaming XML. A reader of a spreadsheet format makes its own cut with these.

import type { Budget } from '../../core/budget';
import { budget } from '../../core/budget';
import { MAX_PACKAGE_XML_BYTES, MAX_PACKAGE_XML_TAGS, tagsIn } from '../../core/xml-package';

// A batch's length of children past its first; a batch is at least as long as the start tags it repeats, so a part
// parses in at most twice its length.
export const BATCH_BYTES = 1024 * 1024;

// A batch ends at the first child past BATCH_BYTES, so one long row is a batch of its own, parsed as one tree: past this
// it is refused.
export const MAX_BATCH_BYTES = 12 * 1024 * 1024;

// A node costs its parse and its memory whatever it emits, so a file of empty cells or strings is refused before any
// is read.
export const MAX_ELEMENTS = 16_000_000;

export type ReadBudget = {
    // MAX_ELEMENTS: charged by what is parsed, and spent by placing a chart or a picture, which past it is left out, not
    // the workbook.
    elements: Budget;
    // Called with a part about to be parsed whole outside the package's part(), such as a sheet past its grid, against
    // the package budget's values of its own across the parts. Throws past it.
    chargeWhole(text: Uint8Array): void;
};

export function readBudget(tooLarge: string): ReadBudget {
    const wholeBytes = budget(MAX_PACKAGE_XML_BYTES, tooLarge);
    const wholeTags = budget(MAX_PACKAGE_XML_TAGS, tooLarge);
    return {
        elements: budget(MAX_ELEMENTS, tooLarge),
        chargeWhole(text) {
            wholeBytes.charge(text.length);
            wholeTags.charge(tagsIn(text));
        },
    };
}

export const LESS_THAN = 0x3c;
const GREATER_THAN = 0x3e;
export const SLASH = 0x2f;
const QUOTES = new Set([0x22, 0x27]);
const SPACES = new Set([0x20, 0x09, 0x0a, 0x0d]);
// Whitespace, `/` or `>` ends a name, so `<rows` is no `<row`.
export const NAME_ENDS = new Set([...SPACES, SLASH, GREATER_THAN]);

// A '<' that opens an element, a comment or an instruction; an end tag adds no node.
export function elementsIn(text: Uint8Array): number {
    let elements = 0;
    // A plain walk: a call to indexOf per '<' costs more than it saves on a part of empty elements.
    for (let at = 0; at < text.length; at++) if (text[at] === LESS_THAN && text[at + 1] !== SLASH) elements++;
    return elements;
}

// Past a BOM, the XML declaration, comments and processing instructions; -1 for anything else, a DOCTYPE or UTF-16
// say, which a whole parse reads or refuses.
export function rootStart(text: Buffer): number {
    let at = text[0] === 0xef && text[1] === 0xbb && text[2] === 0xbf ? 3 : 0;
    while (at < text.length) {
        if (SPACES.has(text[at])) at++;
        else if (text[at] !== LESS_THAN) return -1;
        else if (text[at + 1] === 0x3f) at = skipPast(text, '?>', at + 2);
        else if (text.toString('latin1', at, at + 4) === '<!--') at = skipPast(text, '-->', at + 4);
        else return text[at + 1] === 0x21 ? -1 : at;
    }
    return -1;
}

export function skipPast(text: Buffer, close: string, from: number): number {
    const end = text.indexOf(close, from);
    return end < 0 ? text.length : end + close.length;
}

// The start tag at `at`, to past its `>`; an attribute value may hold `>`. One that ends in `/>` is an empty element.
export function startTag(
    text: Buffer,
    at: number,
): { at: number; end: number; name: string; isEmpty: boolean } | undefined {
    if (at < 0) return undefined;
    let quote: number | undefined;
    for (let index = at + 1; index < text.length; index++) {
        const byte = text[index];
        if (quote !== undefined) {
            if (byte === quote) quote = undefined;
        } else if (QUOTES.has(byte)) quote = byte;
        else if (byte === LESS_THAN) return undefined;
        else if (byte === GREATER_THAN) {
            let nameEnd = at + 1;
            while (nameEnd < index && !NAME_ENDS.has(text[nameEnd])) nameEnd++;
            const name = text.toString('utf8', at + 1, nameEnd);
            return { at, end: index + 1, name, isEmpty: text[index - 1] === SLASH };
        }
    }
    return undefined;
}
