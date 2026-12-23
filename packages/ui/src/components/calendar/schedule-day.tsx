// One day of a schedule: its date at the left, today's in a filled circle, and a list of what happens on it beside that.
// Calendar's schedule and the list of meetings on Meet's start page stack these, and each draws its own rows.

import { toLocalDateString } from '@workspace/lib/calendar';
import { dateFormatter, formatMonth } from '@workspace/lib/date';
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
            <ul className="min-w-0 flex-1">{children}</ul>
        </section>
    );
}
