// The chip of a Drive item attached to a chat message, a card or a mail. Opening it shows the item in a new tab, a plain
// file as the selected row in Drive. It has no thumbnail, as the item may sit on a mount this page can't read.

import { getDriveShareUrl } from '@workspace/lib/api';
import { stripEigenExtension } from '@workspace/lib/types/drive';
import type { AttachmentReference } from '@workspace/lib/types/drive-reference';
import { ExternalLink } from 'lucide-react';
import { cn } from '../../lib/utils';
import { getFileIcon } from '../drive/file-presentation';
import { AttachmentChipRemoveButton, CHIP_BASE_CLASS } from './attachment-chip-shared';

type ReferenceAttachmentChipProps = {
    reference: AttachmentReference;
    // Shows an X button, for a draft's attachment.
    onRemove?: () => void;
    className?: string;
};

export function ReferenceAttachmentChip({ reference, onRemove, className }: ReferenceAttachmentChipProps) {
    const displayName = stripEigenExtension(reference.name);

    function open() {
        window.open(
            getDriveShareUrl({
                id: reference.id,
                mountId: reference.mountId,
                ownerId: reference.ownerId,
                name: reference.name,
                type: reference.driveType,
                mimeType: reference.mimeType,
            }),
            '_blank',
            'noopener,noreferrer',
        );
    }

    return (
        <div
            className={cn(CHIP_BASE_CLASS, 'hover:bg-muted/80 transition-colors cursor-pointer', className)}
            onClick={open}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
                // The remove button's own keys bubble here.
                if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
                e.preventDefault();
                open();
            }}
        >
            <div className="flex items-center gap-1.5 px-2.5 py-1.5">
                {getFileIcon(reference.mimeType, reference.driveType, reference.name, {
                    className: 'h-3 w-3 text-muted-foreground shrink-0',
                })}
                <span className="truncate max-w-[200px]">{onRemove ? displayName : `Open ${displayName}`}</span>
                {!onRemove && <ExternalLink className="h-3 w-3 text-muted-foreground shrink-0" />}
            </div>
            {onRemove && <AttachmentChipRemoveButton label={displayName} onRemove={onRemove} />}
        </div>
    );
}
