// The dot on something that holds news for you, such as a chat in a list or a card with an unread reply. It sits on the
// top-right corner of its nearest positioned parent, in red. A caller can pass its own place and color: Mail's list and
// the notification bell put it in the row's left gutter, in the app's color. A screen reader reads it as "Unread".

import { cn } from '@workspace/ui/lib/utils';

export function UnreadDot({ className }: { className?: string }) {
    return (
        <span className={cn('absolute -top-1 -right-1 h-2 w-2 rounded-full bg-destructive', className)}>
            <span className="sr-only">Unread</span>
        </span>
    );
}
