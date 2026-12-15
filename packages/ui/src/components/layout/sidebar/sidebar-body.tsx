// The content column of an app's sidebar, which each app's own sidebar, such as Calendar's, puts its sections in. It is
// as tall as the sidebar, so a last section with mt-auto, such as the storage bar, rests at the bottom, and it pads
// with the sidebar's gutter, so no section sets its own.

import type { ReactNode } from 'react';
import { cn } from '../../../lib/utils';

type SidebarBodyProps = {
    children: ReactNode;
    className?: string;
};

// The top padding centers the 2.25rem primary button on the toolbar beside the sidebar.
export function SidebarBody({ children, className }: SidebarBodyProps) {
    return (
        <div className={cn('flex h-full flex-col app-gutter pt-[calc((var(--app-toolbar-h)-2.25rem)/2)]', className)}>
            {children}
        </div>
    );
}
