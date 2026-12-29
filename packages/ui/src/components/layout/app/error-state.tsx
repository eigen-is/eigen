// The centered message a page or panel shows in place of what it can't show, such as the error boundary's fallback,
// with an optional detail line and action under it. A screen reader says it as it shows. LoadErrorState is the one for
// a failed load, such as a list of emails: the default sentence, and under it what failed and why. LoadErrorLine says
// it in one line, for a small spot such as a settings section. LoadStatus is all a page shows until its first data is
// there: the loader, then the data or that error.

import type { ReactNode } from 'react';
import { Button } from '../../button';
import { LoadingState } from './loading-state';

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
            <div role="alert" className="space-y-2">
                <p className="text-destructive">{message}</p>
                {detail && <p className="text-muted-foreground text-sm">{detail}</p>}
            </div>
            {action}
        </div>
    );
}

type LoadErrorStateProps = {
    // Reads after "Could not load", such as "emails".
    what: string;
    error: Error;
    // For a page that has nothing else to do, such as a document's.
    onRetry?: () => void;
};

export function LoadErrorState({ what, error, onRetry }: LoadErrorStateProps) {
    return (
        <ErrorState
            detail={`Could not load ${what}. ${error.message}`}
            action={onRetry && <Button onClick={onRetry}>Try again</Button>}
        />
    );
}

export function LoadErrorLine({ what }: Pick<LoadErrorStateProps, 'what'>) {
    return <p className="text-sm text-destructive">{`Could not load ${what}.`}</p>;
}

export type LoadStatusProps = Omit<LoadErrorStateProps, 'error'> & { error: Error | null };

export function LoadStatus({ error, ...rest }: LoadStatusProps) {
    return error ? <LoadErrorState error={error} {...rest} /> : <LoadingState />;
}
