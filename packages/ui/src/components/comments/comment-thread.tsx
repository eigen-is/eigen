// The comment thread under a card, such as one on a board: the card itself on top, the Activity of its chat room
// below it in one scroll, the composer pinned under both, and the dialog that deletes a message. It fills the height
// its host gives it, such as a dialog's. It finds the chat room by name in the document's chat folder.

import { useChatEditing, useChatRoom } from '@workspace/lib/chat';
import { useMediaResolver } from '@workspace/lib/drive';
import type { ReactNode } from 'react';
import { useRef, useState } from 'react';
import { cn } from '../../lib/utils';
import type { ChatMessageInputHandle } from '../chat/chat-message-input';
import { ChatMessageInput } from '../chat/chat-message-input';
import { ChatMessageList } from '../chat/chat-message-list';
import { ConfirmDialog } from '../confirm-dialog';
import { DrivePickerWithUpload } from '../drive/drive-picker-with-upload';
import { DetailSection } from '../layout/app/detail-item';
import { LoadingState } from '../layout/app/loading-state';

type CommentThreadProps = {
    ownerId: string;
    mountId: string;
    // The container this comment sits in: its notifications are tagged with that path, not the chat's.
    pathId: string;
    chatName: string;
    // Whether the comment index counts a reply. A thread without one loads in silence, so its card keeps its height.
    hasReplies: boolean;
    // The card the thread belongs to, drawn above the messages.
    lead?: ReactNode;
    // Whether the reply box takes the focus as the thread shows, as it does in a dialog.
    autoFocus?: boolean;
    onDraftChange?: (hasDraft: boolean) => void;
    className?: string;
};

export function CommentThread({
    ownerId,
    mountId,
    pathId,
    chatName,
    hasReplies,
    lead,
    autoFocus,
    onDraftChange,
    className,
}: CommentThreadProps) {
    const { resolveChatId, isChatMissing } = useMediaResolver();
    const chatId = resolveChatId(chatName);

    // A name the listing lacks waits for the listing's refetch, as the message list waits for its messages. A thread
    // known to be gone shows the card alone, such as a visitor's, whose listing has no chat folder.
    if (!chatId) {
        return (
            <div className={cn('flex min-h-0 flex-1 flex-col overflow-y-auto', className)}>
                {lead}
                {hasReplies && !isChatMissing(chatName) && <LoadingState />}
            </div>
        );
    }

    return (
        <CommentThreadInner
            key={chatId}
            ownerId={ownerId}
            mountId={mountId}
            pathId={pathId}
            chatId={chatId}
            hasReplies={hasReplies}
            lead={lead}
            autoFocus={autoFocus}
            onDraftChange={onDraftChange}
            className={className}
        />
    );
}

function CommentThreadInner({
    ownerId,
    mountId,
    pathId,
    chatId,
    hasReplies,
    lead,
    autoFocus,
    onDraftChange,
    className,
}: { chatId: string } & Omit<CommentThreadProps, 'chatName'>) {
    const chat = useChatRoom(ownerId, mountId, chatId, pathId);
    const editing = useChatEditing(chat);
    const [filePickerOpen, setFilePickerOpen] = useState(false);
    const inputRef = useRef<ChatMessageInputHandle>(null);

    return (
        // Overflow stays visible, so the input's @-mention list can reach above the thread. min-h-0 lets this flex
        // item shrink below its content. Without it the list never scrolls, and the input ends up below the dialog.
        <div className={cn('flex min-h-0 flex-1 flex-col', className)}>
            <ChatMessageList
                lead={
                    <>
                        {lead}
                        {chat.messages.length > 0 && (
                            <div className="app-gutter-x mt-6">
                                <DetailSection label="Activity" />
                            </div>
                        )}
                    </>
                }
                messages={chat.messages}
                isLoading={chat.isLoading && hasReplies}
                error={chat.messagesError}
                viewer={chat.viewer}
                ownerId={ownerId}
                mountId={mountId}
                mediaFolderId={chat.mediaFolderId}
                emptyMessage=""
                className="flex-1 min-h-0"
                onEditMessage={editing.setEditingMessageId}
                onDeleteMessage={editing.setDeleteTarget}
                editingMessageId={editing.editingMessageId}
                onSaveEdit={editing.handleSaveEdit}
                onCancelEdit={editing.endEditing}
                roomMembers={chat.roomMembers}
            />
            <ChatMessageInput
                ref={inputRef}
                onSend={chat.handleSendMessage}
                disabled={chat.disabled}
                readOnly={chat.readOnly}
                placeholder="Reply..."
                roomMembers={chat.roomMembers}
                viewer={chat.viewer}
                focusTrigger={editing.focusTrigger}
                onKeyDown={editing.onKeyDown}
                onAttachClick={() => setFilePickerOpen(true)}
                driveAttachments={chat.driveAttachments}
                onRemoveDriveAttachment={chat.removeDriveAttachment}
                autoFocus={autoFocus}
                onDraftChange={onDraftChange}
            />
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
                multiple
                onPickFromDrive={chat.addDriveAttachments}
                onPickFromDevice={(files) => inputRef.current?.addFiles(files)}
            />
        </div>
    );
}
