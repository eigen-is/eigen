// The dialog that confirms a Drive delete of one item or a set. It says what the server will do: leave a
// direct share, trash an item in someone else's drive into its owner's trash, or move the viewer's own items
// to their trash. Whoever runs the delete, such as the Drive action runner, opens it when a delete asks first.

import { PartialBatchError, useDeletePaths, useIsEffectiveOwnerOf, useIsSharedWithMe } from '@workspace/lib/drive';
import type { DrivePath } from '@workspace/lib/types/drive';
import { stripEigenExtension } from '@workspace/lib/types/drive';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';

export type DriveDeleteItemProps = {
    paths: readonly DrivePath[];
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onAfterAction?: (actionType: string, data: Record<string, unknown>) => void;
    // The dialog stays open after a partial failure, and its owner narrows paths to the failed items for a retry.
    onPartialFailure?: (failed: readonly DrivePath[]) => void;
};

export function DriveDeleteItem({ paths, open, onOpenChange, onAfterAction, onPartialFailure }: DriveDeleteItemProps) {
    const deletePathsMutation = useDeletePaths();
    const isSharedWithMe = useIsSharedWithMe();
    const isEffectiveOwnerOf = useIsEffectiveOwnerOf();

    const count = paths.length;
    const isSingle = count === 1;
    // The server leaves a direct share instead of trashing it, and an item in someone else's drive goes to
    // their trash. The dialog's text says which.
    const leaving = paths.filter(isSharedWithMe).length;
    const foreign = paths.some((path) => !isEffectiveOwnerOf(path.ownerId));
    const kind = leaving === count ? 'leave' : foreign ? 'foreign' : 'own';

    const handleDelete = async () => {
        const deleted = await deletePathsMutation.mutateAsync(paths).catch((error: unknown) => {
            if (error instanceof PartialBatchError) {
                for (const path of error.succeeded) onAfterAction?.('delete', path);
                onPartialFailure?.(error.failed);
            }
            throw error;
        });
        for (const path of deleted) onAfterAction?.('delete', path);
    };

    const name = isSingle && <strong>{stripEigenExtension(paths[0].name)}</strong>;
    const alsoLeaving =
        leaving > 0 ? ` ${leaving} of them are shared with you and will only be removed from your view.` : '';
    const trashTitle = isSingle ? 'Move to trash' : `Move ${count} items to trash`;
    const copy = {
        leave: {
            title: isSingle ? 'Remove shared item' : `Remove ${count} shared items`,
            description: isSingle ? (
                <>
                    Remove {name}? This removes the item’s own share with you, and the owner can share it again. If its
                    folder is shared with you, you can still open it there.
                </>
            ) : (
                `These ${count} items are shared with you. This removes only those shares, and the owners can share them again. If an item’s folder is shared with you, you can still open it there.`
            ),
            confirmText: 'Remove',
        },
        foreign: {
            title: trashTitle,
            description: isSingle ? (
                <>
                    Move {name} to the trash? This item is in someone else’s drive. It goes to their trash, and only
                    they can restore it.
                </>
            ) : (
                `This will move ${count} items to the trash. Items from other drives go to their owner’s trash, and only the owner can restore them.${alsoLeaving}`
            ),
            confirmText: 'Move to trash',
        },
        own: {
            title: trashTitle,
            description: isSingle ? (
                <>Move {name} to the trash? You can restore it later from the trash.</>
            ) : (
                `This will move ${count} items to the trash. You can restore them later from the trash.${alsoLeaving}`
            ),
            confirmText: 'Move to trash',
        },
    }[kind];

    return (
        <ConfirmDialog
            open={open}
            onOpenChange={onOpenChange}
            title={copy.title}
            description={copy.description}
            onConfirm={handleDelete}
            confirmText={copy.confirmText}
            destructive
        />
    );
}
