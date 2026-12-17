// The Away reply section of Space's Mail settings: what the reply does, or how it stands once it is on, and an Edit
// button that opens the dialog where it is turned on, dated and written. The server sends the reply as mail arrives;
// this only stores it.

import { awayReplySentence } from '@workspace/lib/mail';
import { useSpaceSettings } from '@workspace/lib/space';
import { Button } from '@workspace/ui/components/button';
import { ErrorState, LoadingState, SettingsSection } from '@workspace/ui/components/layout/app';
import { useNow } from '@workspace/ui/hooks/use-now';
import { useState } from 'react';
import { AwayReplyDialog } from './away-reply-dialog';

export function AwayReplySection() {
    const { data, isError } = useSpaceSettings();
    const [open, setOpen] = useState(false);
    const now = useNow();

    if (!data) return isError ? <ErrorState message="Failed to load your away reply." /> : <LoadingState />;

    const reply = data.email?.awayReply;
    return (
        <SettingsSection
            title="Away reply"
            description={
                awayReplySentence(reply, now.getTime()) ??
                "Off. Turn it on to tell people who write to you that you're away."
            }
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
