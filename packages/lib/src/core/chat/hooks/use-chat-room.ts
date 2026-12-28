// Everything a chat room view needs, in one hook: the messages in order, the members, the attachments waiting to be
// sent, the search for the message a file came with, and the send handler, which also runs slash commands such as /help
// or /invite. Such a command, run or refused, leaves the attachments waiting, and a send that fails takes its files
// back out of the chat. A typed whisper or an emote goes out as the box wrote it, its person a mention token, and the
// server parses it. A /reply goes to whoever last whispered to the viewer. A chat file and a comment thread on a
// document both render through it, each keyed by the chat's id, as its state is one room's.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { CONTAINER_MEDIA_FOLDER } from '../../../constants/container';
import type { AttachmentDraft, ChatMessage, RoomMember, SendOutcome } from '../../../types/chat';
import type { DrivePath } from '../../../types/drive';
import { stripEigenExtension } from '../../../types/drive';
import { readerRefs } from '../../../types/drive-access';
import type { Reference } from '../../../types/owner';
import { driveApi } from '../../api';
import { onMutationError } from '../../api-error';
import { useAuth, useMyReference } from '../../auth';
import { useCheckPermissions, useEffectiveMembers, useFolderContent, usePathInfo } from '../../drive';
import { usePeople } from '../../public';
import { COMMANDS_HELP, getLocalCommand, isUnknownCommand } from '../commands';
import { MESSAGE_PAGE_SIZE, THREAD_PAGE_SIZE } from './keys';
import { useDeleteMessage, useEditMessage, useInviteToChat, useMessages, usePostMessage } from './use-chat';
import { useAutoMarkChatRead } from './use-chat-unread';
import { useResolveAttachments, withDrivePicks } from './use-resolve-attachments';

export type ChatRoomState = {
    messages: readonly ChatMessage[];
    isLoading: boolean;
    // Why the messages, or the list of the chat's files, did not load. Null once there are some to show.
    messagesError: Error | null;
    filesError: Error | null;
    chatName: string;
    chatPath: DrivePath | null | undefined;
    roomMembers: readonly RoomMember[];
    readOnly: boolean;
    disabled: boolean;
    viewer: Reference | undefined;
    mediaFolderId: string | null;
    handleSendMessage: (rawContent: string, files?: readonly File[]) => Promise<SendOutcome>;
    handleEditMessage: (messageId: string, content: string) => Promise<ChatMessage>;
    handleDeleteMessage: (messageId: string) => Promise<{ success: boolean }>;
    hasOlderMessages: boolean;
    isFetchingOlderMessages: boolean;
    fetchOlderMessages: () => void;
    // The newest message that carries a file of the room's media folder. Null when none does, or the search was dropped.
    findMessageOf: (fileName: string) => Promise<string | null>;
    driveAttachments: readonly AttachmentDraft[];
    addDriveAttachments: (paths: readonly DrivePath[]) => void;
    removeDriveAttachment: (attachment: AttachmentDraft) => void;
};

// `containerPathId` is set for a comment thread. It is the document the thread comments on, and the
// thread's notifications are tagged with it. A standalone chat is tagged with itself.
export function useChatRoom(ownerId: string, mountId: string, chatId: string, containerPathId?: string): ChatRoomState {
    const { user } = useAuth();
    const viewer = useMyReference();

    const messagesQuery = useMessages(ownerId, mountId, chatId, containerPathId ? THREAD_PAGE_SIZE : MESSAGE_PAGE_SIZE);
    // A comment thread opens on its card, with its oldest reply right below, so it loads every reply without a scroll.
    // It asks once after each read that succeeds, so a failing one is not repeated without end.
    const { hasNextPage, fetchNextPage, dataUpdatedAt } = messagesQuery;
    useEffect(() => {
        if (containerPathId && hasNextPage && dataUpdatedAt) void fetchNextPage({ cancelRefetch: false });
    }, [containerPathId, hasNextPage, fetchNextPage, dataUpdatedAt]);
    // The pages come newest first, so they are reversed before flattening to read oldest first.
    const messages = useMemo(() => {
        const pages = messagesQuery.data?.pages ?? [];
        return [...pages].reverse().flat();
    }, [messagesQuery.data]);

    // The search that runs, so an older one, or one whose room the user left, stops.
    const searchRef = useRef<symbol | null>(null);
    useEffect(
        () => () => {
            searchRef.current = null;
        },
        [],
    );
    const findMessageOf = async (fileName: string): Promise<string | null> => {
        const search = Symbol(fileName);
        searchRef.current = search;
        let { data, hasNextPage } = messagesQuery;
        while (true) {
            for (const page of data?.pages ?? []) {
                const newest = page.findLast((msg) => msg.attachments?.includes(fileName));
                if (newest) return newest.id;
            }
            if (data && !hasNextPage) {
                toast('No message in this chat has this file.');
                return null;
            }
            // Joins a read that already runs, such as the room's first, rather than cancel it.
            const read = await messagesQuery.fetchNextPage({ cancelRefetch: false });
            if (searchRef.current !== search) return null;
            if (read.isError) {
                onMutationError(read.error);
                return null;
            }
            ({ data, hasNextPage } = read);
        }
    };

    const postMessage = usePostMessage(ownerId, mountId, chatId);
    const { data: chatPath } = usePathInfo(ownerId, mountId, chatId);
    const inviteToChat = useInviteToChat(ownerId, mountId, chatId);
    const deleteMessage = useDeleteMessage(ownerId, mountId, chatId);
    const editMessage = useEditMessage(ownerId, mountId, chatId);
    const { data: permissions } = useCheckPermissions(ownerId, mountId, chatId);
    const readOnly = permissions ? !permissions.canWrite : false;
    const { data: chatContents, error: chatContentsError } = useFolderContent(ownerId, mountId, chatId);

    const [localMessages, setLocalMessages] = useState<ChatMessage[]>([]);
    const [pendingDriveAttachments, setPendingDriveAttachments] = useState<AttachmentDraft[]>([]);
    const [sending, setSending] = useState(false);

    const chatName = chatPath ? stripEigenExtension(chatPath.name) : 'Chat';

    // The tag carries the chat's file name, not the stripped label the header shows.
    useAutoMarkChatRead(user?.id ?? '', containerPathId ?? chatId, containerPathId ? chatPath?.name : undefined);

    // A member shows once the lookup has answered for them, with the address it gives. Only a reader is in the chat.
    const { data: effectiveMembers } = useEffectiveMembers(ownerId, mountId, chatId);
    const memberRefs = useMemo(() => readerRefs(effectiveMembers ?? []), [effectiveMembers]);
    const people = usePeople(memberRefs);
    const roomMembers: RoomMember[] = useMemo(
        () =>
            memberRefs.flatMap((ref) => {
                const person = people[ref];
                return person ? [{ ref, email: person.resolvedEmail, displayName: person.displayName }] : [];
            }),
        [memberRefs, people],
    );

    // An answer of the browser's own, such as the list /help shows, is written as the user's.
    const addLocalMessage = useCallback(
        (content: string) => {
            if (!viewer) return;
            const msg: ChatMessage = {
                id: `local-${crypto.randomUUID()}`,
                author: viewer,
                type: 'system',
                content,
                attachments: null,
                whisperTo: null,
                replyTo: null,
                editedAt: null,
                createdAt: new Date(),
            };
            setLocalMessages((prev) => [...prev, msg]);
        },
        [viewer],
    );

    const mediaFolderId = chatContents?.find((item) => item.name === CONTAINER_MEDIA_FOLDER)?.id ?? null;
    const resolveAttachments = useResolveAttachments(ownerId, mountId, mediaFolderId);

    const addDriveAttachments = useCallback(
        (paths: readonly DrivePath[]) => setPendingDriveAttachments((prev) => withDrivePicks(prev, paths)),
        [],
    );

    const removeDriveAttachment = useCallback((attachment: AttachmentDraft) => {
        setPendingDriveAttachments((prev) => prev.filter((pending) => pending !== attachment));
    }, []);

    // Only a sent message takes the files. A refused command says why in the chat, and a send that fails rejects.
    const handleSendMessage = useCallback(
        async (rawContent: string, files?: readonly File[]): Promise<SendOutcome> => {
            if (!rawContent.trim() && (!files || files.length === 0) && pendingDriveAttachments.length === 0) {
                return 'refused';
            }

            if (isUnknownCommand(rawContent)) {
                addLocalMessage(`Unknown command: ${rawContent.split(' ')[0]}\nType /help to see available commands.`);
                return 'refused';
            }

            let message: { content: string; type?: 'whisper'; whisperTo?: Reference } = { content: rawContent };
            const local = getLocalCommand(rawContent);
            switch (local?.kind) {
                case 'error': {
                    addLocalMessage(local.error);
                    return 'refused';
                }
                case 'help': {
                    const lines = COMMANDS_HELP.map((c) => `  ${c.cmd}  —  ${c.desc}`).join('\n');
                    addLocalMessage(`Available commands:\n${lines}`);
                    return 'ran';
                }
                case 'inspect': {
                    addLocalMessage(`inspect:${local.target}`);
                    return 'ran';
                }
                case 'whoami': {
                    if (viewer) addLocalMessage(`inspect:${viewer}`);
                    return 'ran';
                }
                case 'invite': {
                    const result = await inviteToChat.mutateAsync({ member: local.target });
                    addLocalMessage(
                        result.alreadyHasAccess
                            ? `${local.target} already has access.`
                            : `You invited ${local.target}.`,
                    );
                    return 'ran';
                }
                case 'reply': {
                    const whisper = messages.findLast((msg) => msg.type === 'whisper' && msg.whisperTo === viewer);
                    if (!whisper) {
                        addLocalMessage('No one has whispered to you yet.');
                        return 'refused';
                    }
                    message = { content: local.content, type: 'whisper', whisperTo: whisper.author };
                }
            }

            setPendingDriveAttachments([]);
            setSending(true);
            const landed: string[] = [];
            try {
                const attachments = await resolveAttachments([...pendingDriveAttachments, ...(files ?? [])], (file) =>
                    landed.push(file.id),
                );
                await postMessage.mutateAsync({
                    ...message,
                    attachments: attachments.length > 0 ? attachments : undefined,
                });
                return 'sent';
            } catch (error) {
                // A document keeps the files of its threads. In a chat of its own the server refuses a file that a stored
                // message names after all, which the sender need not hear.
                if (landed.length > 0 && !containerPathId) {
                    await driveApi({ ownerId })({ mountId }).path.delete.post({ ids: landed });
                }
                setPendingDriveAttachments((next) => [...pendingDriveAttachments, ...next]);
                throw error;
            } finally {
                setSending(false);
            }
        },
        [
            ownerId,
            mountId,
            containerPathId,
            resolveAttachments,
            pendingDriveAttachments,
            postMessage.mutateAsync,
            inviteToChat.mutateAsync,
            addLocalMessage,
            messages,
            viewer,
        ],
    );

    const allMessages = useMemo(
        () => [...messages, ...localMessages].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
        [messages, localMessages],
    );

    const handleDeleteMessage = useCallback(
        (messageId: string) => deleteMessage.mutateAsync(messageId),
        [deleteMessage.mutateAsync],
    );

    const handleEditMessage = useCallback(
        (messageId: string, content: string) => editMessage.mutateAsync({ messageId, content }),
        [editMessage.mutateAsync],
    );

    return {
        messages: allMessages,
        isLoading: messagesQuery.isLoading,
        messagesError: messagesQuery.data ? null : messagesQuery.error,
        filesError: chatContents ? null : chatContentsError,
        chatName,
        chatPath,
        roomMembers,
        readOnly,
        // Until the media folder is known, a staged file has nowhere to go.
        disabled: sending || !mediaFolderId,
        viewer,
        mediaFolderId,
        handleSendMessage,
        handleEditMessage,
        handleDeleteMessage,
        hasOlderMessages: messagesQuery.hasNextPage,
        isFetchingOlderMessages: messagesQuery.isFetchingNextPage,
        // Joins a reload that already runs. Canceling it would keep a message on screen that was just deleted.
        fetchOlderMessages: () => void messagesQuery.fetchNextPage({ cancelRefetch: false }),
        findMessageOf,
        driveAttachments: pendingDriveAttachments,
        addDriveAttachments,
        removeDriveAttachment,
    };
}
