// The cap on the body text search indexes per file, and how a collector keeps to it. The transform process collects the
// text of a doc or a sheet, and the main thread that of a chat, a board or a .vcf. Both import this module, which
// loads neither one's readers.

import { truncateToBytes } from '@workspace/lib/validation';

// UTF-8 bytes: a document's substance, without one huge file dominating the index.
export const CONTENT_INDEX_MAX_BYTES = 100_000;

export type CappedText = { parts: string[]; bytes: number };

// Adds a text, cut to the room left with its one-character separator, and answers whether there is room for more.
export function appendCapped(out: CappedText, text: string): boolean {
    const separator = out.parts.length > 0 ? 1 : 0;
    const remaining = CONTENT_INDEX_MAX_BYTES - out.bytes - separator;
    if (remaining <= 0) return false;
    const fitting = truncateToBytes(text, remaining);
    out.parts.push(fitting);
    out.bytes += separator + Buffer.byteLength(fitting);
    return out.bytes < CONTENT_INDEX_MAX_BYTES;
}
