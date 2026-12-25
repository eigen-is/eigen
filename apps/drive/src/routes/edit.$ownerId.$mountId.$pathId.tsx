// Drive's inline view and editor of a text file. Closing it returns to the file's folder, or to Shared
// with me when the file was shared on its own and the viewer can't read that folder. A visitor without a
// login has no editor, so their public link lands on the file's Shared with me page, which guards it. Someone
// who may not open the file can ask its owner for access, and a file that is gone or fails to load says so.
// Another file remounts the page, so one file's text is never saved over another.

import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router';
import { AppError } from '@workspace/lib/api-error';
import { useBreadcrumb, usePathInfo } from '@workspace/lib/drive';
import { DRIVE_ROOT_ALIAS, sharedChainHead } from '@workspace/lib/types/drive';
import { EigenDocRouteStatus, EmptyState, RequestAccessView } from '@workspace/ui/components/layout/app';
import { TextFilePage } from '../components/editor/text-file-page';

export const Route = createFileRoute('/edit/$ownerId/$mountId/$pathId')({
    beforeLoad: ({ context, params: { ownerId, mountId, pathId } }) => {
        if (context.auth.user) return;
        throw redirect({
            to: '/shared/$to',
            params: { to: 'with-me' },
            search: { pid: pathId, uid: ownerId, mid: mountId },
        });
    },
    component: EditRoute,
});

function EditRoute() {
    const { ownerId, mountId, pathId } = Route.useParams();
    const navigate = useNavigate();
    const { data: path, isSuccess, isError, error, refetch } = usePathInfo(ownerId, mountId, pathId);
    // The file heads its own chain when the viewer can't read its folder, as the crumb above it shows.
    const { data: crumbs = [] } = useBreadcrumb(ownerId, mountId, pathId);

    // A file already open stays, as its editor may hold unsaved text.
    if (!path) {
        // The server answers a file that is gone with no file, not with an error.
        if (isSuccess) return <EmptyState message="This file could not be found." />;
        const isForbidden = error instanceof AppError && error.status === 403;
        return isForbidden ? (
            <RequestAccessView ownerId={ownerId} mountId={mountId} pathId={pathId} />
        ) : (
            <EigenDocRouteStatus isError={isError} error={error} onRetry={refetch} />
        );
    }

    const handleClose = () => {
        if (sharedChainHead(crumbs)?.id === path.id) {
            navigate({ to: '/shared/$to', params: { to: 'with-me' } });
        } else {
            navigate({
                to: '/fs/$ownerId/$mountId/$pathId',
                params: { ownerId, mountId, pathId: path.parentId ?? DRIVE_ROOT_ALIAS },
            });
        }
    };

    return <TextFilePage key={path.id} path={path} onClose={handleClose} />;
}
