// Renders a code file's preview body in the transform process: its text highlighted in the language its file extension
// names, or one guessed from the text.

import { getExtension } from '@workspace/lib/constants/preview';
import { codeHighlighter, hastToHtml } from '../document/lowlight';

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

export function renderCodePreviewBody(text: string, fileName: string): string {
    const highlight = codeHighlighter();
    return `<pre><code>${hastToHtml(highlight(LANGUAGE_MAP[getExtension(fileName)] ?? '', text))}</code></pre>`;
}
