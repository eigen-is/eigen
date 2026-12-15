// The quick look for a saved email, whether a .eml file in Drive or a message attached to a mail: its
// headers, body and the names of the parts it carries. The preview overlay mounts it for either kind;
// oversize messages show a note instead of being parsed.

import { EML_MAX_BYTES } from '@workspace/lib/constants/mail';
import { useEmlPreview } from '@workspace/lib/drive';
import { useMailEmlPreview } from '@workspace/lib/mail';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { MailPartRef } from '@workspace/lib/types/file-subject';
import { mailAttachmentName } from '@workspace/lib/types/mail';
import type { EmlPreview } from '@workspace/lib/types/preview';
import { AttachmentStrip } from '../attachment/attachment-strip';
import { SimpleAttachmentChip } from '../attachment/simple-attachment-chip';
import { MessageView } from '../mail/message-view';
import type { PreviewStatus } from './preview-pane';
import { PREVIEW_BODY_CLASS, PreviewCounts, PreviewPane } from './preview-pane';

export function EmlPreviewContent({ path }: { path: DrivePath }) {
    const { data, status } = useEmlPreview(path.ownerId, path.mountId, path.id, path.updatedAt, path.size);
    return <EmlMessage data={data} status={status} oversize={path.size > EML_MAX_BYTES} />;
}

export function MailEmlPreviewContent({ part, size }: { part: MailPartRef; size: number }) {
    const oversize = size > EML_MAX_BYTES;
    const { data, status } = useMailEmlPreview(part.ownerId, part.messageId, part.index, !oversize);
    return <EmlMessage data={data} status={status} oversize={oversize} ownerId={part.ownerId} />;
}

function EmlMessage({
    data,
    status,
    oversize,
    ownerId,
}: {
    data: EmlPreview | undefined;
    status: PreviewStatus;
    oversize: boolean;
    // The mail account that holds the message, which a file in Drive has none of.
    ownerId?: string;
}) {
    return (
        <PreviewPane oversize={oversize} maxBytes={EML_MAX_BYTES} status={status}>
            {data && (
                <div className={PREVIEW_BODY_CLASS}>
                    <MessageView
                        ownerId={ownerId}
                        subject={data.subject}
                        from={data.from}
                        to={data.to}
                        cc={data.cc}
                        date={data.date}
                        html={data.html}
                        text={data.text}
                        htmlOmitted={data.htmlOmitted}
                        attachments={<PreviewAttachments data={data} />}
                    />
                </div>
            )}
        </PreviewPane>
    );
}

// The parts are only named: the payload carries no bytes to download or preview.
function PreviewAttachments({ data }: { data: EmlPreview }) {
    if (data.attachments.length === 0) return null;

    return (
        <div className="flex flex-col gap-2 mb-4">
            <AttachmentStrip>
                {data.attachments.map((att, index) => (
                    <SimpleAttachmentChip
                        key={`${index}-${att.filename ?? ''}`}
                        filename={mailAttachmentName(att, index)}
                        mimeType={att.contentType}
                    />
                ))}
            </AttachmentStrip>
            <PreviewCounts remaining={data.remainingAttachments} dropped={0} noun="attachment" />
        </div>
    );
}
