// The dialog that makes a new Eigen document, such as a doc or a sheet: the Drive location picker with a name field. It
// opens the document once it is made. Drive's New menu and an editor's File menu open it at their own folder.

import { openDocument } from '@workspace/lib/api';
import { useCreateDriveItem } from '@workspace/lib/drive';
import type { EigenDocType } from '@workspace/lib/types/drive';
import { DriveLocationPicker } from './drive-location-picker';

const LABELS: Record<EigenDocType, { title: string; nameLabel: string }> = {
    doc: { title: 'New doc', nameLabel: 'Doc name' },
    stickies: { title: 'New stickies', nameLabel: 'Stickies name' },
    slides: { title: 'New slide', nameLabel: 'Slide name' },
    sheets: { title: 'New sheet', nameLabel: 'Sheet name' },
    chat: { title: 'New chat', nameLabel: 'Chat name' },
    vector: { title: 'New vector', nameLabel: 'Vector name' },
};

type DriveCreateEigenDocProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    type: EigenDocType;
    defaultOwnerId?: string;
    defaultFolderId?: string;
    defaultMountId?: string;
};

export function DriveCreateEigenDoc({
    open,
    onOpenChange,
    type,
    defaultOwnerId,
    defaultFolderId,
    defaultMountId,
}: DriveCreateEigenDocProps) {
    const createMutation = useCreateDriveItem(type);
    const labels = LABELS[type];

    const handleConfirm = async (location: { ownerId: string; mountId: string; folderId: string; name?: string }) => {
        if (!location.name) return;
        const newPath = await createMutation.mutateAsync({
            ownerId: location.ownerId,
            mountId: location.mountId,
            parentId: location.folderId,
            fileName: location.name,
        });
        openDocument(newPath);
    };

    return (
        <DriveLocationPicker
            open={open}
            onOpenChange={onOpenChange}
            mode="create"
            onConfirm={handleConfirm}
            title={labels.title}
            nameLabel={labels.nameLabel}
            confirmLabel="Create"
            defaultOwnerId={defaultOwnerId}
            defaultMountId={defaultMountId}
            defaultFolderId={defaultFolderId}
        />
    );
}
