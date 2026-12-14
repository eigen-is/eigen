// One group of a settings page or a long form, such as Signature in Space's Mail settings: a thick line at its top, its
// title under it, an optional sentence on the whole group, and its fields. The title is left out where the page has only
// this group, since the toolbar names it already. A Save that writes the group ends it or the page.

import { cn } from '@workspace/ui/lib/utils';
import type { ReactNode } from 'react';

type SettingsSectionProps = {
    title?: string;
    // Set when the title names a field below it, such as Space's signature editor.
    titleId?: string;
    description?: ReactNode;
    children: ReactNode;
};

export function SettingsSection({ title, titleId, description, children }: SettingsSectionProps) {
    return (
        <section className="space-y-4 border-t-2 border-foreground pt-2 not-first:mt-10">
            {title && (
                <h3 id={titleId} className={cn('text-base font-medium', description && 'mb-1')}>
                    {title}
                </h3>
            )}
            {description && <p className="text-sm text-muted-foreground">{description}</p>}
            {children}
        </section>
    );
}
