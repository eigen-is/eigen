// A small pill that floats over a canvas, such as Vector's: a short hint while a line is drawn, or a readout such as the
// zoom, which resets on a click. The caller places it, and its class sets the text color, as eigen-paper does.

import { cn } from '@workspace/ui/lib/utils';
import type { ReactNode } from 'react';

type HintPillProps = {
    className?: string;
    // Makes the pill a button.
    onClick?: () => void;
    title?: string;
    children: ReactNode;
};

export function HintPill({ className, onClick, title, children }: HintPillProps) {
    const base = 'absolute z-10 rounded-md border bg-popover px-2.5 py-1 text-xs shadow-sm';
    if (onClick) {
        return (
            <button
                type="button"
                className={cn(base, className)}
                title={title}
                // The press would start a gesture on the canvas under the pill.
                onPointerDown={(e) => e.stopPropagation()}
                onClick={onClick}
            >
                {children}
            </button>
        );
    }
    return <div className={cn(base, 'pointer-events-none', className)}>{children}</div>;
}
