// The tinted line above the list of the user's own mailbox while their away reply is on, so a reply without a last day
// is not forgotten: until when it runs, or from when, and a Turn off button. Turning it off asks nothing, since Space keeps
// the message and its days for the next time.

import { addDays } from '@workspace/lib/calendar/calendar-utils';
import { formatDayMonth } from '@workspace/lib/date';
import { useUpdateSpaceSettings } from '@workspace/lib/space';
import type { AwayReply } from '@workspace/lib/types/settings';
import { Button } from '@workspace/ui/components/button';
import { Plane } from 'lucide-react';

export function AwayReplyBar({ reply }: { reply: AwayReply }) {
    const update = useUpdateSpaceSettings();
    const { start, end } = reply;
    const day = (date: Date) => formatDayMonth(date, { weekday: 'short' });
    // The end is the midnight after the last day.
    const status =
        start != null && start > Date.now()
            ? `starts on ${day(new Date(start))}`
            : end == null
              ? 'is on'
              : `is on until ${day(addDays(new Date(end), -1))}`;
    return (
        <div className="flex items-center gap-2 rounded-md border border-(--app-current-color)/30 bg-(--app-current-color)/8 py-0.5 pr-0.5 pl-2 text-foreground">
            <Plane className="size-3.5 shrink-0 text-(--app-current-color)" />
            <span className="min-w-0 flex-1 truncate">Your away reply {status}.</span>
            <Button variant="outline" size="xs" onClick={() => update.mutate({ email: { awayReply: { on: false } } })}>
                Turn off
            </Button>
        </div>
    );
}
