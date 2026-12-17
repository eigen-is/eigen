// The line above the list of the user's own mailbox while their away reply is on, so one without a last day is not
// forgotten. It says until when the reply runs, or from when, and links to Space, where it is changed. It turns nothing
// off itself: a stray click would end the reply unseen, and turning it on again answers everybody a second time.

import { getSpaceAwayReplyUrl } from '@workspace/lib/api';
import { awayReplySentence } from '@workspace/lib/mail';
import type { AwayReply } from '@workspace/lib/types/settings';
import { MailNotice } from '@workspace/ui/components/mail';
import { useNow } from '@workspace/ui/hooks/use-now';

export function AwayReplyNotice({ reply }: { reply: AwayReply }) {
    const now = useNow();
    return (
        <MailNotice
            text={awayReplySentence(reply, now.getTime()) ?? ''}
            action="Change"
            href={getSpaceAwayReplyUrl()}
        />
    );
}
