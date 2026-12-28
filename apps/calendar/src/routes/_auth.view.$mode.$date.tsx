// The calendar's main page: the signed-in user's own and shared events over the days one view shows, such as a week
// or a month. The URL names the view's mode and its focused local day, so switching mode keeps the day, and an
// unknown mode or day is the not-found page. A click on an event opens its detail column, which `?eventId=` and, for
// an occurrence of a series, `?occurrence=` name; on a phone it covers the grid. A click on the open event edits it. A
// click on empty time opens New event there, or only closes an open event, and a drawn range opens it either way.
// When the user's own calendars fail to load the page says why. When only shared ones do, a line above the grid names
// them.

import { createFileRoute, notFound } from '@tanstack/react-router';
import {
    isCalendarViewMode,
    isFreeBusyEvent,
    isSeriesOccurrence,
    parseDayKey,
    useAllSharedCalendarEvents,
    useCalendars,
    useEvents,
    useSharedCalendarLabel,
    useSharedCalendars,
    viewDays,
    viewRange,
} from '@workspace/lib/calendar';
import type { CalendarEventOccurrence } from '@workspace/lib/types/calendar';
import { Alert, AlertDescription } from '@workspace/ui/components/alert';
import {
    Column,
    ColumnLayout,
    DetailColumn,
    EmptyState,
    LoadErrorState,
    LoadingState,
    PhoneDetail,
    useLayout,
} from '@workspace/ui/components/layout/app';
import { useDetailHistory } from '@workspace/ui/hooks/use-detail-history';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarToolbar } from '../components/calendar-toolbar';
import { occurrenceKey } from '../components/calendar-utils';
import type { NewEventTimes } from '../components/create-event-dialog';
import { CreateEventDialog } from '../components/create-event-dialog';
import type { EventDetailHandle } from '../components/event-detail';
import { EventDetail } from '../components/event-detail';
import type { EventKey } from '../components/hooks/use-event-detail-state';
import { eventKey, useEventDetailState } from '../components/hooks/use-event-detail-state';
import { MonthView } from '../components/month-view';
import { ScheduleView } from '../components/schedule-view';
import { TimeGrid } from '../components/time-grid';

export const Route = createFileRoute('/_auth/view/$mode/$date')({
    beforeLoad: ({ params }) => {
        const focus = parseDayKey(params.date);
        if (!focus || !isCalendarViewMode(params.mode)) throw notFound();
        return { mode: params.mode, focus };
    },
    component: CalendarView,
    validateSearch: (search: Record<string, unknown>): { eventId?: string; occurrence?: string } => ({
        eventId: typeof search.eventId === 'string' ? search.eventId : undefined,
        occurrence: typeof search.occurrence === 'string' ? search.occurrence : undefined,
    }),
});

function CalendarView() {
    const { user, mode, focus } = Route.useRouteContext();
    const { eventId, occurrence } = Route.useSearch();
    const navigate = Route.useNavigate();
    const { isMobile } = useLayout();
    const ownerId = user.id;

    // What New event opens at while it is open: a clicked day, a picked range, or neither for the next quarter hour.
    const [creating, setCreating] = useState<{ date?: Date; times?: NewEventTimes } | null>(null);

    const {
        data: calendars = [],
        isLoading: calendarsLoading,
        isLoadingError: calendarsFailed,
        error: calendarsError,
    } = useCalendars(ownerId);
    const {
        data: sharedCalendars = [],
        isLoading: sharedLoading,
        isLoadingError: sharedFailed,
    } = useSharedCalendars(ownerId);

    const days = useMemo(() => viewDays(mode, focus), [mode, focus]);
    const { from, to } = viewRange(mode, focus);
    const {
        data: ownEvents = [],
        isLoading,
        isLoadingError: eventsFailed,
        error: eventsError,
    } = useEvents(ownerId, from, to);
    const {
        data: sharedEvents,
        isLoading: sharedEventsLoading,
        failed: failedShared,
    } = useAllSharedCalendarEvents(sharedCalendars, from, to);
    const ownError = (calendarsFailed && calendarsError) || (eventsFailed && eventsError) || null;
    const sharedLabel = useSharedCalendarLabel(failedShared);
    const notLoaded = sharedFailed ? 'the calendars shared with you' : failedShared.map(sharedLabel).join(', ');

    const allEvents = useMemo(() => {
        const visibleCalendarIds = new Set(calendars.filter((c) => c.visible).map((c) => c.id));
        return [...ownEvents.filter((e) => visibleCalendarIds.has(e.calendarId)), ...sharedEvents];
    }, [calendars, ownEvents, sharedEvents]);

    const listsLoading = isLoading || calendarsLoading || sharedLoading || sharedEventsLoading;

    const openEvent = eventId ? { eventId, occurrence } : undefined;
    const detailHistory = useDetailHistory<EventKey>(openEvent !== undefined, (next, { replace, state }) =>
        navigate({
            search: (prev) => ({ ...prev, eventId: next?.eventId, occurrence: next?.occurrence }),
            replace,
            state,
        }),
    );
    const detailState = useEventDetailState({
        events: allEvents,
        calendars,
        sharedCalendars,
        open: openEvent,
        focus,
        onFollow: (next) => (next ? detailHistory.open(next) : detailHistory.close()),
    });
    const shown = detailState.event;
    const openKey = shown ? occurrenceKey(shown) : undefined;
    const detailRef = useRef<EventDetailHandle>(null);
    const handleEventClick = (event: CalendarEventOccurrence, e: React.MouseEvent) => {
        e.stopPropagation();
        if (isFreeBusyEvent(event)) return;
        if (occurrenceKey(event) === openKey) detailRef.current?.edit();
        else detailHistory.open(eventKey(event));
    };

    // A link, such as an invitation's, names a series without a date, so the URL takes the date of the occurrence it
    // opened.
    const keylessDate =
        openEvent && !openEvent.occurrence && shown && isSeriesOccurrence(shown) && shown.occurrenceDate;
    useEffect(() => {
        if (keylessDate)
            void navigate({ search: (prev) => ({ ...prev, occurrence: keylessDate }), replace: true, state: true });
    }, [keylessDate, navigate]);

    // While an event is open the grid is its list: a click on it closes the event, and a drawn range still creates.
    const pickNew = (picked: { date?: Date; times?: NewEventTimes }, drawn: boolean) => {
        if (openEvent) detailHistory.close();
        if (!openEvent || drawn) setCreating(picked);
    };

    const detail =
        !openEvent || (ownError && !shown) ? null : shown ? (
            <EventDetail
                key={`${openEvent.eventId}@${openEvent.occurrence ?? ''}`}
                ref={detailRef}
                {...detailState}
                event={shown}
                onClose={detailHistory.close}
            />
        ) : (
            <DetailColumn width="detail" onClose={detailHistory.close}>
                {listsLoading ? (
                    <LoadingState />
                ) : (
                    <EmptyState
                        message={notLoaded ? `Could not load ${notLoaded}.` : "This event isn't in this view"}
                    />
                )}
            </DetailColumn>
        );

    return (
        <ColumnLayout>
            <PhoneDetail detail={detail}>
                <Column
                    id="calendar-main"
                    width="flex"
                    onBack="sidebar"
                    toolbar={<CalendarToolbar mode={mode} focus={focus} onCreateEvent={() => setCreating({})} />}
                >
                    {ownError ? (
                        <LoadErrorState what="your calendar" error={ownError} />
                    ) : isLoading ? (
                        <LoadingState />
                    ) : (
                        <div className="flex h-full flex-col">
                            {notLoaded && (
                                <Alert variant="warning" className="shrink-0 rounded-none border-x-0 border-t-0">
                                    <AlertDescription>Could not load {notLoaded}</AlertDescription>
                                </Alert>
                            )}
                            <div className="min-h-0 flex-1">
                                {mode === 'month' ? (
                                    <MonthView
                                        focus={focus}
                                        events={allEvents}
                                        calendars={calendars}
                                        sharedCalendars={sharedCalendars}
                                        onDayClick={(date) => pickNew({ date }, false)}
                                        onEventClick={handleEventClick}
                                        openKey={openKey}
                                        onSaved={detailState.onSaved}
                                    />
                                ) : mode === 'schedule' ? (
                                    <ScheduleView
                                        days={days}
                                        events={allEvents}
                                        calendars={calendars}
                                        sharedCalendars={sharedCalendars}
                                        onEventClick={handleEventClick}
                                        openKey={openKey}
                                    />
                                ) : (
                                    <TimeGrid
                                        days={days}
                                        events={allEvents}
                                        calendars={calendars}
                                        sharedCalendars={sharedCalendars}
                                        onEventClick={handleEventClick}
                                        openKey={openKey}
                                        onSaved={detailState.onSaved}
                                        onCreateEvent={(times, drawn) => pickNew({ times }, drawn)}
                                    />
                                )}
                            </div>
                        </div>
                    )}

                    <CreateEventDialog
                        open={creating !== null}
                        onOpenChange={(open) => {
                            if (!open) setCreating(null);
                        }}
                        defaultDate={creating?.date}
                        initial={creating?.times}
                    />
                </Column>
            </PhoneDetail>
            {!isMobile && detail}
        </ColumnLayout>
    );
}
