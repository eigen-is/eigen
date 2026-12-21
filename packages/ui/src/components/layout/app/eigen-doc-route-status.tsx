import { Button } from '../../button';
import { ErrorState } from './error-state';
import { LoadingState } from './loading-state';

type EigenDocRouteStatusProps = {
    isError: boolean;
    error: Error | null;
    onRetry: () => void;
};

// What the route of an Eigen document or a text file renders until the query for the file's row answers. A failed query
// is not a verdict on access, so this never offers to request it; retry, because the query's own attempts are spent.
export function EigenDocRouteStatus({ isError, error, onRetry }: EigenDocRouteStatusProps) {
    if (!isError) return <LoadingState />;
    return (
        <ErrorState
            message="Could not open this document."
            detail={error?.message}
            action={<Button onClick={onRetry}>Try again</Button>}
        />
    );
}
