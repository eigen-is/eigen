// The parts an opened item's body is built from, so a card, a comment, a contact and a calendar event read as one
// design, in a dialog or beside a list. On top is the item's own block, square and colored as its card is in a list.
// Under it comes a muted meta line, such as who created it, then sections under a caption, such as an event's guests
// or a thread's activity. An item may leave a part out: an opened event has no block.

import { colorSurface } from '@workspace/ui/lib/color-surface';
import { cn } from '@workspace/ui/lib/utils';
import type { MouseEventHandler, ReactNode } from 'react';

type DetailItemBlockProps = {
    title: string;
    // The color a person picked for the item, such as its calendar's or the card's. Without one the block is muted.
    color?: string | null;
    // Takes the reader to where the item sits, such as a comment's anchor in its document.
    onClick?: MouseEventHandler<HTMLDivElement>;
    children?: ReactNode;
};

export function DetailItemBlock({ title, color, onClick, children }: DetailItemBlockProps) {
    const surface = color ? colorSurface(color) : undefined;
    return (
        <div
            className={cn(
                'eigen-block p-3',
                surface?.className ?? 'bg-muted text-foreground',
                onClick && 'cursor-pointer',
            )}
            style={surface?.style}
            onClick={onClick}
        >
            <h2 className="eigen-title break-words">{title}</h2>
            {children && <div className="mt-1 text-sm">{children}</div>}
        </div>
    );
}

export function DetailMeta({ children }: { children: ReactNode }) {
    return <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">{children}</div>;
}

type DetailSectionProps = {
    label: string;
    children?: ReactNode;
};

// With no children it is a caption alone, over a list its host draws below, such as a thread's messages. The first
// in its parent has no gap above it, so it lines up with what sits beside it, such as a contact's photo.
export function DetailSection({ label, children }: DetailSectionProps) {
    return (
        <section className="mt-6 first:mt-0 text-sm">
            <h3 className="eigen-section-label mb-2">{label}</h3>
            {children}
        </section>
    );
}
