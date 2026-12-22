// Meet's start page, where a meeting starts.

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
            <MeetHome />
        </AppShell>
    );
}
