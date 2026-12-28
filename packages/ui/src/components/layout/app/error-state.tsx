// The centered message a page or panel shows in place of what it can't show, such as the error boundary's fallback,
// with an optional detail line and action under it. LoadErrorState is the one for a failed load, such as a list of
// emails or a settings page: the default sentence, and under it what failed and why.

import type { ReactNode } from 'react';

type ErrorStateProps = {
    message?: string;
    detail?: string;
    action?: ReactNode;
};

export function ErrorState({
    message = 'Encountering the null vector: a rendezvous with nothing at all.',
    detail,
    action,
}: ErrorStateProps) {
    return (
        <div className="flex flex-1 flex-col items-center justify-center h-full w-full gap-2 p-8 text-center">
            <p className="text-destructive">{message}</p>
            {detail && <p className="text-muted-foreground text-sm">{detail}</p>}
            {action}
        </div>
    );
}

type LoadErrorStateProps = {
    // Reads after "Could not load", such as "emails".
    what: string;
    error: Error;
    action?: ReactNode;
};

export function LoadErrorState({ what, error, action }: LoadErrorStateProps) {
    return <ErrorState detail={`Could not load ${what}. ${error.message}`} action={action} />;
}
