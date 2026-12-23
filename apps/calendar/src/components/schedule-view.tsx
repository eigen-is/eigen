// The Calendar app's schedule: a list of the days in view that have events, each under a heading with its date, and
// each event a row with a dot in its calendar's color, its time, its title and its place. A click on a row asks the
// route to open the event's detail, as a chip in the month grid does; the route picks the days, fetches the events and
// names the one it has open.

import { dayEvents, useMyCalendarPerson } from '@workspace/lib/calendar';
import { placeWithoutCall } from '@workspace/lib/call';
import { softMark } from '@workspace/lib/constants/colors';
import type { CalendarEventOccurrence, CalendarItem, SharedCalendar } from '@workspace/lib/types/calendar';
import { ScheduleDay, ScheduleEvent } from '@workspace/ui/components/calendar';
import { EmptyState } from '@workspace/ui/components/layout/app';
import { cn } from '@workspace/ui/lib/utils';
import { eventState, eventSurfaceClasses, occurrenceKey } from './calendar-utils';
import type { EventSurfaceProps } from './event-chip';
import { openRing } from './event-chip';

type ScheduleViewProps = {
    days: readonly Date[];
    events: readonly CalendarEventOccurrence[];
    calendars: readonly CalendarItem[];
    sharedCalendars: readonly SharedCalendar[];
    onEventClick: EventSurfaceProps['onClick'];
    openKey: string | undefined;
};

export function ScheduleView({ days, events, calendars, sharedCalendars, onEventClick, openKey }: ScheduleViewProps) {
    const me = useMyCalendarPerson();

    const scheduled = days
        .map((day) => ({ day, events: dayEvents(events, day) }))
        .filter((entry) => entry.events.length > 0);

    if (scheduled.length === 0) return <EmptyState message="Nothing planned" />;
    return (
        <div className="h-full overflow-auto">
            {scheduled.map(({ day, events: listed }) => (
                <ScheduleDay key={day.getTime()} day={day}>
                    {listed.map((event, idx) => {
                        const state = eventState(event, calendars, sharedCalendars, me);
                        const key = occurrenceKey(event);
                        return (
                            <li key={`${event.id}-${event.occurrenceDate}-${idx}`}>
                                <button
                                    type="button"
                                    className={cn(
                                        'flex w-full items-center gap-3 px-2 py-1.5 text-left',
                                        eventSurfaceClasses('dot', state),
                                        openRing(key, openKey),
                                    )}
                                    style={{ '--surface-indicator': softMark(state.color) }}
                                    data-focus-key={key}
                                    onClick={(e) => onEventClick(event, e)}
                                >
                                    <ScheduleEvent
                                        event={event}
                                        color={state.color}
                                        pending={state.inviteStatus === 'pending'}
                                        place={placeWithoutCall(event.location)}
                                    />
                                </button>
                            </li>
                        );
                    })}
                </ScheduleDay>
            ))}
        </div>
    );
}
