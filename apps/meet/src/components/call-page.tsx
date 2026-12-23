// The page of one Meeting's call: "Ready to join?", then the call, then the page after it. It lives outside the login,
// since visitors open it too.

import { useAuth } from '@workspace/lib/auth';
import type { MeetingRef } from '@workspace/lib/types/call';
import { LoadingState } from '@workspace/ui/components/layout/app';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { CallSession } from '../lib/call-session';
import { AfterCall } from './after-call';
import { InCall } from './in-call';
import { Lobby } from './lobby';

export function CallPage({ meeting }: { meeting: MeetingRef }) {
    const { user } = useAuth();
    const [session] = useState(() => new CallSession(meeting, user !== null));
    const call = useSyncExternalStore(session.subscribe, session.getSnapshot);
    const title = call.answer?.title || call.ready?.call?.title || 'Call';

    useEffect(() => session.start(), [session]);
    useEffect(() => {
        document.title = title;
    }, [title]);

    switch (call.phase) {
        case 'left':
        case 'moved':
        case 'refused':
        case 'ended':
        case 'sign-in':
            return <AfterCall session={session} phase={call.phase} />;
        case 'in-call':
        case 'reconnecting':
            if (call.answer) return <InCall meeting={meeting} session={session} call={call} answer={call.answer} />;
            break;
        case 'asking':
        case 'connecting':
            if (!call.lobby) {
                return (
                    <div className="flex h-dvh">
                        <LoadingState message={call.problem ?? 'Joining the call...'} />
                    </div>
                );
            }
    }
    return <Lobby session={session} call={call} />;
}
