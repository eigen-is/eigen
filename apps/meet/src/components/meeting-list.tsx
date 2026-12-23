// The list on Meet's start page: the meetings in the viewer's calendars on the days it is given, drawn as in Calendar's
// schedule, each with Join. It reads the calendars Calendar shows, so one hidden there stays out here too. A meeting that
// is on now stands out, and so does one whose call people are already in, with their faces. A call on this server opens
// in this tab, and one elsewhere in a new one.

import {
    addDays,
    getCalendarColor,
    hasEnded,
    shownEvents,
    toLocalDateString,
    useAllSharedCalendarEvents,
    useCalendars,
    useEvents,
    useMyCalendarPerson,
    useSharedCalendars,
} from '@workspace/lib/calendar';
import type { LiveCall } from '@workspace/lib/call';
import { parseCallLink, placeWithoutCall, useLiveCalls } from '@workspace/lib/call';
import { meetingKey } from '@workspace/lib/types/call';
import { Badge } from '@workspace/ui/components/badge';
import { Button } from '@workspace/ui/components/button';
import { ScheduleDay, ScheduleEvent } from '@workspace/ui/components/calendar';
import { EmptyState, ErrorState, LoadingState } from '@workspace/ui/components/layout/app';
import { useNow } from '@workspace/ui/hooks/use-now';
import { cn } from '@workspace/ui/lib/utils';
import { Video } from 'lucide-react';
import type { ListedMeeting } from '../lib/meetings-of-days';
import { meetingsOfDays } from '../lib/meetings-of-days';
import { Faces, whoIsThere } from './who-is-there';

export function MeetingList({ ownerId, days }: { ownerId: string; days: readonly Date[] }) {
    const viewer = useMyCalendarPerson();
    const today = toLocalDateString(useNow());
    const from = days[0].getTime() / 1000;
    const to = addDays(days[days.length - 1], 1).getTime() / 1000 - 1;

    const calendars = useCalendars(ownerId);
    const sharedCalendars = useSharedCalendars(ownerId);
    const own = useEvents(ownerId, from, to);
    const shared = useAllSharedCalendarEvents(sharedCalendars.data ?? [], from, to);

    const events = shownEvents(own.data ?? [], calendars.data ?? [], shared.data);
    const listed = meetingsOfDays(events, days, viewer).map(({ day, meetings }) => {
        // People may join long before or after the hour, but hardly on another day.
        const isToday = toLocalDateString(day) === today;
        return {
            day,
            meetings: meetings.map((meeting) => ({ meeting, here: isToday ? parseCallLink(meeting.link.href) : null })),
        };
    });
    const live = useLiveCalls(listed.flatMap(({ meetings }) => meetings.flatMap(({ here }) => here ?? [])));

    if (listed.length === 0) {
        if ([calendars, sharedCalendars, own].some((query) => query.isError)) return <ErrorState />;
        const isLoading = [calendars, sharedCalendars, own, shared].some((query) => query.isLoading);
        if (isLoading) return <LoadingState />;
        return <EmptyState hint="Use the “New” button to start a meeting or to join one with a link." />;
    }

    return (
        <div className="h-full overflow-auto">
            {listed.map(({ day, meetings }) => (
                <ScheduleDay key={day.getTime()} day={day}>
                    {meetings.map(({ meeting, here }) => (
                        <MeetingRow
                            key={meeting.key}
                            meeting={meeting}
                            color={getCalendarColor(meeting.event, calendars.data ?? [], sharedCalendars.data)}
                            live={here ? live.get(meetingKey(here)) : undefined}
                        />
                    ))}
                </ScheduleDay>
            ))}
        </div>
    );
}

type MeetingRowProps = { meeting: ListedMeeting; color: string; live: LiveCall | undefined };

function MeetingRow({ meeting: { event, link, pending }, color, live }: MeetingRowProps) {
    const now = useNow();
    const past = hasEnded(event, now);
    const isNow = !event.allDay && event.startTime <= now && !past;
    const elsewhere = link.service !== undefined && { target: '_blank', rel: 'noopener noreferrer' };
    return (
        <li className={cn('flex items-center gap-3 px-2 not-first:pt-2', past && !live && 'opacity-60')}>
            <ScheduleEvent
                event={event}
                color={color}
                pending={pending}
                place={placeWithoutCall(event.location) || (link.service ?? '')}
            >
                {isNow && <Badge className="bg-(--app-current-color-soft) text-(--app-current-color)">Now</Badge>}
                {live && (
                    <span className="flex max-w-full min-w-0 items-center gap-2 text-muted-foreground">
                        <Faces people={live.people} size="sm" />
                        <span className="truncate">{whatGoesOn(live)}</span>
                    </span>
                )}
            </ScheduleEvent>
            <Button size="sm" variant={isNow || live ? 'default' : 'outline'} asChild>
                <a href={link.href} aria-label={`Join ${event.title || '(No title)'}`} {...elsewhere}>
                    <Video />
                    Join
                </a>
            </Button>
        </li>
    );
}

function whatGoesOn({ people, alreadyIn }: LiveCall): string {
    if (people.length > 0) return whoIsThere(people);
    return alreadyIn ? 'You are in this call' : 'This call has started';
}
