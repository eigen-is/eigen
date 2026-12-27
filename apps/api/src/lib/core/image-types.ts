// The image types an office file's pictures come and go as, each with the extension of its part. An import names the
// media file it stores by them, and an export the part it writes, so the two directions read one list without importing
// each other.

// WMF and EMF are among them, though no browser or sharp draws them, so a docx import keeps such a figure, with its alt
// text, as a broken image.
export const IMAGE_EXTENSION_BY_MIME: ReadonlyMap<string, string> = new Map([
    ['image/png', 'png'],
    ['image/jpeg', 'jpeg'],
    ['image/gif', 'gif'],
    ['image/webp', 'webp'],
    ['image/svg+xml', 'svg'],
    ['image/tiff', 'tiff'],
    ['image/bmp', 'bmp'],
    ['image/x-wmf', 'wmf'],
    ['image/x-emf', 'emf'],
]);

// image/jpg is a common misspelling of a part's declared type.
export const MIME_ALIASES: ReadonlyMap<string, string> = new Map([['image/jpg', 'image/jpeg']]);

// The type of an image part by its extension, for a part the package gives no type, `jpg` included.
export const IMAGE_MIME_BY_EXTENSION: ReadonlyMap<string, string> = new Map([
    ...[...IMAGE_EXTENSION_BY_MIME].map(([mime, extension]): [string, string] => [extension, mime]),
    ['jpg', 'image/jpeg'],
]);
