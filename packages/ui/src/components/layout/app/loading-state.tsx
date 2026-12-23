// What a page, a column or a list shows while its content loads: the Eigen loader in the middle of the room it has. It
// shows only once the wait takes long enough to notice. A message under it, such as a slow document's, shows at once,
// since whoever passes one has a wait to explain.

import { cn } from '../../../lib/utils';
import { EigenLoader } from '../../braket/eigen-loader';

type LoadingStateProps = {
    message?: string;
};

export function LoadingState({ message }: LoadingStateProps) {
    return (
        <div
            className={cn(
                'flex flex-1 items-center justify-center h-full w-full',
                message && 'flex-col gap-4 p-8 text-center',
            )}
        >
            <EigenLoader className="eigen-late" />
            {message && <p className="text-sm text-muted-foreground">{message}</p>}
        </div>
    );
}
