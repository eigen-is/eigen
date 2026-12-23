// The New button at the top of the Drive sidebar: a menu that creates a folder or a document, or uploads files, into
// the folder the user has open, else their own drive root. The app shell draws it. It is greyed out in a folder the
// user may only view. Until that is known, and the folder has loaded, the menu opens with its rows greyed, and they work
// as soon as it is. After a new folder or an upload the view moves to the folder it went into.

import { useMatch, useNavigate } from '@tanstack/react-router';
import { useCanWriteFolder, usePathInfo, useRootFolder } from '@workspace/lib/drive';
import type { DrivePath, EigenDocType } from '@workspace/lib/types/drive';
import { DRIVE_ROOT_ALIAS, EIGEN_DOC_TYPE_INFO } from '@workspace/lib/types/drive';
import { DriveCreateEigenDoc, useDriveUploadFiles } from '@workspace/ui/components/drive';
import { getCreateMenuItems } from '@workspace/ui/components/drive/create-menu';
import { DriveCreateFolder } from '@workspace/ui/components/drive/drive-create-folder';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { SidebarPrimaryButton } from '@workspace/ui/components/layout/sidebar/sidebar-primary-button';
import { useState } from 'react';

type DriveNewMenuProps = {
    rootPath: DrivePath | null;
    condensed?: boolean;
};

export function DriveNewMenu({ rootPath, condensed = false }: DriveNewMenuProps) {
    const [createFolderOpen, setCreateFolderOpen] = useState(false);
    const [createType, setCreateType] = useState<EigenDocType | null>(null);
    const navigate = useNavigate();

    const routeMatch = useMatch({
        from: '/fs/$ownerId/$mountId/$pathId',
        shouldThrow: false,
    });

    const currentPathId = routeMatch?.params.pathId;
    const currentOwnerId = routeMatch?.params.ownerId;
    const currentMountId = routeMatch?.params.mountId;

    // The root alias is no path id, so on it New goes into the root of the URL's owner and mount.
    const isAlias = currentPathId === DRIVE_ROOT_ALIAS;
    const { data: urlRoot } = useRootFolder(currentOwnerId ?? '', isAlias ? currentMountId : '');
    const { data: currentPath } = usePathInfo(
        currentOwnerId ?? '',
        currentMountId ?? '',
        isAlias ? undefined : currentPathId,
    );

    const targetPath = (routeMatch ? (isAlias ? urlRoot : currentPath) : rootPath) ?? null;
    const canWriteFolder = useCanWriteFolder(currentOwnerId ?? '', currentMountId ?? '', currentPathId ?? '');
    const canWrite = routeMatch ? canWriteFolder : true;

    const handleAfterAction = () => {
        if (!targetPath) return;
        navigate({
            to: '/fs/$ownerId/$mountId/$pathId',
            params: { ownerId: targetPath.ownerId, mountId: targetPath.mountId, pathId: targetPath.id },
        });
    };

    const uploads = useDriveUploadFiles(targetPath, handleAfterAction);

    const createItems = getCreateMenuItems({
        onCreateFolder: () => setCreateFolderOpen(true),
        onUploadFile: uploads.pickFiles,
        onCreateEigenDoc: Object.fromEntries(
            Object.values(EIGEN_DOC_TYPE_INFO).map((i) => [i.type, () => setCreateType(i.type)]),
        ),
    });

    return (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <SidebarPrimaryButton label="New" condensed={condensed} disabled={canWrite === false} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align={condensed ? 'center' : 'start'}>
                    {createItems.map(({ kind, icon: Icon, label, onSelect }) => (
                        <DropdownMenuItem key={kind} disabled={!targetPath || !canWrite} onClick={onSelect}>
                            <Icon className="h-4 w-4" />
                            {label}
                        </DropdownMenuItem>
                    ))}
                </DropdownMenuContent>
            </DropdownMenu>

            <DriveCreateFolder
                open={createFolderOpen}
                onOpenChange={setCreateFolderOpen}
                defaultOwnerId={targetPath?.ownerId}
                defaultFolderId={targetPath?.id}
                defaultMountId={targetPath?.mountId}
                onAfterCreate={handleAfterAction}
            />

            {createType && (
                <DriveCreateEigenDoc
                    type={createType}
                    open
                    onOpenChange={(open) => {
                        if (!open) setCreateType(null);
                    }}
                    defaultOwnerId={targetPath?.ownerId}
                    defaultFolderId={targetPath?.id}
                    defaultMountId={targetPath?.mountId}
                />
            )}

            {targetPath && uploads.input}
        </>
    );
}
