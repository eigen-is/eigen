// The ⋮ button on a list row or a tile that opens the row's context menu below it, where a right-click opens it under
// the pointer. Its caller passes what opens the menu, such as useSelectableContextMenu's openBelow for its row, and its
// own size and reveal classes. The click stops at the button, so the row under it doesn't select or open. Tab skips
// the button, so use it only in a list with keyboard navigation, whose menu key opens the same menu.

import { MoreVertical } from 'lucide-react';
import { cn } from '../../lib/utils';
import { TooltipButton } from '../layout/toolbar/tooltip-button';

type ContextMenuButtonProps = {
    onOpen: (button: HTMLElement) => void;
    className?: string;
};

export function ContextMenuButton({ onOpen, className }: ContextMenuButtonProps) {
    return (
        <TooltipButton
            icon={MoreVertical}
            tooltipText="More actions"
            tabIndex={-1}
            onClick={(e) => {
                e.stopPropagation();
                onOpen(e.currentTarget);
            }}
            className={cn('text-muted-foreground', className)}
        />
    );
}
