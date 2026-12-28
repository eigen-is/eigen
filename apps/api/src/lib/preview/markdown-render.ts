// Renders a Markdown file's preview body in the transform process. Its raw HTML stays text, and the result is sanitized
// like every rendered preview.

import { escapeHtml } from '@workspace/lib/html';
import MarkdownIt from 'markdown-it';
import { sanitizeExportHtml } from '../export/sanitize';

// Metadata many programs write at the top of a Markdown file: YAML between two `---` lines, its first line a `key:`.
const FRONTMATTER = /^---[ \t]*\r?\n(?=["'\p{L}][^\n]*:\s)([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u;

export function renderMarkdownPreviewBody(content: string): string {
    const md = new MarkdownIt({ html: false, linkify: true, typographer: true });
    // A byte order mark, as Windows programs write, would stand before the first `#` or `---`.
    const text = content.replace(/^\uFEFF/, '');
    const frontmatter = FRONTMATTER.exec(text);
    const html = frontmatter
        ? `<pre><code>${escapeHtml(frontmatter[1])}</code></pre>\n${md.render(text.slice(frontmatter[0].length))}`
        : md.render(text);
    if (!html) return '<p></p>';
    // An image on another server would tell it who views the file, so the sanitizer drops remote references.
    const body = sanitizeExportHtml(html);
    // The sanitizer keeps every tag Markdown makes, and answers a parse that ran out of memory with nothing.
    if (!body) throw new Error('The rendered Markdown could not be parsed');
    return body;
}
