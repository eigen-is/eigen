// A chat's messages, oldest at the top: each with its author and time, its attachments, and, for the one being
// edited, the message box in its place. A message's own actions, such as Edit and Delete, sit in a bar shown on hover
// and in the menu a right-click or a long press opens. The list scrolls to a new message at the end and asks for older
// ones near the top. Its caller, such as the chat page or a comment thread, passes in the messages and the handlers,
// and may put content above them that scrolls with them, such as the card a comment thread belongs to.

import { formatDateTime } from '@workspace/lib/date';
import { useAttachmentSubjects } from '@workspace/lib/drive';
import type { ChatMessage, RoomMember } from '@workspace/lib/types/chat';
import { isAttachmentReference } from '@workspace/lib/types/chat';
import type { FileSubject } from '@workspace/lib/types/file-subject';
import { UserNameCard } from '@workspace/ui/components/user/user-name-card';
import { Check, Download, Pencil, Trash2, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '../../lib/utils';
import { AttachmentChip } from '../attachment/attachment-chip';
import { AttachmentStrip } from '../attachment/attachment-strip';
import { ReferenceAttachmentChip } from '../attachment/reference-attachment-chip';
import { useAttachmentChipMenu } from '../attachment/use-attachment-chip-menu';
import { EigenLoader } from '../braket/eigen-loader';
import { ContextMenuAnchor, MenuSections } from '../context-menu';
import { DropdownMenuItem } from '../dropdown-menu';
import { FileActionMenuItems } from '../file-actions/file-action-menu-items';
import { useFileActionRunner } from '../file-actions/use-file-action-runner';
import { LoadingState } from '../layout/app/loading-state';
import { TooltipButton } from '../layout/toolbar/tooltip-button';
import { UserAvatar } from '../user/user-avatar';
import { InspectCard } from './inspect-card';
import { MessageEditor } from './message-editor';
import { RichContent } from './rich-content';

type ChatMessageListProps = {
    messages: readonly ChatMessage[];
    isLoading: boolean;
    currentUserEmail: string;
    ownerId?: string;
    mountId?: string;
    mediaFolderId?: string | null;
    className?: string;
    // Scrolls with the messages, above them. A list with a lead opens at the top, on the lead, not at the newest
    // message.
    lead?: ReactNode;
    emptyMessage?: string;
    hasOlderMessages?: boolean;
    isFetchingOlderMessages?: boolean;
    onLoadMore?: () => void;
    onEditMessage?: (message: ChatMessage) => void;
    onDeleteMessage?: (message: ChatMessage) => void;
    editingMessageId?: string | null;
    onSaveEdit?: (messageId: string, content: string) => void;
    onCancelEdit?: () => void;
    // The people the lists of the box a message is edited in offer.
    roomMembers?: readonly RoomMember[];
};

// The menu opens on a message, and on the attachment chip under the pointer when there is one.
type ChatMenuTarget = { message: ChatMessage; attachment?: FileSubject };

function isSameAuthorAndClose(prev: ChatMessage, curr: ChatMessage): boolean {
    if (prev.authorEmail !== curr.authorEmail) return false;
    const diff = new Date(curr.createdAt).getTime() - new Date(prev.createdAt).getTime();
    return diff < 5 * 60 * 1000;
}

export function ChatMessageList({
    messages,
    isLoading,
    currentUserEmail,
    ownerId,
    mountId,
    mediaFolderId,
    className,
    lead,
    emptyMessage = 'No messages yet. Start the conversation!',
    hasOlderMessages,
    isFetchingOlderMessages,
    onLoadMore,
    onEditMessage,
    onDeleteMessage,
    editingMessageId,
    onSaveEdit,
    onCancelEdit,
    roomMembers = [],
}: ChatMessageListProps) {
    const scrollRef = useRef<HTMLDivElement>(null);
    const lastMessageIdRef = useRef('');
    const isInitialLoadRef = useRef(true);
    const { subjectOf, subjectsOf } = useAttachmentSubjects(ownerId ?? '', mountId ?? '', mediaFolderId ?? '');

    // A right-click or a long press opens one shared menu. It holds the message's own actions, such as Edit and
    // Delete, and the file actions of the attachment chip under the pointer. The card dialog and the mail reader wire
    // their menus the same way.
    const toMenuTarget = useCallback(
        (chipKey: string | null, message: ChatMessage): ChatMenuTarget => ({ message, attachment: subjectOf(chipKey) }),
        [subjectOf],
    );
    const { contextMenu, bind } = useAttachmentChipMenu<ChatMenuTarget, ChatMessage>(toMenuTarget);

    const menuTarget = contextMenu.item;
    const menuSubjects = useMemo(() => subjectsOf(menuTarget?.message.attachments), [subjectsOf, menuTarget?.message]);
    // The chip's siblings are its own message's attachments, so a quick look from here keeps Save all.
    const runner = useFileActionRunner(menuTarget?.attachment ?? null, menuSubjects);

    // The hover bar and the menu both ask this for a message's actions, so they always offer the same ones.
    const getMessageActions = useCallback(
        (message: ChatMessage) => {
            const isOwn = message.authorEmail === currentUserEmail;
            const hasFileAttachments = !!message.attachments?.some((a) => typeof a === 'string');
            return {
                canSaveAttachments: hasFileAttachments && !!ownerId && !!mountId,
                // Only a plain message has its text to edit, not an emote or a whisper.
                canEdit: isOwn && message.type === 'message' && !!onEditMessage,
                canDelete: isOwn && !!onDeleteMessage,
            };
        },
        [currentUserEmail, ownerId, mountId, onEditMessage, onDeleteMessage],
    );

    const scrollToBottom = useCallback(() => {
        requestAnimationFrame(() => {
            const container = scrollRef.current;
            if (container) container.scrollTop = container.scrollHeight;
        });
    }, []);

    const opensAtTop = lead !== undefined;
    useEffect(() => {
        if (messages.length > 0 && isInitialLoadRef.current) {
            isInitialLoadRef.current = false;
            if (!opensAtTop) scrollToBottom();
        }
    }, [messages.length, opensAtTop, scrollToBottom]);

    // A new message at the end scrolls the list down when the user sent it or was near the bottom. The scroll handler
    // records whether the user was near the bottom. Measuring here would include the message just drawn, and a tall
    // one would push the distance past the limit, so the list would never scroll.
    const wasNearBottomRef = useRef(true);
    useEffect(() => {
        const lastMessage = messages[messages.length - 1];
        const lastId = lastMessage?.id ?? '';
        const prevLastId = lastMessageIdRef.current;
        lastMessageIdRef.current = lastId;

        if (!prevLastId || lastId === prevLastId) return;

        if (lastMessage?.authorEmail === currentUserEmail || wasNearBottomRef.current) {
            scrollToBottom();
        }
    }, [messages, currentUserEmail, scrollToBottom]);

    const onLoadMoreRef = useRef(onLoadMore);
    onLoadMoreRef.current = onLoadMore;

    const handleScroll = useCallback(() => {
        const container = scrollRef.current;
        if (!container) return;
        wasNearBottomRef.current = container.scrollHeight - container.scrollTop - container.clientHeight < 100;
        if (!onLoadMoreRef.current || !hasOlderMessages || isFetchingOlderMessages) return;
        if (container.scrollTop < 200) {
            onLoadMoreRef.current();
        }
    }, [hasOlderMessages, isFetchingOlderMessages]);

    useEffect(() => {
        const container = scrollRef.current;
        if (!container) return;
        container.addEventListener('scroll', handleScroll, { passive: true });
        return () => container.removeEventListener('scroll', handleScroll);
    }, [handleScroll]);

    const renderAttachments = (message: ChatMessage) => {
        if (!message.attachments || message.attachments.length === 0) return null;

        const fileNames = message.attachments.filter((a): a is string => typeof a === 'string');
        const references = message.attachments.filter(isAttachmentReference);

        if (fileNames.length === 0 && references.length === 0) return null;

        return (
            <AttachmentStrip className="mt-1">
                {ownerId &&
                    mountId &&
                    mediaFolderId &&
                    fileNames.map((name) => (
                        <AttachmentChip
                            key={name}
                            fileName={name}
                            ownerId={ownerId}
                            mountId={mountId}
                            mediaFolderId={mediaFolderId}
                            siblingFileNames={fileNames}
                        />
                    ))}
                {references.map((ref) => (
                    <ReferenceAttachmentChip key={ref.id} reference={ref} />
                ))}
            </AttachmentStrip>
        );
    };

    // The scroller is drawn while loading too, so the scroll listener finds it on mount.
    if (isLoading || messages.length === 0) {
        return (
            <div ref={scrollRef} className={cn('flex flex-col flex-1 overflow-y-auto relative', className)}>
                {lead}
                {isLoading ? (
                    <LoadingState />
                ) : (
                    emptyMessage && (
                        <div className="flex flex-1 items-center justify-center">
                            <p className="text-sm text-muted-foreground">{emptyMessage}</p>
                        </div>
                    )
                )}
            </div>
        );
    }

    const menuMessage = menuTarget?.message;
    const menuActions = menuMessage ? getMessageActions(menuMessage) : null;

    return (
        <div ref={scrollRef} className={cn('flex-1 overflow-y-auto relative', className)}>
            {lead}
            {isFetchingOlderMessages && (
                <div className="flex justify-center py-3">
                    <EigenLoader />
                </div>
            )}
            {messages.map((message, i) => {
                const isWhisper = message.type === 'whisper';
                const isEmote = message.type === 'emote';
                const isSystem = message.type === 'system';
                const isDeleted = !!message.deletedAt;
                if (isDeleted) return null;
                const prev = i > 0 ? messages[i - 1] : null;
                const grouped =
                    prev &&
                    !isSystem &&
                    !prev.deletedAt &&
                    prev.type !== 'system' &&
                    isSameAuthorAndClose(prev, message);

                if (isSystem) {
                    if (message.content.startsWith('inspect:')) {
                        const target = message.content.slice(8);
                        return (
                            <div key={message.id} className="flex gap-3 app-gutter-x py-2">
                                <div className="w-9 shrink-0" />
                                <InspectCard target={target} />
                            </div>
                        );
                    }
                    return (
                        <div key={message.id} className="flex gap-3 app-gutter-x py-2">
                            <div className="w-9 shrink-0" />
                            <p className="text-sm text-muted-foreground italic whitespace-pre-wrap">
                                {message.content}
                            </p>
                        </div>
                    );
                }

                const actions = getMessageActions(message);
                const hasActions = actions.canSaveAttachments || actions.canEdit || actions.canDelete;
                const actionProps = hasActions ? bind(message) : {};
                // A mouse user sees the bar while the pointer is over the message, and Tab reaches and shows it. Until
                // then it takes no click, so a click there lands on the message, even where the bar hangs over the
                // next one. A touch screen never shows it, since a long press opens the same actions in the menu.
                const hoverActions = hasActions ? (
                    <div className="absolute right-(--app-gutter-x) top-1 z-10 flex items-center rounded-md border bg-background shadow-sm pointer-events-none opacity-0 pointer-fine:group-hover:pointer-events-auto pointer-fine:group-hover:opacity-100 group-has-focus-visible:pointer-events-auto group-has-focus-visible:opacity-100">
                        {actions.canSaveAttachments && (
                            <TooltipButton
                                icon={Download}
                                tooltipText="Save attachments"
                                className="h-7 w-7"
                                preventFocusLoss
                                onClick={() => runner.openPicker(subjectsOf(message.attachments))}
                            />
                        )}
                        {actions.canEdit && onEditMessage && (
                            <TooltipButton
                                icon={Pencil}
                                tooltipText="Edit"
                                className="h-7 w-7"
                                preventFocusLoss
                                onClick={() => onEditMessage(message)}
                            />
                        )}
                        {actions.canDelete && onDeleteMessage && (
                            <TooltipButton
                                icon={Trash2}
                                tooltipText="Delete"
                                className="h-7 w-7"
                                preventFocusLoss
                                onClick={() => onDeleteMessage(message)}
                            />
                        )}
                    </div>
                ) : null;

                if (isEmote) {
                    return (
                        <div
                            key={message.id}
                            className={cn(
                                'group relative flex gap-3 app-gutter-x hover:bg-muted/50 transition-colors',
                                grouped ? 'py-1' : 'pt-3',
                            )}
                            {...actionProps}
                        >
                            <div className="w-9 shrink-0 pt-0.5">
                                {!grouped ? (
                                    <UserAvatar
                                        name={message.authorEmail}
                                        email={message.authorEmail}
                                        userId={message.authorEmail}
                                        size="sm"
                                    />
                                ) : (
                                    <div className="flex items-start justify-center">
                                        <span className="text-muted-foreground text-xs">✦</span>
                                    </div>
                                )}
                            </div>
                            <div className="flex-1 min-w-0 pb-1">
                                {!grouped && (
                                    <div className="flex items-baseline gap-2">
                                        <UserNameCard
                                            email={message.authorEmail}
                                            className="text-sm font-medium text-foreground"
                                        />
                                        <span className="text-xs text-muted-foreground">
                                            {formatDateTime(message.createdAt)}
                                        </span>
                                    </div>
                                )}
                                <RichContent
                                    text={message.content}
                                    className="text-sm text-muted-foreground italic whitespace-pre-wrap"
                                />
                                {renderAttachments(message)}
                            </div>
                            {hoverActions}
                        </div>
                    );
                }

                if (isWhisper) {
                    return (
                        <div
                            key={message.id}
                            className={cn(
                                'group relative flex gap-3 app-gutter-x hover:bg-primary/10 transition-colors bg-primary/5',
                                grouped ? 'pt-0.5' : 'pt-3',
                            )}
                            {...actionProps}
                        >
                            <div className="w-9 shrink-0 pt-0.5">
                                {!grouped && (
                                    <UserAvatar
                                        name={message.authorEmail}
                                        email={message.authorEmail}
                                        userId={message.authorEmail}
                                        size="sm"
                                    />
                                )}
                            </div>
                            <div className="flex-1 min-w-0 pb-1">
                                {!grouped && (
                                    <div className="flex items-baseline gap-2">
                                        <UserNameCard
                                            email={message.authorEmail}
                                            className="text-sm font-medium text-foreground"
                                        />
                                        <span className="text-xs text-muted-foreground">
                                            {formatDateTime(message.createdAt)}
                                        </span>
                                        <span className="text-xs text-primary font-medium italic">whisper</span>
                                    </div>
                                )}
                                <RichContent
                                    text={message.content}
                                    className="text-sm text-muted-foreground italic whitespace-pre-wrap break-words"
                                />
                                {renderAttachments(message)}
                            </div>
                            {hoverActions}
                        </div>
                    );
                }

                return (
                    <div
                        key={message.id}
                        className={cn(
                            'group relative flex gap-3 app-gutter-x hover:bg-muted/50 transition-colors',
                            grouped ? 'pt-0.5' : 'pt-3',
                        )}
                        {...actionProps}
                    >
                        <div className="w-9 shrink-0 pt-0.5">
                            {!grouped && (
                                <UserAvatar
                                    name={message.authorEmail}
                                    email={message.authorEmail}
                                    userId={message.authorEmail}
                                    size="sm"
                                />
                            )}
                        </div>
                        <div className="flex-1 min-w-0 pb-1">
                            {!grouped && (
                                <div className="flex items-baseline gap-2">
                                    <UserNameCard
                                        email={message.authorEmail}
                                        className="text-sm font-medium text-foreground"
                                    />
                                    <span className="text-xs text-muted-foreground">
                                        {formatDateTime(message.createdAt)}
                                    </span>
                                    {message.editedAt && (
                                        <span className="text-xs text-muted-foreground">(edited)</span>
                                    )}
                                </div>
                            )}
                            {editingMessageId === message.id && onSaveEdit && onCancelEdit ? (
                                <MessageEdit
                                    message={message}
                                    roomMembers={roomMembers}
                                    currentUserEmail={currentUserEmail}
                                    onSave={(content) => onSaveEdit(message.id, content)}
                                    onCancel={onCancelEdit}
                                />
                            ) : (
                                <>
                                    <RichContent
                                        text={message.content}
                                        className="text-sm text-foreground whitespace-pre-wrap break-words"
                                    />
                                    {renderAttachments(message)}
                                </>
                            )}
                        </div>
                        {hoverActions}
                    </div>
                );
            })}
            <div className="h-3" />
            <ContextMenuAnchor contextMenu={contextMenu} className="min-w-[180px]">
                {menuMessage && (
                    <MenuSections
                        open={runner.subject && <FileActionMenuItems runner={runner} group="open" />}
                        create={
                            menuActions?.canEdit &&
                            onEditMessage && (
                                <DropdownMenuItem
                                    onClick={() => {
                                        onEditMessage(menuMessage);
                                        contextMenu.close();
                                    }}
                                >
                                    <Pencil className="h-4 w-4" /> Edit
                                </DropdownMenuItem>
                            )
                        }
                        convert={runner.subject && <FileActionMenuItems runner={runner} group="convert" />}
                        output={
                            <>
                                {runner.subject && <FileActionMenuItems runner={runner} group="output" />}
                                {menuActions?.canSaveAttachments && (
                                    <DropdownMenuItem
                                        onClick={() => {
                                            runner.openPicker(menuSubjects);
                                            contextMenu.close();
                                        }}
                                    >
                                        <Download className="h-4 w-4" /> Save attachments
                                    </DropdownMenuItem>
                                )}
                            </>
                        }
                        destructive={
                            menuActions?.canDelete &&
                            onDeleteMessage && (
                                <DropdownMenuItem
                                    variant="destructive"
                                    onClick={() => {
                                        onDeleteMessage(menuMessage);
                                        contextMenu.close();
                                    }}
                                >
                                    <Trash2 className="h-4 w-4" /> Delete
                                </DropdownMenuItem>
                            )
                        }
                    />
                )}
            </ContextMenuAnchor>
            {runner.dialogs}
        </div>
    );
}

// Enter saves, Esc cancels only this edit, even inside a dialog such as a card's, and leaving the box unchanged
// cancels too.
function MessageEdit({
    message,
    roomMembers,
    currentUserEmail,
    onSave,
    onCancel,
}: {
    message: ChatMessage;
    roomMembers: readonly RoomMember[];
    currentUserEmail: string;
    onSave: (content: string) => void;
    onCancel: () => void;
}) {
    const [content, setContent] = useState(message.content);

    const handleSave = () => {
        const trimmed = content.trim();
        if (trimmed && trimmed !== message.content) onSave(trimmed);
        else onCancel();
    };

    return (
        <div className="relative flex items-end gap-2">
            <MessageEditor
                label="Edit message"
                initialText={message.content}
                roomMembers={roomMembers}
                currentUserEmail={currentUserEmail}
                autoFocus
                onChange={setContent}
                onSubmit={handleSave}
                onEscape={onCancel}
                onBlur={() => {
                    if (content.trim() === message.content) onCancel();
                }}
            />
            <TooltipButton icon={Check} tooltipText="Save" className="h-8 w-8" preventFocusLoss onClick={handleSave} />
            <TooltipButton icon={X} tooltipText="Cancel" className="h-8 w-8" preventFocusLoss onClick={onCancel} />
        </div>
    );
}
