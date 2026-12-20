// A board's preview body: its first columns with their first cards, as HTML with the Tailwind utilities the board's own
// columns and cards use, so it looks as the board does. It runs in the transform process, so it reaches neither the
// Mount nor the transform seam, and a card's cover resolves through the URL map the main thread prepared.

import { getItemMapRoot, readBoard } from '@workspace/lib/collab/yjs-utils';
import { isCommentCard, readCard } from '@workspace/lib/comments/read-card';
import { COLOR_SURFACE_CLASS, colorSurfaceStyle, readHexColor } from '@workspace/lib/constants/colors';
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
    '<svg class="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551"/></svg>';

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
        return [
            '<div class="mx-1.5 flex w-[280px] min-w-[280px] flex-col">',
            // Sticky, so a long column keeps its name, and above the cards, whose faded descriptions paint over it.
            `<div class="sticky top-0 z-10 h-10 truncate bg-muted px-3 text-sm/10 font-medium">${escapeHtml(title)}</div>`,
            `<div class="flex-grow space-y-2 rounded-lg bg-background px-3 pt-6 pb-3">${tiles.join('')}</div>`,
            '</div>',
        ].join('');
    });
    // A board without columns still previews as a blank board: an empty body answers as no preview.
    const html = `<div class="flex flex-1">${drawn.join('')}</div>`;

    const warnings: TransformWarning[] = [];
    // Sticky, so the line stays in view on a board wider than the pane.
    const marker = truncated
        ? `<div class="sticky left-0 self-start px-3">${renderPreviewTruncatedMarker()}</div>`
        : '';
    const body = sanitizeExportHtml(`${html}${marker}`, { allowedRefs: new Set(mediaUrls.values()) });
    return { body: applyPreviewByteGuard(body, warnings), warnings };
}

function renderCard(
    { title, description, color, attachments = [] }: CommentCard,
    mediaUrls: Map<string, string>,
): string {
    const hex = readHexColor(color);
    const surface =
        hex &&
        Object.entries(colorSurfaceStyle(hex))
            .map(([name, value]) => `${name}:${value}`)
            .join(';');
    const cover = attachments.flatMap((a) => (typeof a === 'string' && mediaUrls.get(a)) || [])[0];
    const { checked, total } = countTaskItems(description);
    return [
        surface
            ? `<div class="eigen-block p-3 text-sm ${COLOR_SURFACE_CLASS}" style="${surface}">`
            : '<div class="eigen-block border bg-card p-3 text-sm text-card-foreground">',
        cover && `<img class="mb-2 h-20 w-full object-cover" src="${cover}" alt="" loading="lazy">`,
        `<div class="line-clamp-2">${escapeHtml(title)}</div>`,
        description &&
            `<div class="pointer-events-none mt-1 max-h-24 overflow-hidden text-xs opacity-70 [&>*+*]:mt-1.5 [mask-image:linear-gradient(to_bottom,black_70%,transparent)]">${description}</div>`,
        total > 0 &&
            `<div class="mt-2 flex items-center gap-2 opacity-60"><div class="h-1 flex-1 overflow-hidden rounded-full bg-current/20"><div class="h-full bg-current" style="width:${Math.round((checked / total) * 100)}%"></div></div><span class="text-xs tabular-nums">${checked}/${total}</span></div>`,
        attachments.length > 0 &&
            `<div class="mt-2 flex items-center gap-0.5 text-xs opacity-50">${PAPERCLIP}<span>${attachments.length}</span></div>`,
        '</div>',
    ]
        .filter(Boolean)
        .join('');
}
