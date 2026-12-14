// The facts of a user, a team or the server in the Admin app, such as Role, Two-factor or Version, as DetailRows around
// DetailRow: each has its name at the left and its state right beside it, with the button that changes it after the
// state, or a select in its place. The names take one width everywhere, so the states line up.

import type { ReactNode } from 'react';

export function DetailRows({ children }: { children: ReactNode }) {
    return <dl className="space-y-2 text-sm">{children}</dl>;
}

type DetailRowProps = {
    label: string;
    // Set when the state is a control the label names.
    htmlFor?: string;
    // A line under the state, such as that a team's mailbox has no readers.
    note?: ReactNode;
    children: ReactNode;
};

export function DetailRow({ label, htmlFor, note, children }: DetailRowProps) {
    return (
        <div className="grid grid-cols-[8.5rem_minmax(0,1fr)] items-baseline">
            <dt className="text-muted-foreground">{htmlFor ? <label htmlFor={htmlFor}>{label}</label> : label}</dt>
            <dd className="break-words">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">{children}</div>
                {note && <p className="text-xs text-muted-foreground">{note}</p>}
            </dd>
        </div>
    );
}
