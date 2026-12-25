// The dialog that makes a mail folder or edits one: its own name, and deleting it after a confirmation that says its
// mail goes to Trash. Places such as the sidebar's Folders section and Move to folder's New folder open it. A name the
// server refuses, such as one that exists, shows under the field. A tab on the folder, or on one inside it, follows a
// rename to the new name and goes to the Inbox on a delete.

import { useNavigate, useParams } from '@tanstack/react-router';
import {
    canonicalMailbox,
    isInFolder,
    MAILBOX_INBOX,
    MAILBOX_NAME_MAX_LENGTH,
    mailboxDisplayName,
    mailboxHasChildren,
    mailboxRouteSegment,
} from '@workspace/lib/constants/mailboxes';
import {
    isMailboxNameRefusal,
    useCreateMailbox,
    useDeleteMailbox,
    useMailAccount,
    useRenameMailbox,
} from '@workspace/lib/mail';
import type { MaildirMailbox } from '@workspace/lib/types/mail';
import { mailboxNameProblem } from '@workspace/lib/validation';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar/tooltip-button';
import { TextField } from '@workspace/ui/components/text-field';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';

type FolderDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    // The folder to edit, or null to make a new one.
    folder: MaildirMailbox | null;
    onCreated?: (folder: MaildirMailbox) => void;
};

export function FolderDialog({ open, onOpenChange, folder, onCreated }: FolderDialogProps) {
    const [showDeleteConfirmation, setShowDeleteConfirmation] = useState(false);
    const deleteMailbox = useDeleteMailbox();
    const { ownerId } = useMailAccount();
    const { mailbox: shown } = useParams({ strict: false });
    const navigate = useNavigate();
    // The mailbox on screen as a dot path, and whether it is the edited folder or one inside it.
    const on = shown === undefined ? '' : canonicalMailbox(shown);
    const showsFolder = !!folder && isInFolder(on, folder.path);
    const show = (mailbox: string) =>
        navigate({
            to: '/$ownerId/$mailbox',
            params: { ownerId, mailbox: mailboxRouteSegment(mailbox) },
            search: true,
            replace: true,
        });

    return (
        <>
            <FormDialog open={open} onOpenChange={onOpenChange} title={folder ? 'Edit folder' : 'New folder'}>
                <FolderForm
                    folder={folder}
                    onCreated={onCreated}
                    onRenamed={async (renamed) => {
                        if (folder && showsFolder) await show(renamed.path + on.slice(folder.path.length));
                    }}
                    onDelete={() => setShowDeleteConfirmation(true)}
                />
            </FormDialog>

            {/* Stacked on the open form, so a canceled delete leaves its edits in place. */}
            {folder && (
                <ConfirmDialog
                    open={showDeleteConfirmation}
                    onOpenChange={setShowDeleteConfirmation}
                    title="Delete folder"
                    description={
                        <>
                            Delete <strong>{mailboxDisplayName(folder.path)}</strong>?{' '}
                            {mailboxHasChildren(folder.flags)
                                ? 'Its mail and the mail of its subfolders move to Trash.'
                                : 'Its mail moves to Trash.'}{' '}
                            This cannot be undone.
                        </>
                    }
                    // A large folder takes minutes, so the dialog doesn't wait: the sidebar hides the folder meanwhile.
                    onConfirm={() => {
                        onOpenChange(false);
                        if (showsFolder) show(MAILBOX_INBOX);
                        deleteMailbox.mutate({ mailbox: folder.path });
                    }}
                    confirmText="Delete"
                    destructive
                />
            )}
        </>
    );
}

function FolderForm({
    folder,
    onCreated,
    onRenamed,
    onDelete,
}: {
    folder: MaildirMailbox | null;
    onCreated?: (folder: MaildirMailbox) => void;
    onRenamed: (renamed: MaildirMailbox) => Promise<void>;
    onDelete: () => void;
}) {
    // Only the folder's own name is edited; a rename keeps its parent.
    const [initial] = useState(() =>
        folder ? mailboxDisplayName(folder.path.slice(folder.path.lastIndexOf('.') + 1)) : '',
    );
    const [name, setName] = useState(initial);
    const create = useCreateMailbox();
    const rename = useRenameMailbox();
    const save = folder ? rename : create;
    const typed = name.trim().normalize('NFC');
    // A mail app can give a folder a name Eigen refuses, such as Spam, and Save without a change still has to close.
    const unchanged = !!folder && name.trim() === initial;
    const problem = !unchanged && mailboxNameProblem(typed);

    return (
        <FormDialogForm
            changed={name !== initial}
            submitLabel={folder ? 'Save' : 'Create'}
            onSubmit={async () => {
                if (unchanged) return;
                if (problem) return false;
                try {
                    if (folder) await onRenamed(await rename.mutateAsync({ mailbox: folder.path, name: typed }));
                    else {
                        const created = await create.mutateAsync({ name: typed });
                        onCreated?.(created);
                    }
                } catch (error) {
                    // The hook left a refused name to the field, which shows the mutation's error.
                    if (isMailboxNameRefusal(error)) return false;
                    throw error;
                }
            }}
            footerStart={folder && <TooltipButton icon={Trash2} tooltipText="Delete folder" onClick={onDelete} />}
        >
            <TextField
                label="Folder name"
                maxLength={MAILBOX_NAME_MAX_LENGTH}
                value={name}
                onChange={(value) => {
                    setName(value);
                    if (save.error) save.reset();
                }}
                problem={problem}
                error={isMailboxNameRefusal(save.error) ? save.error.message : undefined}
            />
        </FormDialogForm>
    );
}
