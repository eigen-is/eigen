// The picture parts an Office package names: a part's type as [Content_Types].xml declares it, and the part an r:embed
// leads to through the relationships. The pptx and xlsx readers find a picture's part here, the docx reader its type,
// and all three then hand the part to importMedia.

import { MIME_ALIASES } from '../core/image-types';
import type { OoxmlPackage, Relationship } from '../ooxml/opc';
import { relTarget } from '../ooxml/opc';
import type { MediaPart } from './media';
import { mediaPart, PICTURE_TYPES } from './media';

// The picture part an r:embed names under the format's folder: one of the types a slide or a sheet draws, declared so
// in [Content_Types].xml, and in the package.
export function pictureMediaPart(
    pkg: OoxmlPackage,
    rels: ReadonlyMap<string, Relationship>,
    id: string | undefined,
    folder: string,
): MediaPart | undefined {
    const path = relTarget(rels, id, 'image');
    if (!path?.startsWith(folder)) return undefined;
    return mediaPart(pkg.zip, path, declaredImageType(pkg, path), PICTURE_TYPES);
}

// The type [Content_Types].xml gives a picture part, a misspelt one read as its alias.
export function declaredImageType(pkg: Pick<OoxmlPackage, 'contentTypeOf'>, path: string): string | undefined {
    const declared = pkg.contentTypeOf(path);
    return declared && (MIME_ALIASES.get(declared) ?? declared);
}
