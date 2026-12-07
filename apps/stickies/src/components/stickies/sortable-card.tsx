// One card on a Stickies board as a draggable item: the CardTile with its replies, status, assignee and unread
// dot, wired to dnd-kit so it can be dragged, or opened with a click that didn't move. On touch a hold lifts it,
// and letting it go where it was lifted opens its menu. A peer working on the card outlines it in their color and
// shows their name.

import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { DRAG_THRESHOLD_PX } from '@workspace/lib/constants/drag';
import type { CommentCard } from '@workspace/lib/types/comments';
import type { Reference } from '@workspace/lib/types/owner';
import { useAttachmentMeta } from '@workspace/ui/components/attachment';
import { CardTile } from '@workspace/ui/components/cards';
import { PresenceLabel } from '@workspace/ui/components/collab';
import { cn } from '@workspace/ui/lib/utils';
import { memo, useCallback, useRef } from 'react';
import type { CardPeer } from './hooks/use-stickies-presence';

type SortableCardProps = {
    card: CommentCard;
    replyCount?: number;
    unread: boolean;
    resolved?: boolean;
    assignee?: Reference | null;
    canWrite?: boolean;
    highlighted?: boolean;
    // A remote peer working on this card, its dialog open or dragging it.
    peer?: CardPeer;
    onOpen?: (cardId: string) => void;
    onContextMenu?: (e: React.MouseEvent, card: CommentCard) => void;
};

export const SortableCard = memo(function SortableCard({
    card,
    replyCount,
    unread,
    resolved,
    assignee,
    canWrite = true,
    highlighted,
    peer,
    onOpen,
    onContextMenu,
}: SortableCardProps) {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
        id: card.id,
        data: { type: 'task', task: card },
        disabled: !canWrite,
    });
    const { coverThumbnailUrl, attachmentCount } = useAttachmentMeta(card.attachments);

    // The search controller finds the card by this attribute to scroll to and flash it.
    const setRef = useCallback(
        (node: HTMLDivElement | null) => {
            setNodeRef(node);
            if (node) node.dataset.searchAnchor = `card:${card.id}`;
        },
        [setNodeRef, card.id],
    );

    const pointerStart = useRef<{ x: number; y: number } | null>(null);
    const stayedPut = (e: React.MouseEvent) => {
        const start = pointerStart.current;
        if (!start) return false;
        const dx = e.clientX - start.x;
        const dy = e.clientY - start.y;
        return dx * dx + dy * dy <= DRAG_THRESHOLD_PX * DRAG_THRESHOLD_PX;
    };

    // A card let go in place never left it: under a finger held at the board's edge the board pages, and the finger
    // comes back to where it lifted the card while the card is in another column.
    const handlePointerMove = (e: React.PointerEvent) => {
        if (!stayedPut(e)) pointerStart.current = null;
    };

    const handleClick = (e: React.MouseEvent) => {
        const still = stayedPut(e);
        pointerStart.current = null;
        if (!still) return;
        e.stopPropagation();
        onOpen?.(card.id);
    };

    // A hold by a finger or a pencil is the drag sensor's, so the menu opens on a lifted card let go in place. The
    // pointerup comes before the touchend that ends the drag, so `isDragging` still holds.
    const handlePointerUp = (e: React.PointerEvent) => {
        if (isDragging && e.pointerType !== 'mouse' && stayedPut(e)) onContextMenu?.(e, card);
    };

    // Android sends its own contextmenu after a longer still press, while the card is already lifted.
    const handleContextMenu = (e: React.MouseEvent) => {
        if (isDragging) {
            e.preventDefault();
            return;
        }
        onContextMenu?.(e, card);
    };

    return (
        // The peer's name sits above the ring's top-left corner, the ring floating 4px off the card. The wrapper
        // anchors it, so the drag transform stays on the node dnd-kit measures.
        <div className="relative">
            <CardTile
                ref={setRef}
                title={card.title}
                description={card.description}
                color={card.color}
                replyCount={replyCount}
                unread={unread}
                resolved={resolved}
                assignee={assignee}
                coverThumbnailUrl={coverThumbnailUrl}
                attachmentCount={attachmentCount}
                onPointerDownCapture={(e) => {
                    pointerStart.current = { x: e.clientX, y: e.clientY };
                }}
                onClick={handleClick}
                onContextMenu={onContextMenu ? handleContextMenu : undefined}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                className={cn(
                    canWrite && 'cursor-grab touch-manipulation',
                    isDragging && 'opacity-50',
                    highlighted && 'eigen-search-ring',
                    peer && 'eigen-selection-ring eigen-selection-ring-peer',
                )}
                style={{
                    transform: CSS.Transform.toString(transform) || undefined,
                    transition,
                    zIndex: isDragging ? 10 : 0,
                    ...(peer ? { '--peer-color': peer.color } : undefined),
                }}
                {...(canWrite ? { ...attributes, ...listeners } : {})}
            />
            {peer && (
                <div className="pointer-events-none absolute bottom-[calc(100%+4px)] -left-[5px]">
                    <PresenceLabel color={peer.color} name={peer.name} />
                </div>
            )}
        </div>
    );
});
