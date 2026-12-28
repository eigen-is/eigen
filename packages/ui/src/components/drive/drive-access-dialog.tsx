// The Share dialog for one Drive item: who has access, the link's general access, and whether editors may share. An
// owner or an editor by name edits the list and saves it; everyone else only sees it, such as a guest or anyone while
// the item is in the trash. It opens from places such as Drive's item menu, an editor's Share button and an access
// request, the last with the requester waiting in the list. Its envelope opens Email collaborators for the same item,
// which outlives the closed Share, and a host that moves to another item, as Back does in an editor, gets a fresh
// dialog for that item.

import { useCanShare } from '@workspace/lib/drive';
import type { DrivePath } from '@workspace/lib/types/drive';
import { stripEigenExtension } from '@workspace/lib/types/drive';
import type { Reference } from '@workspace/lib/types/owner';
import { DialogFooter } from '@workspace/ui/components/dialog';
import { DriveAccessList } from '@workspace/ui/components/drive/drive-access-list';
import { DriveAccessListEdit } from '@workspace/ui/components/drive/drive-access-list-edit';
import { DriveEmailCollaborators } from '@workspace/ui/components/drive/drive-email-collaborators';
import { FormDialog } from '@workspace/ui/components/form-dialog';
import { useState } from 'react';

export type DriveAccessDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    path: DrivePath | null;
    requester?: Reference;
};

export function DriveAccessDialog({ open, onOpenChange, path, requester }: DriveAccessDialogProps) {
    // Its own state, not the path prop: a host such as Drive's folder page drops the path once Share closes.
    // A host that moves on to another item closes it.
    const [emailPath, setEmailPath] = useState<DrivePath | null>(null);
    if (emailPath && path && path.id !== emailPath.id) setEmailPath(null);

    return (
        <>
            {path && (
                // Keyed by the item, so another item starts from its own list while a refetch of this one keeps
                // the edits.
                <ShareDialog
                    key={path.id}
                    path={path}
                    open={open}
                    onOpenChange={onOpenChange}
                    requester={requester}
                    onEmailClick={() => {
                        setEmailPath(path);
                        onOpenChange(false);
                    }}
                />
            )}
            {emailPath && (
                <DriveEmailCollaborators
                    path={emailPath}
                    open={true}
                    onOpenChange={(open) => {
                        if (!open) setEmailPath(null);
                    }}
                />
            )}
        </>
    );
}

function ShareDialog({
    path,
    open,
    onOpenChange,
    requester,
    onEmailClick,
}: {
    path: DrivePath;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    requester?: Reference;
    onEmailClick: () => void;
}) {
    const canShare = useCanShare(path);

    return (
        <FormDialog open={open} onOpenChange={onOpenChange} title={`Share ${stripEigenExtension(path.name)}`}>
            {canShare ? (
                <DriveAccessListEdit path={path} requester={requester} onEmailClick={onEmailClick} />
            ) : (
                <>
                    <p className="text-sm text-muted-foreground">
                        {path.sharingRestricted
                            ? 'Sharing is restricted by the owner.'
                            : 'You can view who has access.'}
                    </p>
                    <DriveAccessList path={path} scrollable className="max-h-[60vh]" />
                    <DialogFooter showCloseButton />
                </>
            )}
        </FormDialog>
    );
}
