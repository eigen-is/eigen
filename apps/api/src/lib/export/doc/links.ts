// A link of the doc as an export holds it: written out in full, since a root-relative one means nothing outside Eigen.
// The document writers walk a paragraph through linkedRuns, which keeps only an address the editor would take itself. The
// HTML and PDF exports render a doc withAbsoluteLinks.

import type { JSONContent } from '@tiptap/core';
import { isAllowedUri } from '@tiptap/extension-link';
import { stripNonXmlChars } from '@workspace/lib/xml';

type ExportedLink = { href: string; title: string | undefined };

// The nodes in order, those that share a link together, as a file holds one link around them.
export function linkedRuns(
    nodes: JSONContent[],
    publicOrigin: string | undefined,
): { link: ExportedLink | undefined; nodes: JSONContent[] }[] {
    const runs: ReturnType<typeof linkedRuns> = [];
    for (const node of nodes) {
        const link = exportedLink(node, publicOrigin);
        const last = runs.at(-1);
        if (last && last.link?.href === link?.href && last.link?.title === link?.title) last.nodes.push(node);
        else runs.push({ link, nodes: [node] });
    }
    return runs;
}

function exportedLink(node: JSONContent, publicOrigin: string | undefined): ExportedLink | undefined {
    const attrs = node.marks?.find((mark) => mark.type === 'link')?.attrs;
    const href = attrs?.['href'];
    if (typeof href !== 'string') return undefined;
    // Gated after the strip, or a character XML can't hold could hide a scheme; trimmed as a URL parser trims.
    const kept = stripNonXmlChars(href).replace(/^[\t\n\r ]+|[\t\n\r ]+$/g, '');
    if (!kept || !isAllowedUri(kept)) return undefined;
    const title = attrs?.['title'];
    return { href: absoluteHref(kept, publicOrigin), title: typeof title === 'string' && title ? title : undefined };
}

// Every link of the doc, whatever its address: the HTML export sanitizes what it renders.
export function withAbsoluteLinks(node: JSONContent, publicOrigin: string | undefined): JSONContent {
    const content = node.content?.map((child) => withAbsoluteLinks(child, publicOrigin));
    const marks = node.marks?.map((mark) => {
        const href = mark.attrs?.['href'];
        if (mark.type !== 'link' || typeof href !== 'string') return mark;
        return { ...mark, attrs: { ...mark.attrs, href: absoluteHref(href.trim(), publicOrigin) } };
    });
    return { ...node, ...(content && { content }), ...(marks && { marks }) };
}

// Outside Eigen a root-relative href means nothing, and a protocol-relative one would open as file:.
function absoluteHref(href: string, publicOrigin: string | undefined): string {
    if (href.startsWith('//')) return `https:${href}`;
    return publicOrigin && href.startsWith('/') ? `${publicOrigin}${href}` : href;
}
