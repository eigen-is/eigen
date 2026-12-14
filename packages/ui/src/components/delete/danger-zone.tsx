// The red "Danger zone" at the foot of a detail page, such as an admin's user detail: one row per action that loses
// data or access, each a line on what it does and a red button. The button only opens its host's question, such as
// a destructive ConfirmDialog, so each host words and runs its own. It is a SettingsSection in red.

import type { ReactNode } from 'react';
import { Button } from '../button';

export function DangerZone({ children }: { children: ReactNode }) {
    return (
        <section className="space-y-4 border-t-2 border-destructive pt-2 not-first:mt-10">
            <h3 className="text-base font-medium text-destructive">Danger zone</h3>
            {children}
        </section>
    );
}

type DangerZoneRowProps = {
    description: string;
    buttonLabel: string;
    onClick: () => void;
    // Where the focus goes once its question closes over a page that drew this button away, such as the button that
    // undoes it.
    focusKey?: string;
};

export function DangerZoneRow({ description, buttonLabel, onClick, focusKey }: DangerZoneRowProps) {
    return (
        <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">{description}</p>
            <Button variant="destructive" size="sm" className="shrink-0" onClick={onClick} data-focus-key={focusKey}>
                {buttonLabel}
            </Button>
        </div>
    );
}
