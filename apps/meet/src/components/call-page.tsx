// The page of one Meeting's call, which the call's route shows to anyone with the link: "Ready to join?", then the call,
// then the page after it. It makes the call session, which lives as long as the page, and shows the screen its phase asks
// for.

import { useAuth } from '@workspace/lib/auth';
import type { MeetingRef } from '@workspace/lib/types/call';
import { LoadingState, useLayout } from '@workspace/ui/components/layout/app';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { CallSession } from '../lib/call-session';
import { AfterCall } from './after-call';
import { InCall } from './in-call';
import { Lobby } from './lobby';

export function CallPage({ meeting }: { meeting: MeetingRef }) {
    const { user } = useAuth();
    const [session] = useState(() => new CallSession(meeting, user !== null));
    const call = useSyncExternalStore(session.subscribe, session.getSnapshot);
    const { setDocumentTitle } = useLayout();
    // The call itself names what it shows in the top bar.
    const title = call.answer ? undefined : (call.ready?.call?.title ?? '');

    useEffect(() => session.start(), [session]);
    useEffect(() => {
        if (title !== undefined) setDocumentTitle(title);
    }, [title, setDocumentTitle]);

    switch (call.phase) {
        case 'left':
        case 'moved':
        case 'refused':
        case 'ended':
        case 'never-started':
        case 'sign-in':
            return <AfterCall session={session} phase={call.phase} />;
        case 'in-call':
        case 'reconnecting':
            if (call.answer) return <InCall meeting={meeting} session={session} call={call} answer={call.answer} />;
            break;
        case 'asking':
        case 'connecting':
            if (!call.lobby) {
                return <LoadingState message={call.problem ?? 'Joining the call...'} />;
            }
    }
    return <Lobby session={session} call={call} />;
}
