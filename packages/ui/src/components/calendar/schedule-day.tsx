// One day of a schedule: its date at the left, today's in a filled circle, and beside that a list of its events, each with
// a dot in its calendar's color, its time, its title and its place. Calendar's schedule and the list of meetings on Meet's
// start page are made of these. Each wraps the events in rows of its own, such as a button or a line with Join.

import { formatEventHours, toLocalDateString } from '@workspace/lib/calendar';
import { softMark } from '@workspace/lib/constants/colors';
import { dateFormatter, formatMonth } from '@workspace/lib/date';
import type { CalendarEvent } from '@workspace/lib/types/calendar';
import { useNow } from '@workspace/ui/hooks/use-now';
import { cn } from '@workspace/ui/lib/utils';
import type { ReactNode } from 'react';

export function ScheduleDay({ day, children }: { day: Date; children: ReactNode }) {
    const isToday = toLocalDateString(day) === toLocalDateString(useNow());
    return (
        <section className="app-gutter-x flex gap-4 border-b py-2">
            <h3 className="eigen-section-label flex w-28 shrink-0 items-center gap-2 self-start">
                <span
                    className={cn(
                        'flex h-8 w-8 items-center justify-center rounded-full text-lg text-foreground',
                        isToday && 'bg-(--app-current-color) text-background',
                    )}
                >
                    {day.getDate()}
                </span>
                {`${formatMonth(day, 'short')}, ${dateFormatter({ weekday: 'short' }).format(day)}`}
            </h3>
            <ul className="@container min-w-0 flex-1">{children}</ul>
        </section>
    );
}

type ScheduleEventProps = {
    event: Pick<CalendarEvent, 'title' | 'startTime' | 'endTime' | 'allDay'>;
    color: string;
    pending: boolean;
    place: string;
    // More about the event, after its place.
    children?: ReactNode;
};

// It fills a flex row. Where that is narrow, as on a phone, the title gets a line of its own.
export function ScheduleEvent({ event, color, pending, place, children }: ScheduleEventProps) {
    const title = event.title || '(No title)';
    return (
        <>
            <EventDot color={color} pending={pending} className="h-2.5 w-2.5" />
            <div className="flex min-w-0 flex-1 items-center gap-x-3 text-sm @max-xs:flex-col @max-xs:items-start">
                <span className="w-28 shrink-0 text-muted-foreground tabular-nums">{formatEventHours(event)}</span>
                <span className="max-w-full truncate font-medium" title={title}>
                    {title}
                </span>
                {place && <span className="max-w-full truncate text-muted-foreground">{place}</span>}
                {children}
            </div>
        </>
    );
}

// A pending invitation is a ring, not yet a filled dot.
export function EventDot({ color, pending, className }: { color: string; pending: boolean; className: string }) {
    return (
        <span
            className={cn('shrink-0 rounded-full', pending ? 'ring-1 ring-current' : 'bg-current', className)}
            style={{ color: softMark(color) }}
        />
    );
}
