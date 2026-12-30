// The dialog that adds a card, to a document as a comment or to a board's column: the card form, whose title and
// button both read `submitLabel`, such as "Add comment" in Docs or "Add card" on a board. It is as wide as the dialog
// an existing card opens into, so a card looks the same being made as being read. The host saves the card; the dialog
// closes once that resolves, or stays open with what was typed when it resolves false, and every close waits while it
// runs. Esc, the X and a click outside ask "Discard changes?" once the form changed; Cancel drops it.

import type { AttachmentDraft } from '@workspace/lib/types/chat';
import type { CardFormPatch } from '@workspace/lib/types/comments';
import type { EffectiveMember } from '@workspace/lib/types/drive-access';
import type { Reference } from '@workspace/lib/types/owner';
import { useState } from 'react';
import type { DialogAction } from '../../hooks/use-dialog-pending';
import { useDialogPending } from '../../hooks/use-dialog-pending';
import { useDiscardChanges } from '../../hooks/use-discard-changes';
import { Dialog, DialogContent } from '../dialog';
import { CardForm } from './card-form';

type CardFormDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    submitLabel: string;
    initialTitle?: string;
    allowAttachments?: boolean;
    members?: readonly EffectiveMember[];
    onSave: (
        patch: CardFormPatch,
        attachments?: AttachmentDraft[],
        assignee?: Reference | null,
    ) => ReturnType<DialogAction>;
};

export function CardFormDialog({ open, onOpenChange, onSave, submitLabel, ...rest }: CardFormDialogProps) {
    const { pending, run } = useDialogPending({ open, onOpenChange });
    const [changed, setChanged] = useState(false);
    const discard = useDiscardChanges({ open, changed, pending, onDiscard: () => onOpenChange(false) });
    return (
        <>
            <Dialog open={open} onOpenChange={discard.onOpenChange}>
                <DialogContent onFocus={discard.onFocus}>
                    {open && (
                        <CardForm
                            {...rest}
                            dialogTitle={submitLabel}
                            submitLabel={submitLabel}
                            onSave={(patch, attachments, assignee) => run(() => onSave(patch, attachments, assignee))}
                            pending={pending}
                            onCancel={() => onOpenChange(false)}
                            onChangedChange={setChanged}
                        />
                    )}
                </DialogContent>
            </Dialog>
            {discard.dialog}
        </>
    );
}
