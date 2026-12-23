// The route of Meet's start page. The page has no sidebar: everything a meeting starts with is in the page itself.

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
