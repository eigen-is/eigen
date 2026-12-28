// A zip of XML parts, as an office file is. openXmlPackage opens an uploaded one for a format's reader: it parses each
// part once, with the parser the reader hands it, and holds all it parses to one budget for the whole package. What
// names a package's parts, such as OOXML's relationships and content types, each format reads on top of this.

import { budget } from './budget';
import { ApiError } from './errors';
import type { XmlElement } from './xml';
import { XmlError } from './xml';
import type { ZipReader } from './zip';
import { openZip, ZipError } from './zip';

export type XmlPackage = {
    zip: ZipReader;
    // Parsed once, so every reader of a part shares its tree, or the error it failed with. A missing part is undefined.
    part(path: string): XmlElement | undefined;
    // An image's bytes. A damaged entry is undefined, so it costs only its picture.
    readMedia(path: string): Uint8Array | undefined;
};

// A format's words for an encrypted package, which name the application that removes the password, and for one past a
// budget.
export type PackageMessages = { passwordProtected: string; tooLarge: string };

// The bytes of the parts a package parses whole, all together. A parsed tree costs many times its text, and the
// transform process's memory limit is the backstop past this budget.
export const MAX_PACKAGE_XML_BYTES = 32 * 1024 * 1024;

// A tree costs memory per element too, however short its text, so the parts' tags have a budget of their own.
export const MAX_PACKAGE_XML_TAGS = 1_500_000;

// Each part is charged before it costs anything: its declared size, which a read never inflates past, before it is
// inflated, and its tags before it is parsed. A part past the budget refuses the whole package.
export function openXmlPackage(
    bytes: Uint8Array,
    parse: (data: Uint8Array) => XmlElement | null,
    tooLarge: string,
): XmlPackage {
    const zip = openZip(bytes);
    const parsedBytes = budget(MAX_PACKAGE_XML_BYTES, tooLarge);
    const parsedTags = budget(MAX_PACKAGE_XML_TAGS, tooLarge);
    const parsed = new Map<string, XmlElement | undefined>();
    const failed = new Map<string, unknown>();
    return {
        zip,
        part: (path) => {
            if (parsed.has(path)) return parsed.get(path);
            if (failed.has(path)) throw failed.get(path);
            try {
                const size = zip.entry(path)?.size ?? 0;
                if (!parsedBytes.affords(size)) throw new ApiError(413, tooLarge);
                const data = zip.read(path);
                // A part whose bytes don't inflate spends nothing.
                parsedBytes.charge(size);
                parsedTags.charge(data ? tagsIn(data) : 0);
                const root = (data && parse(data)) ?? undefined;
                parsed.set(path, root);
                return root;
            } catch (error) {
                failed.set(path, error);
                throw error;
            }
        },
        readMedia: (path) => optional(() => zip.read(path)),
    };
}

const LESS_THAN = 0x3c;

// The tags in a part's bytes, counted as its '<' characters.
export function tagsIn(data: Uint8Array): number {
    let tags = 0;
    for (let at = data.indexOf(LESS_THAN); at >= 0; at = data.indexOf(LESS_THAN, at + 1)) tags++;
    return tags;
}

// Reads an optional part, its XML or its entry. A damaged one is undefined, so it costs what it adds rather than the
// whole document. The budget's 413 and an out-of-memory still refuse the document.
export function optional<T>(read: () => T): T | undefined {
    try {
        return read();
    } catch (error) {
        if (error instanceof XmlError || (error instanceof ZipError && error.status === 400)) return undefined;
        throw error;
    }
}
