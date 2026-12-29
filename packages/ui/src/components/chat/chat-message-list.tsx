// A chat's messages, oldest at the top, each with its author, time and attachments, and a hover bar and a menu for its
// own actions, such as Edit, which puts the message box in its place. The list keeps the reader at the newest message or
// at the one they are reading as messages come and its box changes, and asks for older ones near the top. The chat page
// and a comment's thread draw it; a caller may put content above the messages, or ask for one message to be shown.

import { rethrowUntoasted } from '@workspace/lib/api-error';
import { formatDateTime } from '@workspace/lib/date';
import { useAttachmentSubjects } from '@workspace/lib/drive';
import type { ChatMessage, RoomMember } from '@workspace/lib/types/chat';
import { isAttachmentReference } from '@workspace/lib/types/chat';
import type { FileSubject } from '@workspace/lib/types/file-subject';
import type { Reference } from '@workspace/lib/types/owner';
import { parseReference } from '@workspace/lib/types/owner';
import { UserNameCard } from '@workspace/ui/components/user/user-name-card';
import { Check, Download, Pencil, Trash2, X } from 'lucide-react';
import type { ReactNode, UIEvent } from 'react';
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
import { LoadErrorState } from '../layout/app/error-state';
import { LoadingState } from '../layout/app/loading-state';
import { TooltipButton } from '../layout/toolbar/tooltip-button';
import { UserAvatar } from '../user/user-avatar';
import { InspectCard } from './inspect-card';
import { MessageEditor } from './message-editor';
import { RichContent } from './rich-content';

type ChatMessageListProps = {
    messages: readonly ChatMessage[];
    isLoading: boolean;
    // Why the chat's messages did not load. The chat's own answers, such as the one to /help, still show.
    error: Error | null;
    viewer: Reference | undefined;
    ownerId?: string;
    mountId?: string;
    mediaFolderId?: string | null;
    className?: string;
    // Scrolls with the messages, above them. A list with a lead opens at the top, not at the newest message.
    lead?: ReactNode;
    emptyMessage?: string;
    hasOlderMessages?: boolean;
    isFetchingOlderMessages?: boolean;
    onLoadMore?: () => void;
    // Scrolled to the middle and marked for a moment. A new object asks again, also for the same message.
    messageToShow?: { id: string } | null;
    onEditMessage?: (messageId: string) => void;
    onDeleteMessage?: (message: ChatMessage) => void;
    editingMessageId?: string | null;
    onSaveEdit?: (messageId: string, content: string) => Promise<void>;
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

// The reader is near the newest message, that many pixels above the end, or on the row at the top of the view, scrolled
// that many pixels into it. Null while the lead is at the top, where nothing moves them.
type Place = { toEnd: number } | { row: HTMLElement; into: number } | null;

function measurePlace(container: HTMLElement): Place {
    const toEnd = container.scrollHeight - container.clientHeight - container.scrollTop;
    if (toEnd < 100) return { toEnd };
    // Below 0 while Safari bounces at the top.
    const top = Math.max(0, container.scrollTop);
    const rows = [...container.querySelectorAll<HTMLElement>('[data-message-id]')];
    const row = rows.findLast(({ offsetTop }) => offsetTop <= top);
    return row ? { row, into: top - row.offsetTop } : null;
}

export function ChatMessageList({
    messages,
    isLoading,
    error,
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
    const { subjectOf, subjectsOf } = useAttachmentSubjects(ownerId ?? '', mountId ?? '', mediaFolderId ?? '');

    const toMenuTarget = useCallback(
        (chipKey: string | null, message: ChatMessage): ChatMenuTarget => ({ message, attachment: subjectOf(chipKey) }),
        [subjectOf],
    );
    const { contextMenu, bind } = useAttachmentChipMenu<ChatMenuTarget, ChatMessage>(toMenuTarget);

    const menuTarget = contextMenu.item;
    const menuSubjects = useMemo(() => subjectsOf(menuTarget?.message.attachments), [subjectsOf, menuTarget?.message]);
    // The chip's siblings are its own message's attachments, so a quick look from here keeps Save all.
    const runner = useFileActionRunner(menuTarget?.attachment ?? null, menuSubjects);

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

    const placeRef = useRef<Place>(lead === undefined ? { toEnd: 0 } : null);
    const boxRef = useRef({ width: 0, height: 0 });
    const shownRef = useRef<ChatMessageListProps['messageToShow']>(null);
    // `times` keys the mark, so asking again while it shows starts its fade again.
    const [mark, setMark] = useState<{ id: string; times: number } | null>(null);
    // Scrolls to the message asked for once its row is here, else back to the reader's place. It runs as the messages or
    // the box change, and a list hidden on a phone has no box, so that one settles as it comes back.
    const settle = useCallback(() => {
        const container = scrollRef.current;
        if (!container || container.clientHeight === 0) return;
        boxRef.current = { width: container.clientWidth, height: container.clientHeight };
        const asked =
            messageToShow &&
            messageToShow !== shownRef.current &&
            container.querySelector(`[data-message-id="${messageToShow.id}"]`);
        if (asked) {
            shownRef.current = messageToShow;
            asked.scrollIntoView({ block: 'center' });
            placeRef.current = measurePlace(container);
            setMark((last) => ({ id: messageToShow.id, times: (last?.times ?? 0) + 1 }));
            return;
        }
        const place = placeRef.current;
        if (!place) return;
        if ('toEnd' in place) container.scrollTop = container.scrollHeight - container.clientHeight - place.toEnd;
        else if (place.row.isConnected) container.scrollTop = place.row.offsetTop + place.into;
    }, [messageToShow]);

    const seenRef = useRef<readonly ChatMessage[]>([]);
    useLayoutEffect(() => {
        const newest = messages.at(-1);
        const seen = seenRef.current;
        seenRef.current = messages;
        // Once the newest message is deleted, the one before it is the newest, and that one is not new.
        const isNew = seen.length > 0 && !seen.some(({ id }) => id === newest?.id);
        const follows = newest?.author === viewer || (placeRef.current && 'toEnd' in placeRef.current);
        if (isNew && follows) placeRef.current = { toEnd: 0 };
        settle();
    }, [messages, viewer, settle]);

    useEffect(() => {
        const container = scrollRef.current;
        if (!container) return;
        const observer = new ResizeObserver(settle);
        observer.observe(container);
        return () => observer.disconnect();
    }, [settle]);

    const handleScroll = (event: UIEvent<HTMLDivElement>) => {
        const container = event.currentTarget;
        // The browser scrolls a box that changes size before the observer runs, and that is not the reader.
        const box = boxRef.current;
        if (container.clientWidth !== box.width || container.clientHeight !== box.height) return;
        placeRef.current = measurePlace(container);
        if (container.scrollTop < 200 && hasOlderMessages && !isFetchingOlderMessages) onLoadMore?.();
    };

    // The scroller is drawn while loading too, so the observer finds it on mount.
    if (isLoading || messages.length === 0) {
        return (
            <div
                ref={scrollRef}
                onScroll={handleScroll}
                className={cn('flex flex-col flex-1 overflow-y-auto relative', className)}
            >
                {lead}
                {isLoading ? (
                    <LoadingState />
                ) : error ? (
                    <LoadErrorState what="messages" error={error} />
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
        <div ref={scrollRef} onScroll={handleScroll} className={cn('flex-1 overflow-y-auto relative', className)}>
            {lead}
            {error && <LoadErrorState what="messages" error={error} />}
            {isFetchingOlderMessages && (
                <div className="eigen-late sticky top-0 z-10 flex h-0 justify-center">
                    <div className="mt-2 flex h-8 items-center rounded-md border bg-background px-2 shadow-sm">
                        <EigenLoader />
                    </div>
                </div>
            )}
            {messages.map((message, i) => {
                const prev = i > 0 ? messages[i - 1] : null;
                return (
                    <div key={message.id} data-message-id={message.id} className="relative">
                        {mark?.id === message.id && (
                            <div
                                key={mark.times}
                                className="eigen-search-match eigen-search-fade pointer-events-none absolute inset-x-2 inset-y-0"
                                onAnimationEnd={() => setMark(null)}
                            />
                        )}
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
// cancels too. A save that fails leaves the box open with its text.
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
    onSave: (content: string) => Promise<void>;
    onCancel: () => void;
}) {
    const [content, setContent] = useState(message.content);

    const handleSave = () => {
        const trimmed = content.trim();
        if (trimmed && trimmed !== message.content) onSave(trimmed).catch(rethrowUntoasted);
        else onCancel();
    };

    return (
        <div className="relative flex items-end gap-2">
            <MessageEditor
                label="Edit message"
                initialText={message.content}
                roomMembers={roomMembers}
                viewer={viewer}
                offersCommands={false}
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
