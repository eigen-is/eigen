// The query keys of chat rooms and comment threads, and the invalidations the chat hooks and the SSE handlers call
// when a message, a thread or a room's sharing changes, such as appendNewMessages after a post, which reads only what
// came after the room's newest loaded message. Every key starts with the owner, so personal and team chats keep apart.

import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import { chatApi } from '@workspace/lib/api';
import type { ChatMessage } from '@workspace/lib/types/chat';

export const MESSAGE_PAGE_SIZE = 50;

export const chatKeys = {
    all: ['chat'] as const,
    owner: (ownerId: string) => [...chatKeys.all, ownerId] as const,
    messages: (ownerId: string, mountId: string, chatId: string) =>
        [...chatKeys.owner(ownerId), 'messages', mountId, chatId] as const,
    byMembersAll: (ownerId: string) => [...chatKeys.owner(ownerId), 'by-members'] as const,
    // Sorted, so member order doesn't split the cache entry. A person's id keeps its case.
    byMembers: (ownerId: string, members: readonly string[]) =>
        [...chatKeys.byMembersAll(ownerId), members.toSorted()] as const,
};

export const commentKeys = {
    all: ['comments'] as const,
    owner: (ownerId: string) => [...commentKeys.all, ownerId] as const,
    container: (ownerId: string, mountId: string, containerId: string) =>
        [...commentKeys.owner(ownerId), mountId, containerId] as const,
    list: (ownerId: string, mountId: string, containerId: string) =>
        [...commentKeys.container(ownerId, mountId, containerId), 'list'] as const,
};

export function invalidateMessages(queryClient: QueryClient, ownerId: string, mountId: string, chatId: string): void {
    queryClient.invalidateQueries({ queryKey: chatKeys.messages(ownerId, mountId, chatId) });
}

// One read of the messages after the newest loaded one, appended to the newest page, instead of a reload of every
// loaded page. It reloads instead when the answer can't stand for the rest: a full page may leave a gap, a failed read
// may mean the anchor is gone, and a read of the room still in flight would land over the append with the pages it
// took. It never rejects, as a post that was stored must not read as failed.
export async function appendNewMessages(
    queryClient: QueryClient,
    ownerId: string,
    mountId: string,
    chatId: string,
): Promise<void> {
    const queryKey = chatKeys.messages(ownerId, mountId, chatId);
    const anchor = queryClient.getQueryData<InfiniteData<ChatMessage[]>>(queryKey)?.pages[0]?.at(-1);
    const newer = anchor && (await readMessagesAfter(ownerId, mountId, chatId, anchor.id));
    if (!newer || newer.length === MESSAGE_PAGE_SIZE || queryClient.isFetching({ queryKey }) > 0) {
        return invalidateMessages(queryClient, ownerId, mountId, chatId);
    }
    queryClient.setQueryData<InfiniteData<ChatMessage[]>>(queryKey, (data) => {
        if (!data) return data;
        const [newest = [], ...older] = data.pages;
        const known = new Set(newest.map((message) => message.id));
        const added = newer.filter((message) => !known.has(message.id));
        return added.length > 0 ? { ...data, pages: [[...newest, ...added], ...older] } : data;
    });
}

// Eden answers a refused read and an unreachable server as an error, but a connection that drops halfway through the
// body throws, so both come back as no answer.
async function readMessagesAfter(
    ownerId: string,
    mountId: string,
    chatId: string,
    after: string,
): Promise<ChatMessage[] | undefined> {
    try {
        const response = await chatApi({ ownerId })({ mountId })({ chatId }).messages.get({
            query: { after, limit: MESSAGE_PAGE_SIZE },
        });
        return response.error ? undefined : response.data;
    } catch {
        return undefined;
    }
}

// A match depends on sharing, folders and the trash, which drive events change, so a cached lookup would otherwise
// offer a trashed or re-shared chat until it goes stale.
export function invalidateChatMatches(queryClient: QueryClient, ownerId: string): void {
    queryClient.invalidateQueries({ queryKey: chatKeys.byMembersAll(ownerId) });
}

export function invalidateComments(
    queryClient: QueryClient,
    ownerId: string,
    mountId: string,
    containerId: string,
): void {
    queryClient.invalidateQueries({ queryKey: commentKeys.container(ownerId, mountId, containerId) });
}
