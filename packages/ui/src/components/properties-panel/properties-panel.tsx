// The frame every properties panel shares, such as Slides' or Docs' selection panel: a fixed-width column at
// the right with an optional title bar and one scroller, and the section and row grammar the panels are written in.

import { ToolbarTitle } from '@workspace/ui/components/layout/toolbar/toolbar-title';
import { ScrollArea } from '@workspace/ui/components/scroll-area';
import { cn } from '@workspace/ui/lib/utils';
import type { ReactNode } from 'react';

type PropertiesPanelProps = {
    children: ReactNode;
    title?: ReactNode;
};

export function PropertiesPanel({ title, children }: PropertiesPanelProps) {
    return (
        <div className="app-panel app-right-slot bg-background h-full flex flex-col overflow-hidden">
            {title && (
                <div className="app-toolbar flex items-center app-gutter-x shrink-0">
                    <ToolbarTitle>{title}</ToolbarTitle>
                </div>
            )}
            {/* min-h-0, or the auto minimum holds this at the panel's full height below the title bar. Radix wraps the
                viewport's children in display: table, which sizes to content and defeats truncate, so force block. */}
            <ScrollArea className="flex-1 min-h-0 [&_[data-slot=scroll-area-viewport]>div]:!block">
                {children}
            </ScrollArea>
        </div>
    );
}

type PropertySectionProps = {
    title: string;
    children: ReactNode;
};

export function PropertySection({ title, children }: PropertySectionProps) {
    return (
        <div className="app-section">
            <h4 className="eigen-section-label mb-2.5">{title}</h4>
            <div className="space-y-2">{children}</div>
        </div>
    );
}

type PropertyRowProps = {
    label: string;
    children: ReactNode;
    className?: string;
    // Single-letter labels (X/Y/W/H) in a two-column grid, where the full label column would starve the input.
    compact?: boolean;
};

// One row grammar for every panel: a fixed label column and the control filling the rest, so number
// inputs, selects, color swatches and toggle groups all start on the same vertical line.
export function PropertyRow({ label, children, className, compact }: PropertyRowProps) {
    return (
        <div className={cn('flex items-center gap-2', className)}>
            <span className={cn('text-xs text-muted-foreground shrink-0 truncate', compact ? 'w-5' : 'w-14')}>
                {label}
            </span>
            <div className="flex-1 min-w-0">{children}</div>
        </div>
    );
}
