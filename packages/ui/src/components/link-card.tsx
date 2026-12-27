// The small card under a link, such as a sheet cell's or a doc's, with a row that opens the link and buttons to copy,
// edit or remove it. It only draws: the host owns when it shows, places it with a popover anchor and says what each
// button does. It takes no focus, so typing goes on in the grid or the text.

import type { LucideIcon } from 'lucide-react';
import { Copy, Pencil, Unlink } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { Popover, PopoverContent } from './popover';

type LinkCardProps = Omit<ComponentProps<typeof PopoverContent>, 'children' | 'className'> & {
    // A PopoverAnchor, or an element around one.
    anchor: ReactNode;
    // Missing for an address no browser opens.
    open?: { label: string; onOpen: () => void };
    // Missing for someone who can't edit. A link to a cell range has no address to copy.
    edit?: { onCopy?: () => void; onEdit: () => void; onRemove: () => void };
    // Escape was pressed.
    onClose: () => void;
};

export function LinkCard({ anchor, open, edit, onClose, ...content }: LinkCardProps) {
    const toolbarButton = (Icon: LucideIcon, label: string, onClick: () => void) => (
        <button
            type="button"
            aria-label={label}
            className="shrink-0 p-1.5 pointer-coarse:p-2.5 cursor-pointer hover:bg-accent"
            onClick={onClick}
        >
            <Icon className="size-4" aria-hidden="true" />
        </button>
    );
    const divider = <div className="w-px h-4 mx-1.5 bg-border shrink-0" />;

    return (
        <Popover open onOpenChange={onClose}>
            {anchor}
            <PopoverContent
                // Radix's role="dialog" reads as a modal to useDialogOpen, which turns off the find bar's keys.
                role="toolbar"
                aria-label="Link"
                align="start"
                hideWhenDetached
                className="flex w-auto max-w-(--radix-popover-content-available-width) flex-row items-center overflow-hidden py-0.5 px-2 text-sm"
                onOpenAutoFocus={(event) => event.preventDefault()}
                // The host's own press handling decides when the card goes.
                onInteractOutside={(event) => event.preventDefault()}
                // Radix hears Escape on the document's capture phase, so the key closes the card and stops there.
                onEscapeKeyDown={(event) => event.stopPropagation()}
                {...content}
            >
                {open && (
                    <button
                        type="button"
                        className="ml-2 mr-1.5 self-stretch cursor-pointer truncate hover:text-primary"
                        onClick={open.onOpen}
                    >
                        {open.label}
                    </button>
                )}
                {edit && (
                    <>
                        {open && divider}
                        {edit.onCopy && toolbarButton(Copy, 'Copy link', edit.onCopy)}
                        {toolbarButton(Pencil, 'Edit link', edit.onEdit)}
                        {divider}
                        {toolbarButton(Unlink, 'Remove link', edit.onRemove)}
                    </>
                )}
            </PopoverContent>
        </Popover>
    );
}
