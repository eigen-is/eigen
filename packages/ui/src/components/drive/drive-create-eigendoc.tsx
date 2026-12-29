// The dialog that makes a new Eigen document, such as a doc or a sheet: the Drive location picker with a name field. It
// opens the document once it is made. Drive's New menu and an editor's File menu open it at their own folder.

import { openDocument } from '@workspace/lib/api';
import { useCreateDriveItem } from '@workspace/lib/drive';
import type { EigenDocType } from '@workspace/lib/types/drive';
import { EIGEN_DOC_TYPE_INFO, newDocumentLabel } from '@workspace/lib/types/drive';
import { DriveLocationPicker } from './drive-location-picker';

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
            title={newDocumentLabel(type)}
            nameLabel={`${EIGEN_DOC_TYPE_INFO[type].label} name`}
            confirmLabel="Create"
            defaultOwnerId={defaultOwnerId}
            defaultMountId={defaultMountId}
            defaultFolderId={defaultFolderId}
        />
    );
}
