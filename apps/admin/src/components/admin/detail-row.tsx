// One fact of a user or team in the Admin app's detail, such as Role or Two-factor: its name at the left and its state
// at the right, with the button that changes it beside the state, or a select in its place.

import type { ReactNode } from 'react';

type DetailRowProps = {
    label: string;
    // Set when the state is a control the label names.
    htmlFor?: string;
    // A line under the row, such as that a team's mailbox has no readers.
    note?: ReactNode;
    children: ReactNode;
};

export function DetailRow({ label, htmlFor, note, children }: DetailRowProps) {
    return (
        <div className="space-y-1 text-sm">
            <div className="flex items-center justify-between gap-4">
                {htmlFor ? (
                    <label htmlFor={htmlFor} className="shrink-0 text-muted-foreground">
                        {label}
                    </label>
                ) : (
                    <span className="shrink-0 text-muted-foreground">{label}</span>
                )}
                <div className="flex min-w-0 items-center gap-3 text-right break-words">{children}</div>
            </div>
            {note && <p className="text-xs text-muted-foreground">{note}</p>}
        </div>
    );
}
