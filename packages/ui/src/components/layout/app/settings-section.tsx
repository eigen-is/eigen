// One section of a settings page or a long form, such as Mail in Admin's Server settings or Appearance in Space's
// Preferences: a small heading in capitals, an optional sentence on the whole section, and its fields below.

import type { ReactNode } from 'react';

type SettingsSectionProps = {
    title: string;
    // Set when the heading names a field below it, such as Space's signature editor.
    titleId?: string;
    description?: ReactNode;
    children: ReactNode;
};

export function SettingsSection({ title, titleId, description, children }: SettingsSectionProps) {
    return (
        <div className="space-y-4">
            <h3 id={titleId} className="text-sm font-medium text-muted-foreground uppercase tracking-wide">
                {title}
            </h3>
            {description && <p className="text-sm text-muted-foreground">{description}</p>}
            {children}
        </div>
    );
}
