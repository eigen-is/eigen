// One group of a settings page, a long form or an Admin detail, such as Signature in Space's Mail settings or a team's
// Members: a thick line at its top, its title under it, an optional sentence on the whole group, and its fields or rows.
// The title is left out where the page has only this group, since the page's title names it already. A button that acts on
// the whole group, such as Edit or Add, stands at the right of the title. A Save that writes the group ends it or the
// page.

import { cn } from '@workspace/ui/lib/utils';
import type { ReactNode } from 'react';

type SettingsSectionProps = {
    title?: string;
    // Set when the title names a field below it, such as Space's signature editor.
    titleId?: string;
    description?: ReactNode;
    action?: ReactNode;
    // In red, for DangerZone.
    destructive?: boolean;
    children: ReactNode;
};

export function SettingsSection({ title, titleId, description, action, destructive, children }: SettingsSectionProps) {
    return (
        <section
            className={cn(
                'space-y-4 border-t-2 pt-2 not-first:mt-10',
                destructive ? 'border-destructive' : 'border-foreground',
            )}
        >
            {title && (
                <div className={cn('flex items-center justify-between gap-3', description && 'mb-1')}>
                    <h3 id={titleId} className={cn('eigen-title', destructive && 'text-destructive')}>
                        {title}
                    </h3>
                    {/* Taller than the title, it would push it down from where the other groups have theirs. */}
                    {action && <div className="-my-1 shrink-0">{action}</div>}
                </div>
            )}
            {description && <p className="text-sm text-muted-foreground">{description}</p>}
            {children}
        </section>
    );
}
