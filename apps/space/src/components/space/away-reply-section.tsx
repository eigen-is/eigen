// The Away reply section of Space's Mail settings: how the reply stands, off, on until its last day, starting later or
// ended, and an Edit button that opens the dialog where it is turned on, dated and written. Mail sends the reply from
// the server as mail arrives; this only stores it.

import { addDays } from '@workspace/lib/calendar/calendar-utils';
import { formatDayMonth } from '@workspace/lib/date';
import { useSpaceSettings } from '@workspace/lib/space';
import type { AwayReply } from '@workspace/lib/types/settings';
import { Button } from '@workspace/ui/components/button';
import { ErrorState, LoadingState, SettingsSection } from '@workspace/ui/components/layout/app';
import { useState } from 'react';
import { AwayReplyDialog } from './away-reply-dialog';

export function AwayReplySection() {
    const { data, isError } = useSpaceSettings();
    const [open, setOpen] = useState(false);

    if (!data) return isError ? <ErrorState message="Failed to load your away reply." /> : <LoadingState />;

    const reply = data.email?.awayReply;
    return (
        <SettingsSection
            title="Away reply"
            description={statusOf(reply, Date.now())}
            action={
                <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
                    Edit
                </Button>
            }
        >
            <AwayReplyDialog open={open} onOpenChange={setOpen} reply={reply} />
        </SettingsSection>
    );
}

function statusOf(reply: AwayReply | undefined, now: number): string {
    if (!reply?.on) return 'Off';
    const { start, end } = reply;
    // The end is the midnight after the last day.
    const lastDay = end == null ? null : formatDayMonth(addDays(new Date(end), -1), { weekday: 'short' });
    if (end != null && end <= now) return `Ended on ${lastDay}`;
    if (start != null && start > now) return `Starts on ${formatDayMonth(new Date(start), { weekday: 'short' })}`;
    return lastDay ? `On until ${lastDay}` : 'On';
}
