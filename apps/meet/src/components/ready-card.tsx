// The card a new meeting opens with, for a colleague who is still the only one who came: the link to send, who can
// join with it, and a document to share.

import { callUrl } from '@workspace/lib/call';
import type { MeetingAccess, MeetingRef } from '@workspace/lib/types/call';
import { MEETING_ACCESS_HINTS } from '@workspace/lib/types/call';
import { Button } from '@workspace/ui/components/button';
import { CopyInput } from '@workspace/ui/components/copy-input';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { FileText, X } from 'lucide-react';

type ReadyCardProps = { meeting: MeetingRef; access: MeetingAccess; onShareDocument: () => void; onClose: () => void };

export function ReadyCard({ meeting, access, onShareDocument, onClose }: ReadyCardProps) {
    return (
        <section
            aria-label="Your meeting is ready"
            className="absolute bottom-4 left-4 w-80 space-y-3 rounded-xl border bg-background p-4 shadow-xl"
        >
            <div className="flex items-center justify-between">
                <h2 className="eigen-title">Your meeting is ready</h2>
                <TooltipButton icon={X} tooltipText="Close" onClick={onClose} />
            </div>
            <p className="text-sm text-muted-foreground">
                Send this link. {MEETING_ACCESS_HINTS[access]}.{access !== 'open' && ' Others ask first.'}
            </p>
            <CopyInput value={callUrl(meeting)} successMessage="Link copied" />
            <Button variant="outline" onClick={onShareDocument}>
                <FileText />
                Share a document
            </Button>
        </section>
    );
}
