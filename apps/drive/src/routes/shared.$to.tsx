// Drive's Shared by me and Shared with me pages: one flat listing of the items the viewer shares or is
// shared, laid out by DriveLayout. The list of items shared with the viewer doesn't say what they may do with
// each, so the page offers no rename and nothing that lands beside an item. A plain file's public link lands on
// Shared with me without a login, where the listing is that one file, read-only.

import { createFileRoute } from '@tanstack/react-router';
import { useAuth } from '@workspace/lib/auth';
import { usePathInfo, useSharedPaths, validateDriveSearch } from '@workspace/lib/drive';
import { stripEigenExtension } from '@workspace/lib/types/drive';
import { DEFAULT_MOUNT_ID } from '@workspace/lib/types/mount';
import { DRIVE_CAPABILITIES } from '@workspace/ui/components/drive/drive-capabilities';
import { DriveLayout } from '@workspace/ui/components/drive/drive-layout';
import { selectInSearch, useDriveListRoute } from '@workspace/ui/components/drive/use-drive-list-route';
import { guardLinkRoute } from '@workspace/ui/components/layout/pages';

export const Route = createFileRoute('/shared/$to')({
    component: SharedRoute,
    validateSearch: validateDriveSearch,
    beforeLoad: (match) => {
        const { uid, mid, pid } = match.search;
        return guardLinkRoute(
            match,
            match.params.to === 'with-me' && uid && pid
                ? { ownerId: uid, mountId: mid || DEFAULT_MOUNT_ID, pathId: pid }
                : null,
        );
    },
});

function SharedRoute() {
    const { to } = Route.useParams();
    const navigate = Route.useNavigate();
    const { uid, pid, mid } = Route.useSearch();
    const { user } = useAuth();
    const ownerId = user?.id ?? '';
    const {
        data: selectedPath = null,
        isLoading: isSelectedPathLoading,
        error: selectedPathError,
    } = usePathInfo(uid || '', mid || DEFAULT_MOUNT_ID, pid);
    const {
        data: sharedPaths = [],
        isLoading: isSharedLoading,
        error: sharedError,
    } = useSharedPaths(ownerId, to === 'by-me' ? 'by-me' : 'with-me');

    // A visitor has no shared lists: the page lists the one file their link names, with no list to go back to.
    const page = user
        ? {
              folderContents: sharedPaths,
              isLoading: isSharedLoading,
              error: sharedError,
              // The with-me feed says nothing about the viewer's access to each row, so only the by-me side writes.
              capabilities: { ...DRIVE_CAPABILITIES.listing, canWrite: to === 'by-me' },
              title: to === 'by-me' ? 'Shared by me' : 'Shared with me',
          }
        : {
              folderContents: selectedPath ? [selectedPath] : [],
              isLoading: isSelectedPathLoading,
              error: selectedPathError,
              capabilities: DRIVE_CAPABILITIES.readOnly,
              title: selectedPath ? stripEigenExtension(selectedPath.name) : undefined,
          };

    const { onRowSelect, onRowActivate, onQuickLook, onClose, onAfterAction } = useDriveListRoute({
        items: page.folderContents,
        capabilities: page.capabilities,
        onOpenFolder: (path) =>
            navigate({
                to: '/fs/$ownerId/$mountId/$pathId',
                params: { ownerId: path.ownerId, mountId: path.mountId, pathId: path.id },
            }),
        pid,
        setSelectedItem: selectInSearch(navigate),
    });

    return (
        <DriveLayout
            {...page}
            pid={pid}
            selectedPath={selectedPath}
            ownerId={uid || ownerId}
            mountId={mid || DEFAULT_MOUNT_ID}
            onRowSelect={onRowSelect}
            onRowActivate={onRowActivate}
            onClose={user ? onClose : undefined}
            onAfterAction={onAfterAction}
            onQuickLook={onQuickLook}
        />
    );
}
