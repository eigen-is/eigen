// The list on Meet's start page: the meetings in the viewer's calendars for today and the week after it, under their
// days as in Calendar's schedule, each with Join. It reads the calendars Calendar shows, so one hidden there stays out
// here too. A call on this server opens in this tab, as every call does, and one elsewhere in a new one.

import {
    addDays,
    formatEventHours,
    shownEvents,
    useAllSharedCalendarEvents,
    useCalendars,
    useEvents,
    useMyCalendarPerson,
    useSharedCalendars,
} from '@workspace/lib/calendar';
import { parseCallLink } from '@workspace/lib/call';
import { Button } from '@workspace/ui/components/button';
import { ScheduleDay } from '@workspace/ui/components/calendar';
import { EmptyState, ErrorState, LoadingState } from '@workspace/ui/components/layout/app';
import { useNow } from '@workspace/ui/hooks/use-now';
import { Video } from 'lucide-react';
import type { UpcomingMeeting } from '../lib/upcoming-meetings';
import { upcomingMeetings } from '../lib/upcoming-meetings';

const DAYS_SHOWN = 8;

export function MeetingList({ ownerId }: { ownerId: string }) {
    const viewer = useMyCalendarPerson();
    const now = useNow();
    const days = Array.from({ length: DAYS_SHOWN }, (_, i) => addDays(now, i));
    const from = days[0].getTime() / 1000;
    const to = addDays(now, DAYS_SHOWN).getTime() / 1000 - 1;

    const calendars = useCalendars(ownerId);
    const sharedCalendars = useSharedCalendars(ownerId);
    const own = useEvents(ownerId, from, to);
    const shared = useAllSharedCalendarEvents(sharedCalendars.data ?? [], from, to);

    const events = shownEvents(own.data ?? [], calendars.data ?? [], shared.data);
    const upcoming = upcomingMeetings(events, days, viewer, now);
    if (upcoming.length === 0) {
        if (calendars.isError || own.isError) return <ErrorState />;
        const isLoading = [calendars, sharedCalendars, own, shared].some((query) => query.isLoading);
        return isLoading ? <LoadingState /> : <NoMeetings />;
    }

    return (
        <div className="h-full overflow-auto">
            {upcoming.map(({ day, meetings }) => (
                <ScheduleDay key={day.getTime()} day={day}>
                    {meetings.map((meeting) => (
                        <MeetingRow key={`${meeting.event.startTime.getTime()} ${meeting.href}`} {...meeting} />
                    ))}
                </ScheduleDay>
            ))}
        </div>
    );
}

export function NoMeetings() {
    return <EmptyState hint="Use the “New” button to start a meeting or to join one with a link." />;
}

function MeetingRow({ event, href }: UpcomingMeeting) {
    const title = event.title || '(No title)';
    const elsewhere = !parseCallLink(href) && { target: '_blank', rel: 'noopener noreferrer' };
    return (
        <li className="flex items-center gap-3 px-2 py-1.5 text-sm sm:py-0 sm:not-first:pt-2">
            <div className="flex min-w-0 flex-1 flex-col sm:flex-row sm:gap-3">
                <span className="w-28 shrink-0 text-muted-foreground tabular-nums">{formatEventHours(event)}</span>
                <span className="truncate font-medium" title={title}>
                    {title}
                </span>
            </div>
            <Button size="sm" variant="outline" asChild>
                <a href={href} aria-label={`Join ${title}`} {...elsewhere}>
                    <Video />
                    Join
                </a>
            </Button>
        </li>
    );
}
