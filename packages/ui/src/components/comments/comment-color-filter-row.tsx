// The row of card colors that narrows a comment filter to the colors switched on, in a comment panel's filter popover
// and on the Stickies board's bar. The filter state is the caller's useCommentFilter, and the caller lays the row out.

import type { useCommentFilter } from '@workspace/lib/comments';
import { EIGEN_STICKIES_COLORS, softFill } from '@workspace/lib/constants/colors';
import { Tooltip, TooltipContent, TooltipTrigger } from '@workspace/ui/components/tooltip';
import { cn } from '@workspace/ui/lib/utils';
import { Check } from 'lucide-react';

export function CommentColorFilterRow({ filter }: { filter: ReturnType<typeof useCommentFilter> }) {
    return (
        <>
            {EIGEN_STICKIES_COLORS[0].map((c) => {
                const active = filter.filter.colors?.has(c.value) ?? false;
                return (
                    <Tooltip key={c.value}>
                        <TooltipTrigger asChild>
                            <button
                                type="button"
                                className={cn(
                                    'flex h-4 w-4 items-center justify-center rounded-full border border-border/50 transition-transform hover:scale-125',
                                    active && 'ring-2 ring-ring ring-offset-1',
                                )}
                                style={{ backgroundColor: softFill(c.value) }}
                                onClick={() => filter.toggleColor(c.value)}
                            >
                                {active && <Check className="h-2 w-2" />}
                            </button>
                        </TooltipTrigger>
                        <TooltipContent>Filter by {c.name.toLowerCase()}</TooltipContent>
                    </Tooltip>
                );
            })}
        </>
    );
}
