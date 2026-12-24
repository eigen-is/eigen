// What a preview shows for content it left out. Each document renderer, such as a deck's or a board's, adds the marker
// when its own budget cut something, and passes its finished body through the byte guard, the last limit before the
// preview cache stores it.

import type { TransformWarning } from '../document/transform/protocol';

// Inline styles, because a preview's wrapper can bring styles of its own, such as a doc's prose.
export function renderPreviewTruncatedMarker(): string {
    return '<div style="margin:1rem 0;text-align:center;color:var(--muted-foreground,#6b7280);font-size:13px">Preview truncated — open to see everything</div>';
}

// The renderers' budgets count blocks, slides or cells, so one enormous block passes them all. The whole body is
// replaced, because one cut at a byte would break its markup.
export const MAX_PREVIEW_BODY_BYTES = 8_000_000;

export function applyPreviewByteGuard(body: string, warnings: TransformWarning[]): string {
    const bytes = Buffer.byteLength(body);
    if (bytes <= MAX_PREVIEW_BODY_BYTES) return body;
    warnings.push({ code: 'byte-guard-truncated', bytes });
    return renderPreviewTruncatedMarker();
}
