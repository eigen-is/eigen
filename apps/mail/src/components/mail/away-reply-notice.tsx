// The line above the list of the user's own mailbox while their away reply is on, so one without a last day is not
// forgotten. It says until when the reply runs, or from when, and turns it off without asking, since Space keeps the
// message and its days for the next time.

import { awayReplySentence } from '@workspace/lib/mail';
import { useUpdateSpaceSettings } from '@workspace/lib/space';
import type { AwayReply } from '@workspace/lib/types/settings';
import { MailNotice } from '@workspace/ui/components/mail';
import { useNow } from '@workspace/ui/hooks/use-now';

export function AwayReplyNotice({ reply }: { reply: AwayReply }) {
    const update = useUpdateSpaceSettings();
    const now = useNow();
    return (
        <MailNotice
            text={awayReplySentence(reply, now.getTime()) ?? ''}
            action="Turn off"
            onAction={() => update.mutate({ email: { awayReply: { on: false } } })}
        />
    );
}
