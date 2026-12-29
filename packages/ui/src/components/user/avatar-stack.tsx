// A row of pictures of people that overlap, such as who can open a file or who is in a document with you. Each lies over
// the one before, with a ring in the color of the page between them, since two neighbors can have one color.

import { cn } from '@workspace/ui/lib/utils';
import type { ReactNode } from 'react';

// Spans, since the row may sit in a button. `relative` paints each child over the one before, or a picture inside a
// button would cover the ring of the next.
export function AvatarStack({ children, className }: { children: ReactNode; className?: string }) {
    return (
        <span className={cn('flex -space-x-3 *:relative *:rounded-full *:ring-2 *:ring-background', className)}>
            {children}
        </span>
    );
}
