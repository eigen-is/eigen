// The files posted in a chat room, drawn with Drive's own list, which keeps a view of its own here. The room's page
// shows it in its attachments column. As in Drive, a click selects a file and a click on the selected one opens it. The
// messages beside the files go to the one the selected file came with. A row offers what a file inside a document
// allows, such as a download or a copy to Drive. Drive's own rows would offer a rename or a move to trash, which the
// server refuses here.

import { downloadDriveFile } from '@workspace/lib/download';
import { sortDrivePaths, useDownloadPaths, useDriveViewPreferences, useFolderContent } from '@workspace/lib/drive';
import type { PaletteSelectionAction } from '@workspace/lib/types/command-palette';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { FileSubject } from '@workspace/lib/types/file-subject';
import { DriveList } from '@workspace/ui/components/drive/drive-list';
import { useFileActionRunner } from '@workspace/ui/components/file-actions';
import { EmptyState, LoadingState, useLayout } from '@workspace/ui/components/layout/app';
import { usePreview } from '@workspace/ui/components/preview-provider';
import { Download, Eye, FolderDown, MessageSquare } from 'lucide-react';
import { useMemo, useState } from 'react';

type ChatAttachmentsProps = {
    ownerId: string;
    mountId: string;
    // Null until the room's contents have loaded.
    mediaFolderId: string | null;
    // Why they did not, so the files can't either.
    folderError: Error | null;
    onShowInChat: (file: DrivePath) => void;
};

export function ChatAttachments({ ownerId, mountId, mediaFolderId, folderError, onShowInChat }: ChatAttachmentsProps) {
    const { data: files, isPending, error } = useFolderContent(ownerId, mountId, mediaFolderId ?? '');
    const { isMobile } = useLayout();
    const { openPreview } = usePreview();
    const { openPicker, dialogs } = useFileActionRunner(null);
    const downloadPaths = useDownloadPaths();
    const [activeId, setActiveId] = useState<string>();

    const { sortKey, sortDir } = useDriveViewPreferences('chatFilesView');
    const sortedFiles = useMemo(() => sortDrivePaths(files ?? [], sortKey, sortDir), [files, sortKey, sortDir]);

    const subjectsFor = (paths: readonly DrivePath[]) =>
        paths.map((drive): FileSubject => ({ drive, attachment: true }));
    const preview = (file: DrivePath) => {
        const [subject] = subjectsFor([file]);
        openPreview(subject, subjectsFor(sortedFiles));
    };

    const select = (file: DrivePath) => {
        setActiveId(file.id);
        // On a phone the files cover the messages, so only the menu goes there.
        if (!isMobile) onShowInChat(file);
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
    if (isPending && !folderError) return <LoadingState />;
    if (files?.length === 0) return <EmptyState message="No attachments" />;

    return (
        <>
            <DriveList
                items={sortedFiles}
                error={folderError ?? error}
                ownerId={ownerId}
                mountId={mountId}
                hideShared
                viewSetting="chatFilesView"
                reclaimFocus={false}
                activeRowId={activeId}
                onRowSelect={select}
                onRowActivate={preview}
                onQuickLook={preview}
                ownActions={fileActions}
            />
            {dialogs}
        </>
    );
}
