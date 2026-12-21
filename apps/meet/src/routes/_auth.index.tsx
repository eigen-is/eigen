// Meet's start page: the calls going on that the user may walk into, and their own Meetings.

import { createFileRoute } from '@tanstack/react-router';
import { AppShell } from '@workspace/ui/components/layout/app';
import { MeetHome } from '../components/meet-home';
import { Route as RootRoute } from './__root';

export const Route = createFileRoute('/_auth/')({
    component: MeetPage,
});

function MeetPage() {
    const { user } = Route.useRouteContext();
    return (
        <AppShell appName="meet" rootRoute={RootRoute}>
            <MeetHome ownerId={user.id} />
        </AppShell>
    );
}
