// The picture parts an OpenDocument package holds. A frame links one by its path, and the path's extension is all that
// says its type, as the manifest often leaves it out. The odt and odp readers find a picture's part here and hand it to
// importMedia.

import { IMAGE_MIME_BY_EXTENSION } from '../core/image-types';
import type { ZipReader } from '../core/zip';
import { packagePath } from '../odf/package';
import type { MediaPart } from './media';
import { mediaPart } from './media';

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
