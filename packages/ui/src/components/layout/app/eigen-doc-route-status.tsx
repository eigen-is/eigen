// What the route of an Eigen document, a chat or a text file renders until its first query about the file answers: a
// loader, or the error with a retry, because the query's own attempts are spent. A failed query is not a verdict on
// access, so this never offers to request it.

import { Button } from '../../button';
import { LoadErrorState } from './error-state';
import { LoadingState } from './loading-state';

type EigenDocRouteStatusProps = {
    what?: string;
    error: Error | null;
    onRetry: () => void;
};

export function EigenDocRouteStatus({ what = 'this document', error, onRetry }: EigenDocRouteStatusProps) {
    if (!error) return <LoadingState />;
    return <LoadErrorState what={what} error={error} action={<Button onClick={onRetry}>Try again</Button>} />;
}
