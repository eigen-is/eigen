// The ⋮ that opens a toolbar's overflow menu, flat and with a tooltip as its name like every icon-only button. It goes
// inside a DropdownMenu.

import { MoreVertical } from 'lucide-react';
import { DropdownMenuTrigger } from '../../dropdown-menu';
import { TooltipButton } from './tooltip-button';

export function KebabTrigger({ title = 'More actions' }: { title?: string }) {
    return (
        <DropdownMenuTrigger asChild>
            <TooltipButton icon={MoreVertical} tooltipText={title} />
        </DropdownMenuTrigger>
    );
}
