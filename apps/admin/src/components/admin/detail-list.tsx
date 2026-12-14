// A list inside a group of the Admin app, such as a team's members or mounts, or the backups of the server: a thin
// line above each row and under the last. Where a group holds a second list, such as an account's safety copies, that
// one has a caption.

import type { ReactNode } from 'react';

type DetailListProps = {
    title?: string;
    children: ReactNode;
};

export function DetailList({ title, children }: DetailListProps) {
    return (
        <div>
            {title && <h4 className="eigen-section-label mb-2">{title}</h4>}
            <div className="divide-y border-y">{children}</div>
        </div>
    );
}
