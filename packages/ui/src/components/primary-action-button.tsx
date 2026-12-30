// The brand-colored button that starts an app's main action, such as Compose or Create event, with the same plus in
// every app. It stands at the top of an app's sidebar with its label. Condensed, it shows the plus alone, as on a
// tablet's rail and in a phone's bar above the list. renderTrigger draws the plus and label inside the caller's own
// element, such as a link.

import { cn } from '@workspace/ui/lib/utils';
import { Plus } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { Button } from './button';

type PrimaryActionButtonProps = ComponentProps<typeof Button> & {
    label: string;
    condensed?: boolean;
    renderTrigger?: (content: ReactNode) => ReactNode;
};

export function PrimaryActionButton({
    label,
    condensed = false,
    renderTrigger,
    className,
    ...props
}: PrimaryActionButtonProps) {
    const content = (
        <>
            <Plus className="h-4 w-4" />
            {!condensed && <span>{label}</span>}
        </>
    );

    return (
        <Button
            variant="ghost"
            size={condensed ? 'icon' : 'default'}
            className={cn('hover:opacity-90', condensed ? 'w-10 p-0' : 'w-full justify-start gap-3', className)}
            // The app's brand color, from the --sidebar-newbtn-* variables. Inline, so it wins over the utilities.
            style={{ backgroundColor: 'var(--sidebar-newbtn-bg)', color: 'var(--sidebar-newbtn-fg)' }}
            // Condensed, the plus stands alone, so the label is its name.
            aria-label={condensed ? label : undefined}
            {...props}
            asChild={!!renderTrigger}
        >
            {renderTrigger ? renderTrigger(content) : content}
        </Button>
    );
}
