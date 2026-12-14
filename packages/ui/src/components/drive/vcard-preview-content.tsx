// The quick look for a contact file, whether a .vcf in Drive or one attached to a mail: a card per contact, and a count
// of the ones it doesn't show. The preview overlay mounts it for either kind; an oversize file shows a note instead.

import { VCARD_MAX_BYTES } from '@workspace/lib/constants/contact';
import { useVCardPreview } from '@workspace/lib/drive';
import { useMailVCardPreview } from '@workspace/lib/mail';
import { previewCountLines } from '@workspace/lib/transfer';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { MailPartRef } from '@workspace/lib/types/file-subject';
import type { VCardPreview } from '@workspace/lib/types/preview';
import { cn } from '../../lib/utils';
import { EmptyState } from '../layout/app/empty-state';
import { ContactDetailCard } from '../user/contact-detail-card';
import type { PreviewStatus } from './preview-pane';
import { PREVIEW_BODY_CLASS, PreviewCounts, PreviewPane } from './preview-pane';

// The served cards, whichever route served them. Drive and mail each have their own component, so exactly
// one query hook runs per render and the overlay picks by the subject it holds.
export function VCardPreviewContent({ path }: { path: DrivePath }) {
    const { data, status } = useVCardPreview(path.ownerId, path.mountId, path.id, path.updatedAt, path.size);
    return <VCardCards data={data} status={status} oversize={path.size > VCARD_MAX_BYTES} />;
}

export function MailVCardPreviewContent({ part, size }: { part: MailPartRef; size: number }) {
    const oversize = size > VCARD_MAX_BYTES;
    const { data, status } = useMailVCardPreview(part.ownerId, part.messageId, part.index, !oversize);
    return <VCardCards data={data} status={status} oversize={oversize} mailOwnerId={part.ownerId} />;
}

// Both routes serve one shape, so one renderer reads it.
function VCardCards({
    data,
    status,
    oversize,
    mailOwnerId,
}: {
    data: VCardPreview | undefined;
    status: PreviewStatus;
    oversize: boolean;
    // The mail account that holds the message, which a file in Drive has none of.
    mailOwnerId?: string;
}) {
    // The cards the file holds that this preview shows no card for — the unreadable ones get their own line.
    const remaining = data ? data.total - data.dropped - data.cards.length : 0;

    return (
        <PreviewPane oversize={oversize} maxBytes={VCARD_MAX_BYTES} status={status}>
            {data &&
                (data.cards.length === 0 ? (
                    <EmptyState
                        message="No contacts in this file"
                        hint={previewCountLines(remaining, data.dropped, 'contact').join(' · ') || undefined}
                    />
                ) : (
                    <div className={cn('max-w-3xl mx-auto flex flex-col gap-8', PREVIEW_BODY_CLASS)}>
                        {data.cards.map(({ contact, categories }, index) => (
                            <ContactDetailCard
                                key={index}
                                contact={contact}
                                labels={categories.map((name) => ({ name }))}
                                mailOwnerId={mailOwnerId}
                                className="border-b pb-8 last:border-b-0 last:pb-0"
                            />
                        ))}
                        <PreviewCounts remaining={remaining} dropped={data.dropped} noun="contact" />
                    </div>
                ))}
        </PreviewPane>
    );
}
