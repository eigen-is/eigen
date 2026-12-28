// The query keys of chat rooms and comment threads, and the invalidations the chat hooks and the SSE handlers call
// when a message, a thread or a room's sharing changes, such as appendNewMessages after a post. Every key starts with
// the owner, so personal and team chats keep apart.

import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import { chatApi } from '@workspace/lib/api';
import type { ChatMessage } from '@workspace/lib/types/chat';

export const MESSAGE_PAGE_SIZE = 50;
// The most one read may ask for, so nearly every comment thread loads in one.
export const THREAD_PAGE_SIZE = 200;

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

// One read of what came after the newest loaded message, appended, instead of a reload of every loaded page. It never
// rejects, as a post that was stored must not read as failed; an answer that can't stand for the rest reloads instead.
export async function appendNewMessages(
    queryClient: QueryClient,
    ownerId: string,
    mountId: string,
    chatId: string,
): Promise<void> {
    const queryKey = chatKeys.messages(ownerId, mountId, chatId);
    const query = queryClient.getQueryCache().find<InfiniteData<ChatMessage[]>>({ queryKey, exact: true });
    const anchor = query?.getObserversCount() ? query.state.data?.pages[0]?.at(-1) : undefined;
    // A connection that drops halfway through the body throws rather than answering an error.
    const response =
        anchor &&
        (await chatApi({ ownerId })({ mountId })({ chatId })
            .messages.get({ query: { after: anchor.id, limit: MESSAGE_PAGE_SIZE } })
            .catch(() => undefined));
    const newer = response && !response.error ? response.data : undefined;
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
