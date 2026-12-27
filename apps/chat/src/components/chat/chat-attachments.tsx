// The files posted in a chat room, drawn with Drive's own list in the viewer's Drive sort. The room's page shows
// it in its attachments column. A click opens the preview, and a row offers what a file inside a document allows, such as
// a download, a copy to Drive or a jump to its message. The rows are the list's own and not Drive's, whose rename or move to trash the server
// refuses here.

import { downloadDriveFile } from '@workspace/lib/download';
import {
    sortDrivePaths,
    useAttachmentSubjects,
    useDownloadPaths,
    useDriveViewPreferences,
    useFolderContent,
} from '@workspace/lib/drive';
import type { PaletteSelectionAction } from '@workspace/lib/types/command-palette';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DriveList } from '@workspace/ui/components/drive/drive-list';
import { useFileActionRunner } from '@workspace/ui/components/file-actions';
import { LoadingState } from '@workspace/ui/components/layout/app';
import { usePreview } from '@workspace/ui/components/preview-provider';
import { Download, Eye, FolderDown, MessageSquare } from 'lucide-react';
import { useMemo } from 'react';

type ChatAttachmentsProps = {
    ownerId: string;
    mountId: string;
    // Null until the room's contents have loaded.
    mediaFolderId: string | null;
    onShowInChat: (file: DrivePath) => void;
};

export function ChatAttachments({ ownerId, mountId, mediaFolderId, onShowInChat }: ChatAttachmentsProps) {
    const { data: files, isPending, error } = useFolderContent(ownerId, mountId, mediaFolderId ?? '');
    const { subjectsOf } = useAttachmentSubjects(ownerId, mountId, mediaFolderId);
    const { openPreview } = usePreview();
    const { openPicker, dialogs } = useFileActionRunner(null);
    const downloadPaths = useDownloadPaths();

    const { sortKey, sortDir } = useDriveViewPreferences();
    const sortedFiles = useMemo(() => sortDrivePaths(files ?? [], sortKey, sortDir), [files, sortKey, sortDir]);

    const subjectsFor = (paths: readonly DrivePath[]) => subjectsOf(paths.map((path) => path.name));
    const preview = (file: DrivePath) => {
        const [subject] = subjectsFor([file]);
        openPreview(subject, subjectsFor(sortedFiles));
    };

    // The words and icons of the same rows on a chip's menu.
    const fileActions = (items: readonly DrivePath[]): PaletteSelectionAction[] => {
        const rows: PaletteSelectionAction[] = [
            {
                action: {
                    id: 'download',
                    label: 'Download',
                    pluralLabel: 'Download {n} items',
                    icon: Download,
                    group: 'output',
                },
                run: () => (items.length === 1 ? downloadDriveFile(items[0]) : downloadPaths(items)),
            },
            {
                action: {
                    id: 'save-to-drive',
                    label: 'Save to Drive…',
                    pluralLabel: 'Save {n} files to Drive…',
                    icon: FolderDown,
                    group: 'output',
                },
                run: () => openPicker(subjectsFor(items)),
            },
        ];
        if (items.length > 1) return rows;
        return [
            {
                action: { id: 'quick-look', label: 'Quick preview', icon: Eye, group: 'open' },
                run: () => preview(items[0]),
            },
            {
                action: { id: 'show-in-chat', label: 'Show in chat', icon: MessageSquare, group: 'open' },
                run: () => onShowInChat(items[0]),
            },
            ...rows,
        ];
    };

    // A query still waiting for the folder's id is pending and not loading.
    if (isPending) return <LoadingState />;

    return (
        <>
            <DriveList
                items={sortedFiles}
                error={error}
                ownerId={ownerId}
                mountId={mountId}
                hideOwner
                hideShared
                onRowSelect={preview}
                ownActions={fileActions}
            />
            {dialogs}
        </>
    );
}
