// The files staged on a mail being written, uploads and Drive picks alike, each chip with a remove
// button, and a line while more are on their way. The compose window renders it above the editor.

import type { AttachmentReference } from '@workspace/lib/types/drive-reference';
import type { AttachmentMeta } from '@workspace/lib/types/mail';
import { AttachmentStrip, ReferenceAttachmentChip, SimpleAttachmentChip } from '@workspace/ui/components/attachment';
import { EigenLoader } from '@workspace/ui/components/braket/eigen-loader';

type DraftAttachmentsProps = {
    attachments: AttachmentMeta[];
    driveReferences: AttachmentReference[];
    isAttaching: boolean;
    isSending: boolean;
    onRemove: (index: number) => void;
    onRemoveReference: (id: string) => void;
};

export function DraftAttachments({
    attachments,
    driveReferences,
    isAttaching,
    isSending,
    onRemove,
    onRemoveReference,
}: DraftAttachmentsProps) {
    if (attachments.length === 0 && driveReferences.length === 0 && !isAttaching) return null;
    return (
        <AttachmentStrip className="app-gutter-x pb-2" inert={isSending}>
            {attachments.map((att, i) => (
                <SimpleAttachmentChip
                    key={att.key}
                    filename={att.filename}
                    mimeType={att.contentType}
                    onRemove={() => onRemove(i)}
                />
            ))}
            {driveReferences.map((ref) => (
                <ReferenceAttachmentChip key={ref.id} reference={ref} onRemove={() => onRemoveReference(ref.id)} />
            ))}
            {isAttaching && (
                <div role="status" className="flex min-h-10 items-center gap-1.5 text-xs text-muted-foreground">
                    <EigenLoader />
                    Attaching...
                </div>
            )}
        </AttachmentStrip>
    );
}
