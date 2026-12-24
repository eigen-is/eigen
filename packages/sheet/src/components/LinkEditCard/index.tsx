// The link card over a cell: hovering a cell's link shows it, with buttons to open, copy, edit or remove the link. A
// popover anchored on the cell holds it under the cell, clear of the selection's fill handle, and flips or shifts it to
// stay inside the grid, and the pointer on it or on its way to it holds it. Insert link and the card's pencil set
// ctx.linkCard editing, and the card then opens the link dialog in the sheet's dialog slot in its own place. The card
// hides while a range is being picked or a drag is on, and once its cell has lost the link.

import { copyToClipboard } from '@workspace/lib/clipboard';
import { Popover, PopoverContent } from '@workspace/ui/components/popover';
import { useHoverCardHold } from '@workspace/ui/hooks/use-hover-card-hold';
import type { LucideIcon } from 'lucide-react';
import { Copy, Pencil, Unlink } from 'lucide-react';
import type React from 'react';
import { useContext, useEffect, useRef, useState } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import { useDialog } from '../../hooks/useDialog';
import type { LinkCardProps } from '../../state';
import { getCellHyperlink, goToLink, linkText, showLinkCard } from '../../state';
import { removeLink } from '../../state/writers/looks';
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
    onMouseUp: stop,
    onDoubleClick: stop,
};

export function LinkEditCard(card: LinkCardProps) {
    const { setContext, refs } = useContext(WorkbookContext);
    const { showDialog } = useDialog();
    const { r, c, isEditing, position } = card;
    const book = useWorkbook((ctx) => ctx.book);
    const link = useWorkbook((ctx) => getCellHyperlink(ctx, r, c));
    const pickingRange = useWorkbook((ctx) => ctx.pickingRange);
    const scrolling = useWorkbook((ctx) => ctx.scrolling);
    const allowEdit = useWorkbook((ctx) => ctx.allowEdit);

    const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
    const cardRef = useRef<HTMLDivElement>(null);
    useHoverCardHold(anchor, cardRef, refs.globalCache.linkCardHeld);

    // The dialog takes over from the card, which goes.
    // biome-ignore lint/correctness/useExhaustiveDependencies: fires once per request to edit; showDialog and setContext are stable
    useEffect(() => {
        if (!isEditing) return;
        showDialog(<LinkEditDialog link={card} />);
        setContext((draftCtx) => {
            draftCtx.linkCard = undefined;
        });
    }, [isEditing]);

    // The card keeps the events of a drag from reaching the document, so it stays away during one.
    if (isEditing || pickingRange || scrolling || !link) return null;

    const toolbarButton = (Icon: LucideIcon, label: string, onClick: () => void) => (
        <button type="button" aria-label={label} className="p-1.5 cursor-pointer hover:bg-accent" onClick={onClick}>
            <Icon className="size-4" aria-hidden="true" />
        </button>
    );

    return (
        // Radix places the card again only for a new anchor element, so each cell gets its own.
        <Popover
            key={card.rc}
            open
            onOpenChange={() =>
                setContext((draftCtx) => {
                    draftCtx.linkCard = undefined;
                })
            }
        >
            <CellAnchor ref={setAnchor} {...position} />
            <PopoverContent
                ref={cardRef}
                {...STOP_GRID_EVENTS}
                // Radix's role="dialog" reads as a modal to useDialogOpen, which turns off the find bar's keys.
                role="toolbar"
                side="bottom"
                align="start"
                sideOffset={CLEAR_OF_FILL_HANDLE}
                collisionBoundary={refs.cellArea.current}
                hideWhenDetached
                className="flex w-auto flex-row items-center overflow-hidden py-0.5 pl-4 pr-2 text-sm"
                onOpenAutoFocus={(event) => event.preventDefault()}
                onCloseAutoFocus={(event) => event.preventDefault()}
                // The grid's own hover and press handling decides when the card goes.
                onInteractOutside={(event) => event.preventDefault()}
                // Radix hears Escape on the document's capture phase, so the key closes the card and stops there.
                onEscapeKeyDown={(event) => event.stopPropagation()}
            >
                <button
                    type="button"
                    className="mr-1.5 cursor-pointer whitespace-nowrap hover:text-primary"
                    onClick={() => {
                        setContext((draftCtx, apply) => goToLink(draftCtx, apply, r, c));
                    }}
                >
                    {link.type === 'webpage' ? 'Open link' : `Go to ${linkText(book, link)}`}
                </button>
                {allowEdit && (
                    <>
                        <div className="w-px h-4 mx-1.5 bg-border shrink-0" />
                        {link.type === 'webpage' &&
                            toolbarButton(Copy, 'Copy link', () => {
                                copyToClipboard(link.address, 'Link copied to clipboard');
                                setContext((draftCtx) => {
                                    draftCtx.linkCard = undefined;
                                });
                            })}
                        {toolbarButton(Pencil, 'Edit link', () =>
                            setContext((draftCtx) => {
                                if (draftCtx.allowEdit) showLinkCard(draftCtx, r, c, true);
                            }),
                        )}
                        <div className="w-px h-4 mx-1.5 bg-border shrink-0" />
                        {toolbarButton(Unlink, 'Remove link', () =>
                            setContext((draftCtx, apply) => removeLink(draftCtx, apply, card)),
                        )}
                    </>
                )}
            </PopoverContent>
        </Popover>
    );
}
