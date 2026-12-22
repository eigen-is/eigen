// The document somebody shares in the call, open in a frame as the real editor. The editor sees by the frame's name
// that it is in a call and leaves its top bar out. Someone without access gets the editor's own request screen there;
// a visitor, whom that screen would send to a login inside the frame, is told here instead.

import { getDriveItemUrl } from '@workspace/lib/api';
import { useAuth } from '@workspace/lib/auth';
import { CALL_FRAME_NAME } from '@workspace/lib/call';
import type { ShownDocument } from '@workspace/lib/types/call';
import { EmptyState } from '@workspace/ui/components/layout/app';
import { cn } from '@workspace/ui/lib/utils';

type SharedDocumentProps = { shown: ShownDocument; hidden: boolean };

export function SharedDocument({ shown, hidden }: SharedDocumentProps) {
    const { user } = useAuth();
    const { ownerId, mountId, pathId, type, name = '' } = shown;
    if (!user) {
        return hidden ? null : <EmptyState message="A document is shared here." hint="Sign in to Eigen to see it." />;
    }
    return (
        <iframe
            key={pathId}
            name={CALL_FRAME_NAME}
            title={name || 'Shared document'}
            src={getDriveItemUrl({ ownerId, mountId, id: pathId, type, name, mimeType: '' })}
            // Present fills the frame by itself. The whole screen would hide the call's buttons.
            allow="fullscreen 'none'"
            // Hidden, not taken away, so what is typed and can still be undone stays.
            className={cn('min-w-0 flex-1 border-0', hidden && 'hidden')}
        />
    );
}
