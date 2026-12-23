// The card a new meeting opens with, while its maker is still alone in it: the link to send, and a document to share.

import { callUrl } from '@workspace/lib/call';
import { copyToClipboard } from '@workspace/lib/clipboard';
import type { MeetingRef } from '@workspace/lib/types/call';
import { Button } from '@workspace/ui/components/button';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { Copy, FileText, X } from 'lucide-react';

type ReadyCardProps = { meeting: MeetingRef; onShareDocument: () => void; onClose: () => void };

export function ReadyCard({ meeting, onShareDocument, onClose }: ReadyCardProps) {
    const url = callUrl(meeting);
    return (
        <section
            aria-label="Your meeting is ready"
            className="absolute bottom-4 left-4 z-20 w-80 space-y-3 rounded-xl border bg-background p-4 shadow-xl"
        >
            <div className="flex items-center justify-between">
                <h2 className="font-medium">Your meeting is ready</h2>
                <TooltipButton icon={X} tooltipText="Close" onClick={onClose} />
            </div>
            <p className="text-sm text-muted-foreground">Send this link. Colleagues walk in, others ask first.</p>
            <div className="flex items-center gap-1 rounded-md bg-muted pl-3">
                <span className="min-w-0 flex-1 truncate text-sm">{url.replace(/^https?:\/\//, '')}</span>
                <TooltipButton
                    icon={Copy}
                    tooltipText="Copy link"
                    onClick={() => copyToClipboard(url, 'Link copied')}
                />
            </div>
            <Button variant="outline" onClick={onShareDocument}>
                <FileText />
                Share a document
            </Button>
        </section>
    );
}
