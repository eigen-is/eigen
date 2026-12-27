// A link of the doc as an exported document file holds it: an address the editor would take itself, written out in
// full, since a root-relative one means nothing outside Eigen. The document writers call it for each inline node.

import type { JSONContent } from '@tiptap/core';
import { isAllowedUri } from '@tiptap/extension-link';
import { stripNonXmlChars } from '@workspace/lib/xml';
import { absoluteHref } from './render';

type ExportedLink = { href: string; title: string | undefined };

export function exportedLink(node: JSONContent, publicOrigin: string | undefined): ExportedLink | undefined {
    const attrs = node.marks?.find((mark) => mark.type === 'link')?.attrs;
    const href = attrs?.['href'];
    if (typeof href !== 'string') return undefined;
    // Gated after the strip, or a character XML can't hold could hide a scheme; trimmed as a URL parser trims.
    const kept = stripNonXmlChars(href).replace(/^[\t\n\r ]+|[\t\n\r ]+$/g, '');
    if (!kept || !isAllowedUri(kept)) return undefined;
    const title = attrs?.['title'];
    return { href: absoluteHref(kept, publicOrigin), title: typeof title === 'string' && title ? title : undefined };
}
