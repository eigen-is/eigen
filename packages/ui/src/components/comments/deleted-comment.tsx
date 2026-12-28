// How a deleted comment shows wherever a card is reached, such as the pane and the card dialog: its title grayed and
// one line that says it was deleted. A comment is deleted when its thread is gone or its document no longer uses the
// card. Nothing here acts, so nobody replies to, resolves, assigns or edits a comment that is gone. It takes over the
// focus of a field that went with the comment.

import { useLayoutEffect, useRef, useState } from 'react';
import { cn } from '../../lib/utils';

export function DeletedComment({ title, className }: { title: string; className?: string }) {
    const ref = useRef<HTMLDivElement>(null);
    // A field that goes with the comment, such as its reply box, would leave your next key to the document.
    const [focused] = useState(() => document.activeElement);
    useLayoutEffect(() => {
        if (focused?.isConnected === false) ref.current?.focus();
    }, [focused]);
    return (
        <div ref={ref} tabIndex={-1} className={cn('text-sm text-muted-foreground outline-none', className)}>
            <p className="line-clamp-2">{title}</p>
            <p className="mt-1 text-xs">This comment was deleted</p>
        </div>
    );
}
