// The link card over a cell: hovering a cell's link shows it, with buttons to open, copy, edit or remove the link. It
// stays while the pointer is on it or on its way to it, and hides while a range is picked or a drag is on. Insert link
// and the card's pencil set ctx.linkCard editing, and the card then opens the link dialog in its own place.

import { copyToClipboard } from '@workspace/lib/clipboard';
import { LinkCard } from '@workspace/ui/components/link-card';
import { useHoverCardHold } from '@workspace/ui/hooks/use-hover-card-hold';
import type React from 'react';
import { useContext, useEffect, useRef, useState } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import { useDialog } from '../../hooks/useDialog';
import type { LinkCardProps } from '../../state';
import { getCellHyperlink, goToLink, linkText, showLinkCard } from '../../state';
import { removeLink } from '../../state/writers/links';
import { CellAnchor } from '../SheetOverlay/cell-anchor';
import { LinkEditDialog } from './LinkEditDialog';

// The fill handle reaches 5 px past the cell's bottom edge, and the card starts just below it.
const CLEAR_OF_FILL_HANDLE = 6;

// The card renders inside the grid's React tree, so its events would bubble into the grid's handlers, which start a
// selection or a cell edit. It keeps them.
const stop = (e: React.SyntheticEvent) => e.stopPropagation();
const STOP_GRID_EVENTS = {
    onKeyDown: stop,
    onMouseDown: stop,
    onMouseMove: stop,
    onDoubleClick: stop,
};

export function LinkEditCard(card: LinkCardProps) {
    const { setContext, refs } = useContext(WorkbookContext);
    const { showDialog } = useDialog();
    const { r, c, originText, originType, originAddress, originLink, isEditing, position } = card;
    const book = useWorkbook((ctx) => ctx.book);
    const link = useWorkbook((ctx) => getCellHyperlink(ctx, r, c));
    const pickingRange = useWorkbook((ctx) => ctx.pickingRange);
    const dragging = useWorkbook((ctx) => ctx.dragging);
    const allowEdit = useWorkbook((ctx) => ctx.allowEdit);

    const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
    const cardRef = useRef<HTMLDivElement>(null);
    useHoverCardHold(anchor, cardRef, refs.globalCache.linkCardHeld);

    const closeCard = () =>
        setContext((draftCtx) => {
            draftCtx.linkCard = undefined;
        });

    // The dialog takes over from the card, which goes.
    // biome-ignore lint/correctness/useExhaustiveDependencies: fires once per request to edit; showDialog and setContext are stable
    useEffect(() => {
        if (!isEditing) return;
        showDialog(<LinkEditDialog link={{ originText, originType, originAddress, originLink }} />);
        closeCard();
    }, [isEditing]);

    // The card keeps a drag's moves from reaching the document, so it stays away during one.
    if (isEditing || pickingRange || dragging || !link) return null;

    return (
        <LinkCard
            // Radix places the card again only for a new anchor element, so each cell gets its own.
            key={`${r}_${c}`}
            anchor={<CellAnchor ref={setAnchor} {...position} />}
            ref={cardRef}
            {...STOP_GRID_EVENTS}
            sideOffset={CLEAR_OF_FILL_HANDLE}
            collisionBoundary={refs.cellArea.current}
            onClose={closeCard}
            open={{
                label: link.type === 'webpage' ? 'Open link' : `Go to ${linkText(book, link)}`,
                onOpen: () =>
                    setContext((draftCtx, apply) => {
                        const { linkCard } = draftCtx;
                        if (linkCard) goToLink(draftCtx, apply, linkCard.r, linkCard.c);
                    }),
            }}
            edit={
                allowEdit
                    ? {
                          onCopy:
                              link.type === 'webpage'
                                  ? () => {
                                        copyToClipboard(link.address, 'Link copied to clipboard');
                                        closeCard();
                                    }
                                  : undefined,
                          onEdit: () =>
                              setContext((draftCtx) => {
                                  const { linkCard, allowEdit } = draftCtx;
                                  if (linkCard && allowEdit) showLinkCard(draftCtx, linkCard.r, linkCard.c, true);
                              }),
                          onRemove: () => setContext(removeLink),
                      }
                    : undefined
            }
        />
    );
}
