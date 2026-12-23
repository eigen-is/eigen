// A plain text file's preview body: markdown rendered and sanitized, code highlighted by its file extension, and
// plain text as paragraphs. The preview cache calls it on the main thread, for a drive file or a mail part.

import type { BytesTextPreviewMode } from '@workspace/lib/constants/preview';
import { getExtension } from '@workspace/lib/constants/preview';
import { escapeHtml } from '@workspace/lib/html';
import type { TextPreviewResult } from '@workspace/lib/types/preview';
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
    '.scala': 'scala',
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
    '.zig': 'zig',
    '.dart': 'dart',
    '.diff': 'diff',
    '.patch': 'diff',
    '.md': 'markdown',
    '.markdown': 'markdown',
    '.dockerfile': 'dockerfile',
    '.toml': 'ini',
    '.ini': 'ini',
    '.conf': 'ini',
    '.cfg': 'ini',
};

function getLanguageFromFileName(fileName: string): string | undefined {
    return LANGUAGE_MAP[getExtension(fileName)];
}

// Splits a leading YAML frontmatter block (`---` on line 1 through its closing `---` line) from a Markdown body.
function splitFrontmatter(content: string): { frontmatter: string | null; rest: string } {
    const normalized = content.replace(/\r\n/g, '\n');
    if (!normalized.startsWith('---\n')) {
        return { frontmatter: null, rest: content };
    }
    const closeIndex = normalized.indexOf('\n---\n', 3);
    const endsWithFence = closeIndex === -1 && normalized.endsWith('\n---');
    if (closeIndex === -1 && !endsWithFence) {
        return { frontmatter: null, rest: content };
    }
    const fenceStart = closeIndex === -1 ? normalized.length - 4 : closeIndex;
    const frontmatter = normalized.slice(4, fenceStart);
    if (frontmatter === '') {
        return { frontmatter: null, rest: content };
    }
    const rest = closeIndex === -1 ? '' : normalized.slice(closeIndex + 5);
    return { frontmatter, rest };
}

// The mode is the narrow one: this renders bytes, and the collab modes come from the Yjs loaders.
export async function generateTextPreview(
    content: string,
    mode: BytesTextPreviewMode,
    fileName: string,
): Promise<TextPreviewResult> {
    if (mode === 'markdown') {
        const MarkdownIt = (await import('markdown-it')).default;
        const md = new MarkdownIt({ html: false, linkify: true, typographer: true });
        const { frontmatter, rest } = splitFrontmatter(content);
        const raw =
            frontmatter !== null
                ? `<pre><code>${escapeHtml(frontmatter)}</code></pre>\n${md.render(rest)}`
                : md.render(content);
        // Same ref-stripping sanitizer as every preview body: a `![](http://…)` image must not beacon viewers
        const body = sanitizeExportHtml(raw);
        return { body, mode };
    }

    if (mode === 'code') {
        try {
            const highlight = codeHighlighter();
            const highlighted = hastToHtml(highlight(getLanguageFromFileName(fileName) ?? '', content));
            return { body: `<pre><code>${highlighted}</code></pre>`, mode };
        } catch {
            return { body: `<pre><code>${escapeHtml(content)}</code></pre>`, mode };
        }
    }

    // plaintext — prose paragraphs, NOT <pre>: eigen-prose paints every <pre> as a dark
    // non-wrapping code block, and .txt should read exactly like rendered markdown.
    const paragraphs = content
        .replace(/\r\n/g, '\n')
        .split(/\n{2,}/)
        .filter((block) => block.trim() !== '')
        .map((block) => `<p>${escapeHtml(block).replace(/\n/g, '<br>')}</p>`);
    return { body: paragraphs.join('\n') || '<p></p>', mode };
}
