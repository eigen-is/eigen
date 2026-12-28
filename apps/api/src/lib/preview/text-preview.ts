// The escaped text of a plain text file as a preview body. It is what a .txt previews as, and what a code or Markdown
// file shows when its own rendering, a job of the transform process, takes too long. The preview cache builds it on the
// main thread, so every step takes time in proportion to the text.

import type { BytesTextPreviewMode } from '@workspace/lib/constants/preview';
import { escapeHtml } from '@workspace/lib/html';

export function plainTextPreviewBody(text: string, mode: BytesTextPreviewMode): string {
    if (mode === 'code') return `<pre><code>${escapeHtml(text)}</code></pre>`;
    const paragraphs = text
        .replace(/\r\n/g, '\n')
        .split(/\n{2,}/)
        .filter((block) => block.trim() !== '')
        .map((block) => `<p>${escapeHtml(block).replace(/\n/g, '<br>')}</p>`);
    return paragraphs.join('\n') || '<p></p>';
}
