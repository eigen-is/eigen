// The pane a quick look of a parsed file draws into, such as an .ics or an .eml, with what it shows before its payload:
// the file is too large, still loading, or failed to load. It is shared, so every such file says the same things. The
// counted lines a payload ends on are here too.

import { formatFileSize } from '@workspace/lib/format';
import { previewCountLines } from '@workspace/lib/transfer';
import type { ReactNode } from 'react';
import { cn } from '../../lib/utils';
import { EmptyState } from '../layout/app/empty-state';
import { LoadErrorState } from '../layout/app/error-state';
import { LoadingState } from '../layout/app/loading-state';

// The box every non-image preview fills: the overlay's content area minus its header and footer. On a
// phone it takes the whole width the overlay allows, so a message reads in the column width the mail
// reader gives it rather than in two thirds of it.
export const PREVIEW_PANE_CLASS = 'w-[90vw] sm:w-[80vw] h-[calc(100vh-7rem)]';

// The gutter a payload draws in: the reader's on a phone, roomier once there is room.
export const PREVIEW_BODY_CLASS = 'p-4 sm:p-8';

type PreviewPaneProps = {
    // Past its format's import ceiling nothing was fetched, because the route would refuse the file.
    oversize: boolean;
    maxBytes: number;
    error: Error | null;
    // Nothing until the payload is there, which shows the loader or the error.
    children: ReactNode;
};

export function PreviewPane({ oversize, maxBytes, error, children }: PreviewPaneProps) {
    return (
        <div className={cn(PREVIEW_PANE_CLASS, 'overflow-auto rounded bg-background')}>
            {oversize ? (
                <EmptyState
                    message="File too large to preview"
                    hint={`A file over ${formatFileSize(maxBytes)} can’t be imported either.`}
                />
            ) : (
                children || (error ? <LoadErrorState what="the preview" error={error} /> : <LoadingState />)
            )}
        </div>
    );
}

// The counted lines a payload ends on, wherever it is drawn: the quick look under the cards, the drive
// hero under its three rows, and an empty file's hint, which joins the same lines.
export function PreviewCounts({
    remaining,
    dropped,
    noun,
    className,
}: {
    remaining: number;
    dropped: number;
    noun: string;
    className?: string;
}) {
    return previewCountLines(remaining, dropped, noun).map((line) => (
        <p key={line} className={cn('text-sm text-muted-foreground', className)}>
            {line}
        </p>
    ));
}
