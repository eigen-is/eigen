// The route of a Meeting's call. It lives outside the login, since visitors open it too, and keeps one top bar over
// "Ready to join?", the call and the page after it.

import { createFileRoute } from '@tanstack/react-router';
import { AppShell } from '@workspace/ui/components/layout/app';
import { CallPage } from '../components/call-page';
import { Route as RootRoute } from './__root';

export const Route = createFileRoute('/$ownerId/$meetingId')({
    component: MeetingCall,
});

function MeetingCall() {
    return (
        <AppShell appName="meet" rootRoute={RootRoute}>
            <CallPage meeting={Route.useParams()} />
        </AppShell>
    );
}
