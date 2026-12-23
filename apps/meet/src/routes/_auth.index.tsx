// The route of Meet's start page, for someone with an account of this server. It puts the list of meetings in the app's
// frame, with New in the sidebar, as in every app. The URL names the days shown once they aren't the coming week.

import { createFileRoute } from '@tanstack/react-router';
import { parseDayKey, toLocalDateString } from '@workspace/lib/calendar';
import { AppShell } from '@workspace/ui/components/layout/app';
import { MeetHome, MeetSidebar } from '../components/meet-home';
import { Route as RootRoute } from './__root';

export const Route = createFileRoute('/_auth/')({
    component: MeetPage,
    validateSearch: (search: Record<string, unknown>): { view?: 'day'; date?: string } => ({
        view: search.view === 'day' ? 'day' : undefined,
        date: typeof search.date === 'string' && parseDayKey(search.date) ? search.date : undefined,
    }),
});

function MeetPage() {
    const { user } = Route.useRouteContext();
    const { view, date } = Route.useSearch();
    const navigate = Route.useNavigate();
    return (
        <AppShell
            appName="meet"
            rootRoute={RootRoute}
            sidebar={({ condensed }) => <MeetSidebar ownerId={user.id} condensed={condensed} />}
        >
            <MeetHome
                ownerId={user.id}
                view={view ?? 'week'}
                date={date === undefined ? undefined : (parseDayKey(date) ?? undefined)}
                onShow={(picked, day) =>
                    navigate({
                        search: {
                            view: picked === 'day' ? picked : undefined,
                            date: day && toLocalDateString(day),
                        },
                    })
                }
            />
        </AppShell>
    );
}
