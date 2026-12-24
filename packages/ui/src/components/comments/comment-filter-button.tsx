// The filter button in a comment panel's header, and the color row on the Stickies board's bar. The button opens the
// menu the board's Filter opens, and as there it is tinted and shows how many comments pass while a filter is on. The
// filter state is the caller's useCommentFilter.

import type { useCommentFilter } from '@workspace/lib/comments';
import { EIGEN_STICKIES_COLORS, readableTextColor, softMark } from '@workspace/lib/constants/colors';
import type { EffectiveMember } from '@workspace/lib/types/drive-access';
import { Button } from '@workspace/ui/components/button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuLabel,
    DropdownMenuTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@workspace/ui/components/tooltip';
import { cn } from '@workspace/ui/lib/utils';
import { ListFilter } from 'lucide-react';
import { useState } from 'react';
import { ColorSwatch } from '../media/color-swatch';
import { CommentFilterMenuItems } from './comment-filter-menu-items';

type CommentFilterButtonProps = {
    filter: ReturnType<typeof useCommentFilter>;
    // The comments the filter lets through.
    shown: number;
    members: readonly EffectiveMember[];
};

export function CommentFilterButton({ filter, shown, members }: CommentFilterButtonProps) {
    const [open, setOpen] = useState(false);

    return (
        <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
            <Tooltip>
                <TooltipTrigger asChild>
                    <DropdownMenuTrigger asChild>
                        <Button
                            variant="ghost"
                            size="sm"
                            aria-label={filter.isActive ? `Filter comments, ${shown} shown` : 'Filter comments'}
                            className={cn('gap-1 px-2', filter.isActive && 'bg-(--app-current-color-soft)')}
                        >
                            <ListFilter className="h-4 w-4" />
                            {filter.isActive && <span className="text-(--app-current-color)">({shown})</span>}
                        </Button>
                    </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent>Filter comments</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end">
                {/* Without it a row such as Status reads as a command on the comments. */}
                <DropdownMenuLabel>Filter comments</DropdownMenuLabel>
                <CommentFilterMenuItems filter={filter} members={members} onClose={() => setOpen(false)} />
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

// The row of card colors that narrows the filter to the colors switched on.
export function CommentColorFilterRow({ filter }: { filter: ReturnType<typeof useCommentFilter> }) {
    return (
        <>
            {EIGEN_STICKIES_COLORS[0].map((c) => {
                const active = filter.filter.colors?.has(c.value) ?? false;
                const mark = softMark(c.value);
                return (
                    <Tooltip key={c.value}>
                        <TooltipTrigger asChild>
                            <ColorSwatch
                                aria-label={`Filter by ${c.name.toLowerCase()}`}
                                aria-pressed={active}
                                fill={mark}
                                selected={active}
                                checkColor={readableTextColor(mark)}
                                onClick={() => filter.toggleColor(c.value)}
                            />
                        </TooltipTrigger>
                        <TooltipContent>Filter by {c.name.toLowerCase()}</TooltipContent>
                    </Tooltip>
                );
            })}
        </>
    );
}
