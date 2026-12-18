// A board's preview body: its first columns with their first cards, as HTML the client's stylesheet draws as the board
// does. It runs in the transform process, so it reaches neither the Mount nor the transform seam, and a card's cover
// resolves through the URL map the main thread prepared. Replies, the resolved check and the assignee are no part of
// the board's document, so a preview leaves them out.

import { getItemMapRoot, readBoard } from '@workspace/lib/collab/yjs-utils';
import { isCommentCard, readCard } from '@workspace/lib/comments/read-card';
import { readHexColor, surfaceColors } from '@workspace/lib/constants/colors';
import { countTaskItems, escapeHtml } from '@workspace/lib/html';
import type { CommentCard } from '@workspace/lib/types/comments';
import type * as Y from 'yjs';
import type { TransformWarning } from '../document/transform/protocol';
import { sanitizeCardHtml, sanitizeExportHtml } from '../export/sanitize';
import { applyPreviewByteGuard, renderPreviewTruncatedMarker } from './preview-marker';

const PREVIEW_MAX_COLUMNS = 10;
const PREVIEW_MAX_COLUMN_CARDS = 30;

// Lucide's paperclip, the icon a card on the board counts its attachments with.
const PAPERCLIP =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551"/></svg>';

// The caps come before the read, so only a card that shows has its description sanitized.
export function renderEigenstickiesPreviewBody(
    doc: Y.Doc,
    mediaUrls: Map<string, string>,
): { body: string; warnings: TransformWarning[] } {
    const { columns, columnOrder } = readBoard(doc);
    const tasks = getItemMapRoot(doc, 'tasks');
    let truncated = columnOrder.length > PREVIEW_MAX_COLUMNS;
    const drawn = columnOrder.slice(0, PREVIEW_MAX_COLUMNS).map((columnId) => {
        const { title, taskIds } = columns[columnId];
        const cards = taskIds.flatMap((id) => {
            const yCard = tasks.get(id);
            return isCommentCard(yCard) ? [{ id, yCard }] : [];
        });
        if (cards.length > PREVIEW_MAX_COLUMN_CARDS) truncated = true;
        const tiles = cards
            .slice(0, PREVIEW_MAX_COLUMN_CARDS)
            .map(({ id, yCard }) => renderCard(readCard(id, yCard, sanitizeCardHtml), mediaUrls));
        return `<div class="board-column"><div class="board-header">${escapeHtml(title)}</div><div class="board-cards">${tiles.join('')}</div></div>`;
    });
    // A board without columns still previews as a blank board: an empty body answers as no preview.
    const html = `<div class="board">${drawn.join('')}</div>`;

    const warnings: TransformWarning[] = [];
    const body = sanitizeExportHtml(truncated ? `${html}${renderPreviewTruncatedMarker()}` : html, {
        allowedRefs: new Set(mediaUrls.values()),
    });
    return { body: applyPreviewByteGuard(body, warnings), warnings };
}

function renderCard(
    { title, description, color, attachments = [] }: CommentCard,
    mediaUrls: Map<string, string>,
): string {
    const hex = readHexColor(color);
    const surface = hex && surfaceColors(hex, 'panel');
    const cover = attachments.flatMap((a) => (typeof a === 'string' && mediaUrls.get(a)) || [])[0];
    const { checked, total } = countTaskItems(description);
    return [
        surface
            ? `<div class="eigen-block board-card board-card-colored" style="--surface-bg:${surface.fill};--surface-fg:${surface.text};--surface-indicator:${surface.stripe}">`
            : '<div class="eigen-block board-card">',
        cover && `<img class="board-cover" src="${cover}" alt="" loading="lazy">`,
        `<div class="board-title">${escapeHtml(title)}</div>`,
        description && `<div class="board-description" inert>${description}</div>`,
        total > 0 &&
            `<div class="board-progress"><div class="board-progress-bar"><div style="width:${Math.round((checked / total) * 100)}%"></div></div><span>${checked}/${total}</span></div>`,
        attachments.length > 0 && `<div class="board-attachments">${PAPERCLIP}<span>${attachments.length}</span></div>`,
        '</div>',
    ]
        .filter(Boolean)
        .join('');
}
