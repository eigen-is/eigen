// The route of Meet's start page, for someone with an account of this server. It puts the list of coming meetings in
// the app's frame, with New in the sidebar, as in every app.

import { createFileRoute } from '@tanstack/react-router';
import { AppShell } from '@workspace/ui/components/layout/app';
import { MeetHome, MeetSidebar } from '../components/meet-home';
import { Route as RootRoute } from './__root';

export const Route = createFileRoute('/_auth/')({
    component: MeetPage,
});

function MeetPage() {
    const { user } = Route.useRouteContext();
    return (
        <AppShell
            appName="meet"
            rootRoute={RootRoute}
            sidebar={({ condensed }) => <MeetSidebar ownerId={user.id} condensed={condensed} />}
        >
            <MeetHome ownerId={user.id} />
        </AppShell>
    );
}
