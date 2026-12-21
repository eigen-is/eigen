// The call window at one place, a document, a chat or a Meeting: the doorstep until the person is in, then the call.
// It lives outside the login, since a Meeting's visitors open it too.

import { useAuth } from '@workspace/lib/auth';
import type { CallPlace } from '@workspace/lib/types/call';
import { LoadingState } from '@workspace/ui/components/layout/app';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { CallSession } from '../lib/call-session';
import { Doorstep } from './doorstep';
import { InCall } from './in-call';

export function CallWindow({ place }: { place: CallPlace }) {
    const { user } = useAuth();
    const [session] = useState(() => new CallSession(place, user !== null));
    const call = useSyncExternalStore(session.subscribe, session.getSnapshot);
    const title = call.answer?.title || 'Call';

    useEffect(() => session.start(), [session]);
    useEffect(() => {
        document.title = title;
    }, [title]);

    if (call.phase === 'asking' || call.phase === 'connecting') {
        return (
            <div className="flex h-dvh">
                <LoadingState message="Joining the call..." />
            </div>
        );
    }
    if (call.answer && (call.phase === 'in-call' || call.phase === 'reconnecting')) {
        return <InCall place={place} session={session} call={call} answer={call.answer} />;
    }
    return <Doorstep place={place} session={session} call={call} />;
}
