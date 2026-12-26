// A small count on the corner of an icon or a picture, whose parent is `relative`. It is red, for what waits for you. A
// count that asks nothing, such as the people in a document, passes a quiet color.

import { cn } from '@workspace/ui/lib/utils';

export function CountBadge({ count, className }: { count: number; className?: string }) {
    if (count <= 0) return null;
    return (
        <span
            aria-hidden="true"
            className={cn(
                'absolute -top-0.5 -right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-destructive px-0.5 text-[9px] font-medium text-white pointer-events-none',
                className,
            )}
        >
            {count > 99 ? '99+' : count}
        </span>
    );
}
