// One chat room: its messages and the composer, the toolbar that shares and renames the room, and the dialog
// that deletes a message. A toggle in the toolbar opens the files posted in the room in a column of their own, which the
// URL names. The user's permissions on the room come first: they decide whether it opens and what the user can do in it.
// Each room gets its own mount, so nothing waiting to be sent follows the user to the next one.

import { createFileRoute } from '@tanstack/react-router';
import { useChatEditing, useChatRoom, useMessages } from '@workspace/lib/chat';
import { useCanWriteFolder, useCheckPermissions } from '@workspace/lib/drive';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_ROOT_ALIAS } from '@workspace/lib/types/drive';
import { parseOwnerId, parseReference } from '@workspace/lib/types/owner';
import type { ChatMessageInputHandle } from '@workspace/ui/components/chat';
import { ChatMessageInput, ChatMessageList } from '@workspace/ui/components/chat';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { DrivePickerWithUpload } from '@workspace/ui/components/drive';
import { DriveAccessDialog } from '@workspace/ui/components/drive/drive-access-dialog';
import { DriveViewControls } from '@workspace/ui/components/drive/drive-list';
import { DriveRenameItem } from '@workspace/ui/components/drive/drive-rename-item';
import { DriveShareSummary } from '@workspace/ui/components/drive/drive-share-summary';
import {
    Column,
    ColumnLayout,
    DetailColumn,
    ListPageStatus,
    PhoneDetail,
    RequestAccessView,
    useLayout,
} from '@workspace/ui/components/layout/app';
import {
    CenteredToolbar,
    DocumentShareCluster,
    ToolbarTitle,
    TooltipButton,
} from '@workspace/ui/components/layout/toolbar';
import { UserAvatar } from '@workspace/ui/components/user';
import { useDetailHistory } from '@workspace/ui/hooks/use-detail-history';
import { Files } from 'lucide-react';
import { useRef, useState } from 'react';
import { ChatAttachments } from '../components/chat/chat-attachments';

export const Route = createFileRoute('/_auth/$ownerId/$mountId/$chatId')({
    component: ChatView,
    validateSearch: (search: Record<string, unknown>): { view?: 'attachments' } => ({
        view: search.view === 'attachments' ? search.view : undefined,
    }),
});

function ChatView() {
    const { ownerId, mountId, chatId } = Route.useParams();
    const { data: permissions, error, refetch } = useCheckPermissions(ownerId, mountId, chatId);
    // The room reads them from the cache once it opens. Asked here, they don't wait for the permissions.
    useMessages(ownerId, mountId, chatId);

    if (!permissions) return <ListPageStatus what="this chat" error={error} onRetry={refetch} />;
    if (!permissions.canRead) {
        return <RequestAccessView key={chatId} ownerId={ownerId} mountId={mountId} pathId={chatId} />;
    }
    return <ChatRoomView key={chatId} canWrite={permissions.canWrite} />;
}

function ChatRoomView({ canWrite }: { canWrite: boolean }) {
    const { ownerId, mountId, chatId } = Route.useParams();
    const { view } = Route.useSearch();
    const navigate = Route.useNavigate();
    const { isMobile } = useLayout();
    const chat = useChatRoom(ownerId, mountId, chatId);
    const editing = useChatEditing(chat);

    // A rename writes in the folder the room is in, which write on the room alone doesn't give.
    const canRename = useCanWriteFolder(ownerId, mountId, chat.chatPath?.parentId ?? DRIVE_ROOT_ALIAS);

    const [accessDialogOpen, setAccessDialogOpen] = useState(false);
    const [renameDialogOpen, setRenameDialogOpen] = useState(false);
    const [filePickerOpen, setFilePickerOpen] = useState(false);
    const [messageToShow, setMessageToShow] = useState<{ id: string } | null>(null);
    const chatInputRef = useRef<ChatMessageInputHandle>(null);

    const attachments = useDetailHistory<'attachments'>(view !== undefined, (next, { replace, state }) =>
        navigate({ search: (prev) => ({ ...prev, view: next }), replace, state }),
    );

    const showInChat = async (file: DrivePath) => {
        if (isMobile) attachments.close();
        const id = await chat.findMessageOf(file.name);
        if (id) setMessageToShow({ id });
    };

    const isTeam = parseOwnerId(ownerId).type === 'team';

    const toolbar = (
        <CenteredToolbar
            left={
                chat.chatPath &&
                (isTeam ? (
                    <UserAvatar reference={parseReference(ownerId)?.ref} size="sm" popover />
                ) : (
                    <DriveShareSummary
                        path={chat.chatPath}
                        onClick={() => setAccessDialogOpen(true)}
                        showIconOnHover={false}
                    />
                ))
            }
            center={chat.chatPath && <ToolbarTitle>{chat.chatName}</ToolbarTitle>}
            right={
                <div className="flex items-center gap-1">
                    <TooltipButton
                        icon={Files}
                        tooltipText="Attachments"
                        active={view !== undefined}
                        aria-pressed={view !== undefined}
                        onClick={() => (view ? attachments.close() : attachments.open('attachments'))}
                    />
                    <DocumentShareCluster
                        canWrite={canWrite}
                        onAccessDialogOpen={() => setAccessDialogOpen(true)}
                        onRename={canRename ? () => setRenameDialogOpen(true) : undefined}
                        watchTarget={{ ownerId, mountId, pathId: chatId }}
                    />
                </div>
            }
        />
    );

    const attachmentsColumn = view ? (
        <DetailColumn
            width="detail"
            title="Attachments"
            actions={<DriveViewControls narrow viewSetting="chatFilesView" />}
            onClose={attachments.close}
            fill
        >
            <ChatAttachments
                ownerId={ownerId}
                mountId={mountId}
                mediaFolderId={chat.mediaFolderId}
                folderError={chat.filesError}
                onShowInChat={showInChat}
            />
        </DetailColumn>
    ) : null;

    return (
        <>
            <ColumnLayout>
                <PhoneDetail detail={attachmentsColumn}>
                    <Column id="messages" width="flex" onBack="sidebar" toolbar={toolbar}>
                        <div className="flex flex-col h-full bg-background">
                            <ChatMessageList
                                messages={chat.messages}
                                isLoading={chat.isLoading}
                                error={chat.messagesError}
                                viewer={chat.viewer}
                                ownerId={ownerId}
                                mountId={mountId}
                                mediaFolderId={chat.mediaFolderId}
                                hasOlderMessages={chat.hasOlderMessages}
                                isFetchingOlderMessages={chat.isFetchingOlderMessages}
                                onLoadMore={chat.fetchOlderMessages}
                                messageToShow={messageToShow}
                                onEditMessage={editing.setEditingMessageId}
                                onDeleteMessage={editing.setDeleteTarget}
                                editingMessageId={editing.editingMessageId}
                                onSaveEdit={editing.handleSaveEdit}
                                onCancelEdit={editing.endEditing}
                                roomMembers={chat.roomMembers}
                            />
                            <ChatMessageInput
                                ref={chatInputRef}
                                onSend={chat.handleSendMessage}
                                disabled={chat.disabled}
                                readOnly={chat.readOnly}
                                placeholder={`Message ${chat.chatName}`}
                                roomMembers={chat.roomMembers}
                                viewer={chat.viewer}
                                focusTrigger={editing.focusTrigger}
                                onKeyDown={editing.onKeyDown}
                                onAttachClick={() => setFilePickerOpen(true)}
                                driveAttachments={chat.driveAttachments}
                                onRemoveDriveAttachment={chat.removeDriveAttachment}
                            />
                        </div>
                    </Column>
                </PhoneDetail>
                {!isMobile && attachmentsColumn}
            </ColumnLayout>

            <DriveAccessDialog
                open={accessDialogOpen}
                onOpenChange={setAccessDialogOpen}
                path={chat.chatPath ?? null}
            />

            {chat.chatPath && (
                <DriveRenameItem path={chat.chatPath} open={renameDialogOpen} onOpenChange={setRenameDialogOpen} />
            )}

            <ConfirmDialog
                open={!!editing.deleteTarget}
                onOpenChange={(open) => !open && editing.setDeleteTarget(null)}
                title="Delete message"
                description="Delete this message? This cannot be undone."
                onConfirm={editing.handleDeleteConfirm}
                confirmText="Delete"
                destructive
            />

            <DrivePickerWithUpload
                open={filePickerOpen}
                onOpenChange={setFilePickerOpen}
                title="Attach file"
                multiSelect
                onPickFromDrive={chat.addDriveAttachments}
                onPickFromDevice={(files) => chatInputRef.current?.addFiles(files)}
                multiple
            />
        </>
    );
}
