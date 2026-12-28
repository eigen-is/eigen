// The frame every properties panel shares, such as Slides' or Docs' selection panel: a column at the
// right with an optional title bar and one scroller, and the section and row grammar the panels are written in.

import { ToolbarTitle } from '@workspace/ui/components/layout/toolbar/toolbar-title';
import { ScrollArea } from '@workspace/ui/components/scroll-area';
import { cn } from '@workspace/ui/lib/utils';
import type { ReactNode } from 'react';
import { createContext, useContext } from 'react';

type PropertiesPanelProps = {
    children: ReactNode;
    title?: ReactNode;
};

export function PropertiesPanel({ title, children }: PropertiesPanelProps) {
    return (
        <div className="app-panel app-right-slot bg-background h-full flex flex-col overflow-hidden">
            {title && (
                <div className="app-toolbar">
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
    title?: string;
    // The title's id, for a field that takes the title as its name.
    titleId?: string;
    children: ReactNode;
};

export function PropertySection({ title, titleId, children }: PropertySectionProps) {
    return (
        <div className="app-section">
            {title && (
                <h4 id={titleId} className="eigen-section-label mb-2.5">
                    {title}
                </h4>
            )}
            <div className="space-y-2">{children}</div>
        </div>
    );
}

const PropertyRowNameContext = createContext<string | undefined>(undefined);

// The name a field in a PropertyRow takes as its aria-label.
export function usePropertyRowName(): string | undefined {
    return useContext(PropertyRowNameContext);
}

type PropertyRowProps = {
    label: string;
    // For a label that is short or that two rows of a panel share, e.g. "Letter spacing" for Letter.
    'aria-label'?: string;
    children: ReactNode;
    className?: string;
    // Single-letter labels (X/Y/W/H) in a two-column grid, where the full label column would starve the input.
    compact?: boolean;
};

// One row grammar for every panel: a fixed label column and the control filling the rest, so number
// inputs, selects, color swatches and toggle groups all start on the same vertical line.
export function PropertyRow({
    label,
    'aria-label': ariaLabel = label,
    children,
    className,
    compact,
}: PropertyRowProps) {
    return (
        <div className={cn('flex items-center gap-2', className)}>
            <span
                title={label}
                className={cn('text-xs text-muted-foreground shrink-0 truncate', compact ? 'w-5' : 'w-14')}
            >
                {label}
            </span>
            <div className="flex-1 min-w-0">
                <PropertyRowNameContext.Provider value={ariaLabel}>{children}</PropertyRowNameContext.Provider>
            </div>
        </div>
    );
}
