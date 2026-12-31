// What an app draws over a place that takes files while someone drags one from the computer over it, such as a Drive
// folder, a mail draft or a drawing: a dashed frame with an icon and what a drop does. It covers its nearest positioned
// parent and lets the drop through to it. It stays drawn while hidden, so it can fade, and a screen reader finds it
// only while it shows.

import { cn } from '@workspace/ui/lib/utils';
import type { LucideIcon } from 'lucide-react';
import { UploadIcon } from 'lucide-react';

type FileDropOverlayProps = {
    visible: boolean;
    label: string;
    icon?: LucideIcon;
    // The canvas pins its paper's light colors here, so the frame reads against the page and not the app's theme.
    className?: string;
};

export function FileDropOverlay({ visible, label, icon: Icon = UploadIcon, className }: FileDropOverlayProps) {
    return (
        <div
            aria-hidden={!visible}
            className={cn(
                'pointer-events-none absolute inset-0 rounded-lg border-2 border-dashed border-primary bg-primary/5 flex items-center justify-center transition-opacity z-10',
                visible ? 'opacity-100' : 'opacity-0',
                className,
            )}
        >
            <div className="flex items-center gap-2 text-primary text-sm font-medium">
                <Icon className="h-4 w-4" />
                {label}
            </div>
        </div>
    );
}
