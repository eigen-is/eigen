// The plain text of a light editor's content, such as the text part of a mail. It reads as the editor looks: a blank
// line between paragraphs, "- " and "1. " before list items, and "> " before quoted lines, so an answer between them
// stands apart.

import type { Node } from '@tiptap/pm/model';

// A prefix on every line at every level would let a deeply nested mail outgrow itself many times over.
const MAX_PREFIXED_DEPTH = 20;

export function lightEditorText(doc: Node): string {
    return linesOf(doc, 0).join('\n').trim();
}

function linesOf(node: Node, depth: number): string[] {
    if (node.isTextblock) return node.textBetween(0, node.content.size, '', '\n').split('\n');

    const spaced = node.type.name === 'doc' || node.type.name === 'blockquote';
    const lines: string[] = [];
    node.forEach((child, _offset, index) => {
        // The blank line between two blocks stands for the empty paragraphs between them too.
        if (spaced && !child.textContent.trim()) return;
        if (spaced && lines.length) lines.push('');
        const marker = depth < MAX_PREFIXED_DEPTH ? markerOf(node, index) : '';
        for (const [i, line] of linesOf(child, depth + 1).entries()) {
            const prefix = i === 0 || node.type.name === 'blockquote' ? marker : ' '.repeat(marker.length);
            lines.push(`${prefix}${line}`.trimEnd());
        }
    });
    return node.type.name === 'blockquote' ? lines.map((line) => line || '>') : lines;
}

function markerOf(parent: Node, index: number): string {
    if (parent.type.name === 'blockquote') return '> ';
    if (parent.type.name === 'bulletList') return '- ';
    if (parent.type.name === 'orderedList') return `${parent.attrs.start + index}. `;
    return '';
}
