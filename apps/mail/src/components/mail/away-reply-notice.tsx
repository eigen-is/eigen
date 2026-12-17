// The tinted line above the list of the user's own mailbox while their away reply is on, so one without a last day is
// not forgotten. It says until when the reply runs, or from when, and links to Space, where it is changed. It turns
// nothing off itself: a stray click would end the reply unseen, and turning it on again answers everybody a second time.

import { getSpaceAwayReplyUrl } from '@workspace/lib/api';
import { awayReplySentence } from '@workspace/lib/mail';
import type { AwayReply } from '@workspace/lib/types/settings';
import { Button } from '@workspace/ui/components/button';
import { useNow } from '@workspace/ui/hooks/use-now';
import { Plane } from 'lucide-react';

export function AwayReplyNotice({ reply }: { reply: AwayReply }) {
    const now = useNow();
    return (
        <div className="flex items-center gap-2 rounded-md border border-(--app-current-color)/30 bg-(--app-current-color-soft) px-2 py-1 text-foreground">
            <Plane className="size-3.5 shrink-0 text-(--app-current-color)" />
            <span className="min-w-0 flex-1">{awayReplySentence(reply, now.getTime())}</span>
            <Button variant="link" size="xs" className="h-auto px-0 text-foreground" asChild>
                <a href={getSpaceAwayReplyUrl()}>Change</a>
            </Button>
        </div>
    );
}
