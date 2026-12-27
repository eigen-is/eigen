// A chat's messages, oldest at the top: each with its author, shown by reference, its time and its attachments, and,
// for the one being edited, the message box in its place. A message's own actions, such as Edit and Delete on the
// viewer's own messages, sit in a bar shown on hover and in the menu a right-click or a long press opens. The list
// scrolls to a new message at the end, keeps the newest in view as its box changes size, asks for older ones near the
// top and keeps the reader's place as they land. Its caller, such as the chat page or a comment thread, passes the
// messages and handlers, may put content above them, such as a comment's card, and may ask for one message to be shown.

import { formatDateTime } from '@workspace/lib/date';
import { useAttachmentSubjects } from '@workspace/lib/drive';
import type { ChatMessage, RoomMember } from '@workspace/lib/types/chat';
import { isAttachmentReference } from '@workspace/lib/types/chat';
import type { FileSubject } from '@workspace/lib/types/file-subject';
import type { Reference } from '@workspace/lib/types/owner';
import { parseReference } from '@workspace/lib/types/owner';
import { UserNameCard } from '@workspace/ui/components/user/user-name-card';
import { Check, Download, Pencil, Trash2, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
    viewer: Reference | undefined;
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
    // Scrolled to the middle and flashed once. A new object asks again, also for the same message.
    messageToShow?: { id: string } | null;
    onEditMessage?: (messageId: string) => void;
    onDeleteMessage?: (message: ChatMessage) => void;
    editingMessageId?: string | null;
    onSaveEdit?: (messageId: string, content: string) => void;
    onCancelEdit?: () => void;
    roomMembers: readonly RoomMember[];
};

// The menu opens on a message, and on the attachment chip under the pointer when there is one.
type ChatMenuTarget = { message: ChatMessage; attachment?: FileSubject };

type MessageActions = { canSaveAttachments: boolean; canEdit: boolean; canDelete: boolean };

function isSameAuthorAndClose(prev: ChatMessage, curr: ChatMessage): boolean {
    if (prev.author !== curr.author) return false;
    return curr.createdAt.getTime() - prev.createdAt.getTime() < 5 * 60 * 1000;
}

function isNearBottom(container: HTMLElement): boolean {
    return container.scrollHeight - container.scrollTop - container.clientHeight < 100;
}

export function ChatMessageList({
    messages,
    isLoading,
    viewer,
    ownerId,
    mountId,
    mediaFolderId,
    className,
    lead,
    emptyMessage = 'No messages yet. Start the conversation!',
    hasOlderMessages,
    isFetchingOlderMessages,
    onLoadMore,
    messageToShow,
    onEditMessage,
    onDeleteMessage,
    editingMessageId,
    onSaveEdit,
    onCancelEdit,
    roomMembers,
}: ChatMessageListProps) {
    const scrollRef = useRef<HTMLDivElement>(null);
    const lastMessageIdRef = useRef('');
    const isInitialLoadRef = useRef(true);
    const { subjectOf, subjectsOf } = useAttachmentSubjects(ownerId ?? '', mountId ?? '', mediaFolderId ?? '');

    // A right-click or a long press opens one shared menu. It holds the message's own actions, such as Edit and
    // Delete, and the file actions of the attachment chip under the pointer.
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
        (message: ChatMessage): MessageActions => {
            const isOwn = message.author === viewer;
            const hasFileAttachments = !!message.attachments?.some((a) => typeof a === 'string');
            return {
                canSaveAttachments: hasFileAttachments && !!ownerId && !!mountId,
                canEdit: isOwn && message.type === 'message' && !!onEditMessage,
                canDelete: isOwn && !!onDeleteMessage,
            };
        },
        [viewer, ownerId, mountId, onEditMessage, onDeleteMessage],
    );

    const { openPicker } = runner;
    const saveAttachments = useCallback(
        (message: ChatMessage) => openPicker(subjectsOf(message.attachments)),
        [openPicker, subjectsOf],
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
    // measures that, because here the distance would include the new message, and a tall one would never scroll.
    const wasNearBottomRef = useRef(true);
    useEffect(() => {
        const lastMessage = messages[messages.length - 1];
        const lastId = lastMessage?.id ?? '';
        const prevLastId = lastMessageIdRef.current;
        lastMessageIdRef.current = lastId;

        if (!prevLastId || lastId === prevLastId) return;

        if (lastMessage?.author === viewer || wasNearBottomRef.current) {
            scrollToBottom();
        }
    }, [messages, viewer, scrollToBottom]);

    // The message to show waits here for its row, and on a phone for the column that hides the list to close.
    const waitingToShowRef = useRef<string | null>(null);
    useEffect(() => {
        waitingToShowRef.current = messageToShow?.id ?? null;
    }, [messageToShow]);
    const showWaiting = useCallback(() => {
        const container = scrollRef.current;
        const id = waitingToShowRef.current;
        const row = id && container?.querySelector(`[data-message-id="${id}"]`);
        if (!container || !row || container.clientHeight === 0) return;
        waitingToShowRef.current = null;
        row.scrollIntoView({ block: 'center' });
        wasNearBottomRef.current = isNearBottom(container);
        // Measuring between the two makes the browser start the animation again.
        row.classList.remove('eigen-row-flash');
        row.getBoundingClientRect();
        row.classList.add('eigen-row-flash');
        row.addEventListener('animationend', () => row.classList.remove('eigen-row-flash'), { once: true });
    }, []);
    // In a frame of its own, after the one a scroll to the newest message asked for in the same render.
    useEffect(() => {
        if (messageToShow && messages.length > 0) requestAnimationFrame(showWaiting);
    }, [messageToShow, messages, showWaiting]);

    // A reader at the newest message stays there as the box changes size, such as beside a column that opens. A list
    // hidden on a phone has no box.
    const boxRef = useRef({ width: 0, height: 0 });
    useEffect(() => {
        const container = scrollRef.current;
        if (!container) return;
        const observer = new ResizeObserver(() => {
            if (container.clientHeight === 0) return;
            boxRef.current = { width: container.clientWidth, height: container.clientHeight };
            showWaiting();
            if (wasNearBottomRef.current && !opensAtTop) container.scrollTop = container.scrollHeight;
        });
        observer.observe(container);
        return () => observer.disconnect();
    }, [opensAtTop, showWaiting]);

    const onLoadMoreRef = useRef(onLoadMore);
    onLoadMoreRef.current = onLoadMore;

    const handleScroll = useCallback(() => {
        const container = scrollRef.current;
        if (!container) return;
        // The browser scrolls a box that changes size before the observer hears of it, and that is not the reader.
        const box = boxRef.current;
        if (container.clientWidth !== box.width || container.clientHeight !== box.height) return;
        wasNearBottomRef.current = isNearBottom(container);
        if (!onLoadMoreRef.current || !hasOlderMessages || isFetchingOlderMessages) return;
        if (container.scrollTop < 200) {
            onLoadMoreRef.current();
        }
    }, [hasOlderMessages, isFetchingOlderMessages]);

    // The render that brings an older page measures the scroller before React changes the DOM, so the layout effect
    // can keep the message being read in place by adding what grew above it.
    const oldestId = messages[0]?.id;
    const beforeOlderRef = useRef({ oldestId, scrollTop: 0, scrollHeight: 0 });
    if (beforeOlderRef.current.oldestId !== oldestId) {
        const container = scrollRef.current;
        beforeOlderRef.current = {
            oldestId: beforeOlderRef.current.oldestId,
            scrollTop: container?.scrollTop ?? 0,
            scrollHeight: container?.scrollHeight ?? 0,
        };
    }
    useLayoutEffect(() => {
        const before = beforeOlderRef.current;
        beforeOlderRef.current = { ...before, oldestId };
        const container = scrollRef.current;
        if (!container || before.oldestId === oldestId || !messages.some((m) => m.id === before.oldestId)) return;
        container.scrollTop = before.scrollTop + container.scrollHeight - before.scrollHeight;
    }, [oldestId, messages]);

    useEffect(() => {
        const container = scrollRef.current;
        if (!container) return;
        container.addEventListener('scroll', handleScroll, { passive: true });
        return () => container.removeEventListener('scroll', handleScroll);
    }, [handleScroll]);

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

    // A deleted message shows nothing, so the messages around it group as if it was never there.
    const shownMessages = messages.filter((message) => !message.deletedAt);
    const menuMessage = menuTarget?.message;
    const menuActions = menuMessage ? getMessageActions(menuMessage) : null;

    return (
        <div ref={scrollRef} className={cn('flex-1 overflow-y-auto relative', className)}>
            {lead}
            {isFetchingOlderMessages && (
                <div className="eigen-late sticky top-0 z-10 flex justify-center py-3">
                    <EigenLoader />
                </div>
            )}
            {shownMessages.map((message, i) => {
                const prev = i > 0 ? shownMessages[i - 1] : null;
                return (
                    <div key={message.id} data-message-id={message.id}>
                        <MessageRow
                            message={message}
                            grouped={!!prev && prev.type !== 'system' && isSameAuthorAndClose(prev, message)}
                            ownerId={ownerId}
                            mountId={mountId}
                            mediaFolderId={mediaFolderId}
                            bindMenu={bind}
                            getMessageActions={getMessageActions}
                            onSaveAttachments={saveAttachments}
                            onEditMessage={onEditMessage}
                            onDeleteMessage={onDeleteMessage}
                            editBox={
                                editingMessageId === message.id &&
                                onSaveEdit &&
                                onCancelEdit && (
                                    <MessageEdit
                                        message={message}
                                        roomMembers={roomMembers}
                                        viewer={viewer}
                                        onSave={(content) => onSaveEdit(message.id, content)}
                                        onCancel={onCancelEdit}
                                    />
                                )
                            }
                        />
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
                                        onEditMessage(menuMessage.id);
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
                                            saveAttachments(menuMessage);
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

type MessageRowProps = Pick<
    ChatMessageListProps,
    'ownerId' | 'mountId' | 'mediaFolderId' | 'onEditMessage' | 'onDeleteMessage'
> & {
    message: ChatMessage;
    // Follows a message by the same author closely, so it shows no name or avatar of its own.
    grouped: boolean;
    bindMenu: ReturnType<typeof useAttachmentChipMenu<ChatMenuTarget, ChatMessage>>['bind'];
    getMessageActions: (message: ChatMessage) => MessageActions;
    onSaveAttachments: (message: ChatMessage) => void;
    // Takes the place of the message's text while it is edited.
    editBox: ReactNode;
};

// The React Compiler skips the list, which reads refs in render. As a component of its own a row is compiled, so it
// draws again only when its own props change.
function MessageRow({
    message,
    grouped,
    ownerId,
    mountId,
    mediaFolderId,
    bindMenu,
    getMessageActions,
    onSaveAttachments,
    onEditMessage,
    onDeleteMessage,
    editBox,
}: MessageRowProps) {
    const renderAttachments = () => {
        if (!message.attachments) return null;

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

    if (message.type === 'system') {
        if (message.content.startsWith('inspect:')) {
            const target = parseReference(message.content.slice('inspect:'.length))?.ref;
            return (
                <div className="flex gap-3 app-gutter-x py-2">
                    <div className="w-9 shrink-0" />
                    <InspectCard target={target} />
                </div>
            );
        }
        return (
            <div className="flex gap-3 app-gutter-x py-2">
                <div className="w-9 shrink-0" />
                <p className="text-sm text-muted-foreground italic whitespace-pre-wrap">{message.content}</p>
            </div>
        );
    }

    const actions = getMessageActions(message);
    const hasActions = actions.canSaveAttachments || actions.canEdit || actions.canDelete;
    const actionProps = hasActions ? bindMenu(message) : {};
    // The bar takes no click until the pointer is over the message or Tab reaches it, so a click lands on the message,
    // even where the bar hangs over the next one. Touch has the long-press menu instead.
    const hoverActions = hasActions ? (
        <div className="absolute right-(--app-gutter-x) top-1 z-10 flex items-center rounded-md border bg-background shadow-sm pointer-events-none opacity-0 pointer-fine:group-hover:pointer-events-auto pointer-fine:group-hover:opacity-100 group-has-focus-visible:pointer-events-auto group-has-focus-visible:opacity-100">
            {actions.canSaveAttachments && (
                <TooltipButton
                    icon={Download}
                    tooltipText="Save attachments"
                    className="h-7 w-7"
                    preventFocusLoss
                    onClick={() => onSaveAttachments(message)}
                />
            )}
            {actions.canEdit && onEditMessage && (
                <TooltipButton
                    icon={Pencil}
                    tooltipText="Edit"
                    className="h-7 w-7"
                    preventFocusLoss
                    onClick={() => onEditMessage(message.id)}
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

    const header = !grouped && (
        <div className="flex items-baseline gap-2">
            <UserNameCard reference={message.author} className="text-sm font-medium text-foreground" />
            <span className="text-xs text-muted-foreground">{formatDateTime(message.createdAt)}</span>
            {message.type === 'whisper' && <span className="text-xs text-primary font-medium italic">whisper</span>}
            {message.editedAt && <span className="text-xs text-muted-foreground">(edited)</span>}
        </div>
    );

    if (message.type === 'emote') {
        return (
            <div
                className={cn('group relative flex gap-3 app-gutter-x hover:bg-muted/50', grouped ? 'py-1' : 'pt-3')}
                {...actionProps}
            >
                <div className="w-9 shrink-0 pt-0.5">
                    {!grouped ? (
                        <UserAvatar reference={message.author} size="sm" />
                    ) : (
                        <div className="flex items-start justify-center">
                            <span className="text-muted-foreground text-xs">✦</span>
                        </div>
                    )}
                </div>
                <div className="flex-1 min-w-0 pb-1">
                    {header}
                    <RichContent
                        text={message.content}
                        plainNames
                        className="text-sm text-muted-foreground italic whitespace-pre-wrap"
                    />
                    {renderAttachments()}
                </div>
                {hoverActions}
            </div>
        );
    }

    if (message.type === 'whisper') {
        return (
            <div
                className={cn(
                    'group relative flex gap-3 app-gutter-x hover:bg-primary/10 bg-primary/5',
                    grouped ? 'pt-0.5' : 'pt-3',
                )}
                {...actionProps}
            >
                <div className="w-9 shrink-0 pt-0.5">
                    {!grouped && <UserAvatar reference={message.author} size="sm" />}
                </div>
                <div className="flex-1 min-w-0 pb-1">
                    {header}
                    <RichContent
                        text={message.content}
                        className="text-sm text-muted-foreground italic whitespace-pre-wrap break-words"
                    />
                    {renderAttachments()}
                </div>
                {hoverActions}
            </div>
        );
    }

    return (
        <div
            className={cn('group relative flex gap-3 app-gutter-x hover:bg-muted/50', grouped ? 'pt-0.5' : 'pt-3')}
            {...actionProps}
        >
            <div className="w-9 shrink-0 pt-0.5">{!grouped && <UserAvatar reference={message.author} size="sm" />}</div>
            <div className="flex-1 min-w-0 pb-1">
                {header}
                {editBox || (
                    <>
                        <RichContent
                            text={message.content}
                            className="text-sm text-foreground whitespace-pre-wrap break-words"
                        />
                        {renderAttachments()}
                    </>
                )}
            </div>
            {!editBox && hoverActions}
        </div>
    );
}

// Enter saves, Esc cancels only this edit, even inside a dialog such as a card's, and leaving the box unchanged
// cancels too.
function MessageEdit({
    message,
    roomMembers,
    viewer,
    onSave,
    onCancel,
}: {
    message: ChatMessage;
    roomMembers: readonly RoomMember[];
    viewer: Reference | undefined;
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
                viewer={viewer}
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
