// shadcn's Progress on Radix: a horizontal bar that fills to a value from 0 to 100, such as an upload's
// progress. A screen reader hears the value as a percentage, and null, an empty bar, as progress that isn't
// known, after the bar's name, which every caller gives. indicatorClassName is our own prop, so a caller can
// color the fill.

import { cn } from '@workspace/ui/lib/utils';
import { Progress as ProgressPrimitive } from 'radix-ui';
import type * as React from 'react';

function Progress({
    className,
    value,
    indicatorClassName,
    ...props
}: React.ComponentProps<typeof ProgressPrimitive.Root> & { 'aria-label': string; indicatorClassName?: string }) {
    return (
        <ProgressPrimitive.Root
            data-slot="progress"
            value={value}
            className={cn('bg-primary/20 relative h-2 w-full overflow-hidden rounded-full', className)}
            {...props}
        >
            <ProgressPrimitive.Indicator
                data-slot="progress-indicator"
                className={cn('bg-primary h-full w-full flex-1 transition-all', indicatorClassName)}
                style={{ transform: `translateX(-${100 - (value || 0)}%)` }}
            />
        </ProgressPrimitive.Root>
    );
}

export { Progress };
