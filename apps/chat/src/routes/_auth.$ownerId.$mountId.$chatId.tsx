// One chat room: its messages and the composer, the toolbar that shares and renames the room, and the dialog
// that deletes a message. The user's permissions on the room decide what they can do. Each room gets its own mount, so
// nothing waiting to be sent follows the user to the next one.

import { createFileRoute } from '@tanstack/react-router';
import { useChatEditing, useChatRoom } from '@workspace/lib/chat';
import { useCanWriteFolder, useCheckPermissions } from '@workspace/lib/drive';
import { DRIVE_ROOT_ALIAS } from '@workspace/lib/types/drive';
import { parseOwnerId, parseReference } from '@workspace/lib/types/owner';
import type { ChatMessageInputHandle } from '@workspace/ui/components/chat';
import { ChatMessageInput, ChatMessageList } from '@workspace/ui/components/chat';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { DrivePickerWithUpload } from '@workspace/ui/components/drive';
import { DriveAccessDialog } from '@workspace/ui/components/drive/drive-access-dialog';
import { DriveRenameItem } from '@workspace/ui/components/drive/drive-rename-item';
import { DriveShareSummary } from '@workspace/ui/components/drive/drive-share-summary';
import { Column, ColumnLayout, LoadingState, RequestAccessView } from '@workspace/ui/components/layout/app';
import { CenteredToolbar, DocumentShareCluster, ToolbarTitle } from '@workspace/ui/components/layout/toolbar';
import { UserAvatar } from '@workspace/ui/components/user';
import { useRef, useState } from 'react';

export const Route = createFileRoute('/_auth/$ownerId/$mountId/$chatId')({
    component: ChatView,
});

function ChatView() {
    const { chatId } = Route.useParams();
    return <ChatRoomView key={chatId} />;
}

function ChatRoomView() {
    const { ownerId, mountId, chatId } = Route.useParams();
    const chat = useChatRoom(ownerId, mountId, chatId);
    const editing = useChatEditing(chat);

    const { data: permissions, isLoading: permLoading } = useCheckPermissions(ownerId, mountId, chatId);
    // A rename writes in the folder the room is in, which write on the room alone doesn't give.
    const canRename = useCanWriteFolder(ownerId, mountId, chat.chatPath?.parentId ?? DRIVE_ROOT_ALIAS);

    const [accessDialogOpen, setAccessDialogOpen] = useState(false);
    const [renameDialogOpen, setRenameDialogOpen] = useState(false);
    const [filePickerOpen, setFilePickerOpen] = useState(false);
    const chatInputRef = useRef<ChatMessageInputHandle>(null);

    if (permLoading) return <LoadingState />;
    if (!permissions?.canRead) {
        return <RequestAccessView ownerId={ownerId} mountId={mountId} pathId={chatId} />;
    }

    const isTeam = parseOwnerId(ownerId).type === 'team';

    const toolbar = (
        <CenteredToolbar
            left={
                chat.chatPath &&
                (isTeam ? (
                    <UserAvatar reference={parseReference(ownerId)?.ref} size="sm" popover tooltip />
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
                    <DocumentShareCluster
                        canWrite={permissions.canWrite}
                        onAccessDialogOpen={() => setAccessDialogOpen(true)}
                        onRename={canRename ? () => setRenameDialogOpen(true) : undefined}
                        watchTarget={{ ownerId, mountId, pathId: chatId }}
                    />
                </div>
            }
        />
    );

    return (
        <>
            <ColumnLayout>
                <Column id="messages" width="flex" onBack="sidebar" toolbar={toolbar}>
                    <div className="flex flex-col h-full bg-background">
                        <ChatMessageList
                            messages={chat.messages}
                            isLoading={chat.isLoading}
                            viewer={chat.viewer}
                            ownerId={ownerId}
                            mountId={mountId}
                            mediaFolderId={chat.mediaFolderId}
                            hasOlderMessages={chat.hasOlderMessages}
                            isFetchingOlderMessages={chat.isFetchingOlderMessages}
                            onLoadMore={chat.fetchOlderMessages}
                            onEditMessage={(msg) => editing.setEditingMessageId(msg.id)}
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
