// A plain text file's preview body: markdown rendered and sanitized, code highlighted by its file extension, and
// plain text as paragraphs. The preview cache calls it on the main thread, for a drive file or a mail part.

import type { BytesTextPreviewMode } from '@workspace/lib/constants/preview';
import { getExtension } from '@workspace/lib/constants/preview';
import { escapeHtml } from '@workspace/lib/html';
import type { TextPreviewResult } from '@workspace/lib/types/preview';
import MarkdownIt from 'markdown-it';
import { codeHighlighter, hastToHtml } from '../document/lowlight';
import { sanitizeExportHtml } from '../export/sanitize';

const LANGUAGE_MAP: Record<string, string> = {
    '.js': 'javascript',
    '.jsx': 'javascript',
    '.mjs': 'javascript',
    '.cjs': 'javascript',
    '.ts': 'typescript',
    '.tsx': 'typescript',
    '.mts': 'typescript',
    '.cts': 'typescript',
    '.py': 'python',
    '.rs': 'rust',
    '.go': 'go',
    '.rb': 'ruby',
    '.php': 'php',
    '.java': 'java',
    '.c': 'c',
    '.cpp': 'cpp',
    '.h': 'c',
    '.hpp': 'cpp',
    '.swift': 'swift',
    '.kt': 'kotlin',
    '.sql': 'sql',
    '.sh': 'bash',
    '.bash': 'bash',
    '.zsh': 'bash',
    '.fish': 'bash',
    '.json': 'json',
    '.yaml': 'yaml',
    '.yml': 'yaml',
    '.xml': 'xml',
    '.html': 'html',
    '.htm': 'html',
    '.css': 'css',
    '.csv': 'plaintext',
    '.graphql': 'graphql',
    '.gql': 'graphql',
    '.svelte': 'html',
    '.vue': 'html',
    '.astro': 'html',
    '.r': 'r',
    '.lua': 'lua',
    '.diff': 'diff',
    '.patch': 'diff',
    '.toml': 'ini',
    '.ini': 'ini',
    '.conf': 'ini',
    '.cfg': 'ini',
};

// Metadata many programs write at the top of a Markdown file: YAML between two `---` lines, its first line a `key:`.
// Without that key it is a document that opens with a rule.
const FRONTMATTER = /^---[ \t]*\r?\n(?=[^\s#][^\n]*:\s)([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

export function generateTextPreview(content: string, mode: BytesTextPreviewMode, fileName: string): TextPreviewResult {
    if (mode === 'markdown') {
        const md = new MarkdownIt({ html: false, linkify: true, typographer: true });
        // A byte order mark, as Windows programs write, would stand before the first `#` or `---`.
        const text = content.replace(/^\uFEFF/, '');
        const frontmatter = FRONTMATTER.exec(text);
        // markdown-it would draw the metadata as a rule and a heading.
        const html = frontmatter
            ? `<pre><code>${escapeHtml(frontmatter[1])}</code></pre>\n${md.render(text.slice(frontmatter[0].length))}`
            : md.render(text);
        // An image on another server would tell it who views the file, so the sanitizer drops remote references.
        return { body: sanitizeExportHtml(html) || '<p></p>', mode };
    }

    if (mode === 'code') {
        try {
            const highlight = codeHighlighter();
            const highlighted = hastToHtml(highlight(LANGUAGE_MAP[getExtension(fileName)] ?? '', content));
            return { body: `<pre><code>${highlighted}</code></pre>`, mode };
        } catch {
            return { body: `<pre><code>${escapeHtml(content)}</code></pre>`, mode };
        }
    }

    const paragraphs = content
        .replace(/\r\n/g, '\n')
        .split(/\n{2,}/)
        .filter((block) => block.trim() !== '')
        .map((block) => `<p>${escapeHtml(block).replace(/\n/g, '<br>')}</p>`);
    return { body: paragraphs.join('\n') || '<p></p>', mode };
}
