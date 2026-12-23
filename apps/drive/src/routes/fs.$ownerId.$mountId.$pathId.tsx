// Drive's folder page: the folder the URL names, with the item ?pid= selects open beside the list. It moves the
// root alias to the real root of the URL's owner and mount, sends a viewer who may open only the selected item to
// that item's share link, offers a request for access when the folder is closed to the viewer, and opens the share
// dialog that ?sharePathId= asks for, with the person ?shareRef= names waiting in it. A public link opens it without
// a login, read-only and with no share dialog.

import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { getDriveShareUrl } from '@workspace/lib/api';
import { AppError } from '@workspace/lib/api-error';
import { useAuth } from '@workspace/lib/auth';
import { useUnreadChatIds } from '@workspace/lib/chat';
import {
    useCanWriteFolder,
    useFolderContent,
    usePathInfo,
    useRootFolder,
    useWritesByName,
    validateDriveSearch,
} from '@workspace/lib/drive';
import { DRIVE_ROOT_ALIAS } from '@workspace/lib/types/drive';
import type { DriveSearchParams } from '@workspace/lib/types/drive-view';
import { parseReference } from '@workspace/lib/types/owner';
import { DriveAccessDialog } from '@workspace/ui/components/drive/drive-access-dialog';
import { browseCapabilities, DRIVE_CAPABILITIES } from '@workspace/ui/components/drive/drive-capabilities';
import { DriveLayout } from '@workspace/ui/components/drive/drive-layout';
import { useDriveListRoute } from '@workspace/ui/components/drive/use-drive-list-route';
import { LoadingState, RequestAccessView } from '@workspace/ui/components/layout/app';
import { guardLinkRoute } from '@workspace/ui/components/layout/pages';
import { useEffect } from 'react';

export const Route = createFileRoute('/fs/$ownerId/$mountId/$pathId')({
    beforeLoad: (match) => guardLinkRoute(match, match.params.pathId === DRIVE_ROOT_ALIAS ? null : match.params),
    component: FolderRoute,
    validateSearch: (search: Record<string, unknown>): DriveSearchParams => ({
        ...validateDriveSearch(search),
        sharePathId: typeof search.sharePathId === 'string' ? search.sharePathId : undefined,
        shareRef: typeof search.shareRef === 'string' ? parseReference(search.shareRef)?.ref : undefined,
    }),
});

function FolderRoute() {
    const { pathId } = Route.useParams();
    return pathId === DRIVE_ROOT_ALIAS ? <RootAliasPage /> : <FolderPage />;
}

// The alias names no folder to ask the owner for, so a root the viewer may not read, which the server answers as
// none, shows the error, not a request.
function RootAliasPage() {
    const { ownerId, mountId } = Route.useParams();
    const navigate = useNavigate();
    const { data: root, error } = useRootFolder(ownerId, mountId);

    // A replace, so back never lands on the alias, which would move forward again.
    useEffect(() => {
        if (!root) return;
        navigate({
            to: Route.fullPath,
            params: { ownerId: root.ownerId, mountId: root.mountId, pathId: root.id },
            replace: true,
        });
    }, [root, navigate]);

    if (root !== null && !error) return <LoadingState />;
    return (
        <DriveLayout
            ownerId={ownerId}
            mountId={mountId}
            folderContents={[]}
            isLoading={false}
            error={error ?? new Error('No read permission')}
            onRowSelect={() => {}}
            onRowActivate={() => {}}
            capabilities={DRIVE_CAPABILITIES.readOnly}
        />
    );
}

function FolderPage() {
    const { ownerId, mountId, pathId } = Route.useParams();
    const { pid, sharePathId, shareRef } = Route.useSearch();
    const navigate = useNavigate();
    const { user } = useAuth();
    const unreadChatIds = useUnreadChatIds(user?.id ?? '');

    const {
        data: folderContents = [],
        isLoading: isFolderContentLoading,
        error: folderContentError,
    } = useFolderContent(ownerId, mountId, pathId);
    const { data: selectedPath = null, isLoading: isSelectedPathLoading } = usePathInfo(ownerId, mountId, pid);
    const { data: currentPath = null } = usePathInfo(ownerId, mountId, pathId);
    const { data: shareTargetPath = null } = usePathInfo(ownerId, mountId, sharePathId);
    const shareDialogOpen = !!sharePathId && !!shareTargetPath;

    // This listing needs the parent folder; a viewer shared only ?pid= can still open that item.
    const isForbidden = folderContentError instanceof AppError && folderContentError.status === 403;
    const selectedItemUrl = isForbidden && selectedPath ? getDriveShareUrl(selectedPath) : undefined;
    useEffect(() => {
        if (selectedItemUrl) window.location.replace(selectedItemUrl);
    }, [selectedItemUrl]);

    // One capability set for menus, detail column and quick look.
    const capabilities = browseCapabilities(
        useCanWriteFolder(ownerId, mountId, pathId) === true,
        useWritesByName(ownerId, mountId, pathId),
    );

    const { onRowSelect, onRowActivate, onQuickLook, onClose, onAfterAction } = useDriveListRoute({
        items: folderContents,
        capabilities,
        onOpenFolder: (path) =>
            navigate({
                to: Route.fullPath,
                params: { ownerId, mountId, pathId: path.id },
                search: { pid: undefined },
            }),
        pid,
        setSelectedItem: (path, { replace, state }) =>
            navigate({
                to: Route.fullPath,
                params: { ownerId, mountId, pathId },
                search: (prev) => ({ ...prev, pid: path?.id }),
                replace,
                state,
            }),
    });

    // A replace, so back after closing it never lands on the link that opened it.
    const handleShareDialogClose = (open: boolean) => {
        if (!open) {
            navigate({
                to: Route.fullPath,
                params: { ownerId, mountId, pathId },
                search: (prev) => ({ ...prev, sharePathId: undefined, shareRef: undefined }),
                replace: true,
                state: true,
            });
        }
    };

    if (isForbidden) {
        if (isSelectedPathLoading || selectedPath) return <LoadingState />;
        return <RequestAccessView ownerId={ownerId} mountId={mountId} pathId={pathId} />;
    }

    return (
        <>
            <DriveLayout
                ownerId={ownerId}
                mountId={mountId}
                pathId={pathId}
                folderContents={folderContents}
                isLoading={isFolderContentLoading}
                error={folderContentError}
                selectedPath={selectedPath}
                currentPath={currentPath}
                onRowSelect={onRowSelect}
                onRowActivate={onRowActivate}
                onOpenSharedWithMe={() => navigate({ to: '/shared/$to', params: { to: 'with-me' } })}
                onClose={onClose}
                onAfterAction={onAfterAction}
                capabilities={capabilities}
                onQuickLook={onQuickLook}
                pid={pid}
                unreadPathIds={unreadChatIds}
            />
            {/* Mounted with no path too, so Email collaborators, opened from Share, outlives the closed Share. */}
            {user && (
                <DriveAccessDialog
                    open={shareDialogOpen}
                    onOpenChange={handleShareDialogClose}
                    path={shareTargetPath}
                    requester={shareRef}
                />
            )}
        </>
    );
}
