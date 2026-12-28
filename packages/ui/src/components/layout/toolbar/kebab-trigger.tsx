// The ⋮ that opens a toolbar's overflow menu, flat and with a tooltip as its name like every icon-only button. It goes
// inside a DropdownMenu.

import { MoreVertical } from 'lucide-react';
import { Button } from '../../button';
import { DropdownMenuTrigger } from '../../dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../tooltip';

export function KebabTrigger({ title = 'More actions' }: { title?: string }) {
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={title}>
                        <MoreVertical className="h-4 w-4" />
                    </Button>
                </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>{title}</TooltipContent>
        </Tooltip>
    );
}
