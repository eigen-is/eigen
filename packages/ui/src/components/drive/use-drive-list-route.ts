// The row wiring every Drive list route shares, such as the folder view or Shared with me: what a row does when it
// is selected, activated or quick-looked, and how the detail it opens closes. A route passes its capabilities and
// where a folder opens, and hands the handlers to DriveLayout, which adds the rows a preview pages through. The
// detail opens and closes through useDetailHistory, so an arrow key's next row replaces the entry and back after a
// close never reopens the item.

import { useNavigate } from '@tanstack/react-router';
import { openDocument } from '@workspace/lib/api';
import { useAuth } from '@workspace/lib/auth';
import { isInlineEditable } from '@workspace/lib/constants/preview';
import { fileActionsFor } from '@workspace/lib/file-actions';
import { subjectFromPath } from '@workspace/lib/file-subject';
import type { DrivePath } from '@workspace/lib/types/drive';
import { isDocumentType, isFolderType } from '@workspace/lib/types/drive';
import type { DriveCapabilities, DriveSearchParams } from '@workspace/lib/types/drive-view';
import type { DetailHistoryOptions } from '../../hooks/use-detail-history';
import { useDetailHistory } from '../../hooks/use-detail-history';
import { useLayout } from '../layout/app/layout-context';
import { usePreview } from '../preview-provider';

type UseDriveListRouteOptions = {
    // The view's own capabilities: the preview's convert rows need somewhere to write.
    capabilities: DriveCapabilities;
    // Where a folder opens: the folder view, for example, stays in its own route.
    onOpenFolder: (path: DrivePath) => void;
    // The id of the item the URL opens, its `?pid=`.
    pid?: string;
    // Writes the open item, or none, into the route's URL, with the history options its navigate passes on.
    setSelectedItem: SetSelectedItem;
};

type SetSelectedItem = (path: DrivePath | undefined, options: DetailHistoryOptions) => void;

// A route's own navigate, which keeps the route and its params, typed by its shape: this file compiles in every
// app's router, and only a route that validates Drive's search has these params.
export type DriveSearchNavigate = (options: {
    search: (prev: DriveSearchParams) => DriveSearchParams;
    replace: boolean;
    state: DetailHistoryOptions['state'];
}) => Promise<void>;

type DriveListRouteHandlers = {
    onRowSelect: (path: DrivePath) => void;
    onRowActivate: (path: DrivePath, sortedSiblings: readonly DrivePath[]) => void;
    onQuickLook: (path: DrivePath, sortedSiblings: readonly DrivePath[]) => void;
    onClose: () => void;
    onAfterAction: (actionType: string, data: Record<string, unknown>) => void;
};

// A visitor without a login has no editor, so a text file previews for them.
export function useDriveListRoute({
    capabilities,
    onOpenFolder,
    pid,
    setSelectedItem,
}: UseDriveListRouteOptions): DriveListRouteHandlers {
    const navigate = useNavigate();
    const { user } = useAuth();
    const { isMobile } = useLayout();
    const { openPreview, updatePreview, isPreviewOpen } = usePreview();
    const detail = useDetailHistory<DrivePath>(pid !== undefined, setSelectedItem);

    const subjectOf = (path: DrivePath) => subjectFromPath(path, capabilities.canWrite);

    const onRowActivate = (path: DrivePath, sortedSiblings: readonly DrivePath[]) => {
        if (isFolderType(path.type)) {
            onOpenFolder(path);
        } else if (isDocumentType(path.type)) {
            openDocument(path);
        } else if (user && isInlineEditable(path.mimeType, path.name)) {
            // Widened like auth-route's `to`: this file compiles in every app's router, and only Drive has the editor.
            const editorPath: string = `/edit/${path.ownerId}/${path.mountId}/${path.id}`;
            navigate({ to: editorPath });
        } else {
            openPreview(subjectOf(path), sortedSiblings.map(subjectOf));
        }
    };

    // Space is the menu's Quick preview row, so it previews only what that row offers: never a folder.
    const onQuickLook = (path: DrivePath, sortedSiblings: readonly DrivePath[]) => {
        const subject = subjectOf(path);
        if (fileActionsFor(subject).some((action) => action.id === 'quick-look')) {
            openPreview(subject, sortedSiblings.map(subjectOf));
        }
    };

    const onRowSelect = (path: DrivePath) => {
        if (isPreviewOpen) {
            updatePreview(subjectOf(path));
        }

        if (isMobile && isFolderType(path.type)) {
            onOpenFolder(path);
        } else if (isMobile && isDocumentType(path.type)) {
            openDocument(path);
        } else {
            detail.open(path);
        }
    };

    // A delete calls this once per deleted item, so only the open one's closes the detail.
    const onAfterAction = (actionType: string, data: Record<string, unknown>) => {
        if (actionType === 'delete' && data.id === pid) detail.close();
    };

    return { onRowSelect, onRowActivate, onQuickLook, onClose: detail.close, onAfterAction };
}

// The setter of a listing of many owners, such as Recent: the open item's id, owner and mount go into the route's
// `?pid=&uid=&mid=`.
export function selectInSearch(navigate: DriveSearchNavigate): SetSelectedItem {
    return (path, { replace, state }) =>
        navigate({
            search: (prev) => ({ ...prev, pid: path?.id, uid: path?.ownerId, mid: path?.mountId }),
            replace,
            state,
        });
}
