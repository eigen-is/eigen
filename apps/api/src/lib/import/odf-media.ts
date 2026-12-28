// The pictures an OpenDocument package holds. A frame links one by its path, and the path's extension is all that says
// its type, as the manifest often leaves it out. The readers find a picture's part here, or the media file it becomes
// with the size its crop is measured on.

import { naturalSize } from '../core/image-size';
import { IMAGE_MIME_BY_EXTENSION } from '../core/image-types';
import type { XmlElement } from '../core/xml';
import type { ZipReader } from '../core/zip';
import { odfAttr } from '../odf/odf';
import { packagePath } from '../odf/package';
import type { MediaFiles, MediaPart } from './media';
import { mediaPart, PICTURE_TYPES } from './media';

// The part a draw:image links, if it is one of `types` in the package. A picture outside the file is never fetched.
export function odfMediaPart(
    zip: ZipReader,
    href: string | undefined,
    types: ReadonlySet<string>,
): MediaPart | undefined {
    const path = packagePath(href);
    const extension = path?.slice(path.lastIndexOf('.') + 1).toLowerCase() ?? '';
    return path === undefined ? undefined : mediaPart(zip, path, IMAGE_MIME_BY_EXTENSION.get(extension), types);
}

// A media file, and the size it has by itself, in points, where its bytes tell one.
type OdfPicture = { name: string; natural: { width: number; height: number } | undefined };

// Finds the picture a frame shows. Its draw:image elements may hold one picture in several formats, best first, such as an
// SVG and its PNG: the first that comes in, of the types a slide and a sheet draw unless the document keeps others.
export function odfPictures(
    zip: ZipReader,
    files: MediaFiles,
    types: ReadonlySet<string> = PICTURE_TYPES,
): (images: XmlElement[]) => OdfPicture | undefined {
    const pictures = new Map<string, OdfPicture>();
    return (images) => {
        for (const image of images) {
            const part = odfMediaPart(zip, odfAttr(image, 'xlink:href'), types);
            const name = part && files.name(part);
            if (name === undefined) continue;
            const known = pictures.get(name);
            if (known) return known;
            const stored = files.media.findLast((file) => file.name === name);
            const picture = { name, natural: stored && naturalSize(stored.data) };
            pictures.set(name, picture);
            return picture;
        }
        return undefined;
    };
}
