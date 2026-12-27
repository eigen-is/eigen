// A link of a document file as the doc holds it: only an address the editor would take itself, and one into this Eigen
// root-relative again, as the export wrote it out in full. The document readers call linkTo for each link they meet.

import { isAllowedUri } from '@tiptap/extension-link';

// A link to a bookmark has no href, as Eigen holds no bookmarks.
export type Link = { href?: string; title: string | null };

export function linkTo(href: string, title: string | undefined, publicOrigin: string | undefined): Link | undefined {
    const trimmed = href.trim();
    if (!trimmed || !isAllowedUri(trimmed)) return undefined;
    return { href: rootRelativeHref(trimmed, publicOrigin), title: title || null };
}

// The writers' absoluteHref inverted: never as `//host`, which leaves this instance.
function rootRelativeHref(href: string, publicOrigin: string | undefined): string {
    if (!publicOrigin || !href.startsWith(publicOrigin)) return href;
    const path = href.slice(publicOrigin.length);
    return /^\/(?![/\\])/.test(path) ? path : href;
}
