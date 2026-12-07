// A mail sync broadcasts one mail:received per message, and a bulk move, delete or flag change one event per message,
// so during a burst the handler refetches the message lists, the search results and the unread counts once, after
// the burst. A deleted message takes its part previews with it.
import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { MAILBOX_INBOX } from '@workspace/lib/constants/mailboxes';
import { SSEventType } from '@workspace/lib/types/sse';
import { emailKeys, mailboxKeys } from '../../../core/mail/hooks/keys';
import { handleMailSSEvent } from '../../../core/mail/sse-handlers';
import { searchKeys } from '../../../core/search';

// Record every queryKey passed to invalidateQueries. Recipe: the drive sse-handlers test.
function trackingClient(): { queryClient: QueryClient; touched: readonly unknown[][] } {
    const queryClient = new QueryClient();
    const touched: unknown[][] = [];
    const invalidate = queryClient.invalidateQueries.bind(queryClient);
    queryClient.invalidateQueries = (filters?: { queryKey?: readonly unknown[] }) => {
        if (filters?.queryKey) touched.push([...filters.queryKey]);
        return invalidate(filters as never);
    };
    return { queryClient, touched };
}

function countKey(touched: readonly unknown[][], expected: readonly unknown[]): number {
    const wanted = JSON.stringify(expected);
    return touched.filter((key) => JSON.stringify(key) === wanted).length;
}

// The debounce is a trailing timer; the refetch lands after one window, not before it. The lists wait for the cancel
// of any fetch on its way, a promise.
async function settle(): Promise<void> {
    jest.advanceTimersByTime(400);
    await Promise.resolve();
    await Promise.resolve();
}

beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
});

describe('handleMailSSEvent — burst', () => {
    test('50 received messages refetch the message lists, the search and the unread counts once', async () => {
        const owner = 'owner-burst';
        const { queryClient, touched } = trackingClient();

        for (let i = 0; i < 50; i++) {
            const event = { type: SSEventType.MAIL_RECEIVED, mail: { messageId: `msg-${i}`, mailbox: MAILBOX_INBOX } };
            handleMailSSEvent(event, queryClient, owner);
        }

        expect(touched).toEqual([]);

        await settle();
        expect(countKey(touched, emailKeys.lists(owner))).toBe(1);
        expect(countKey(touched, searchKeys.owner(owner))).toBe(1);
        expect(countKey(touched, mailboxKeys.lists(owner))).toBe(1);
    });

    test('1000 moved messages refetch the message lists, the search and the unread counts once', async () => {
        const owner = 'owner-moved';
        const { queryClient, touched } = trackingClient();

        for (let i = 0; i < 1000; i++) {
            const mail = { messageId: `msg-${i}`, mailbox: MAILBOX_INBOX, toMailbox: 'Archive' };
            handleMailSSEvent({ type: SSEventType.MAIL_MOVED, mail }, queryClient, owner);
        }
        expect(touched).toEqual([]);

        await settle();
        expect(countKey(touched, emailKeys.lists(owner))).toBe(1);
        expect(countKey(touched, searchKeys.owner(owner))).toBe(1);
        expect(countKey(touched, mailboxKeys.lists(owner))).toBe(1);
    });

    test('moves, deletes and flag changes share one refetch', async () => {
        const owner = 'owner-mixed';
        const { queryClient, touched } = trackingClient();
        const types = [
            SSEventType.MAIL_MOVED,
            SSEventType.MAIL_DELETED,
            SSEventType.MAIL_READ_CHANGED,
            SSEventType.MAIL_FLAGS_CHANGED,
        ];

        for (const [i, type] of types.entries()) {
            handleMailSSEvent({ type, mail: { messageId: `msg-${i}`, mailbox: 'Archive' } }, queryClient, owner);
        }
        expect(countKey(touched, mailboxKeys.lists(owner))).toBe(0);

        await settle();
        expect(countKey(touched, emailKeys.lists(owner))).toBe(1);
        expect(countKey(touched, mailboxKeys.lists(owner))).toBe(1);
    });
});

// A sync that finds a flag changed on disk, such as a message read in another mail app, sends mail:flags-changed
// and never mail:read-changed, so the unread counts must follow that event too.
test('a flags change refetches the mailbox list with its unread counts', async () => {
    const owner = 'owner-flags';
    const { queryClient, touched } = trackingClient();

    const event = { type: SSEventType.MAIL_FLAGS_CHANGED, mail: { messageId: 'msg-1', mailbox: MAILBOX_INBOX } };
    handleMailSSEvent(event, queryClient, owner);

    await settle();
    expect(countKey(touched, mailboxKeys.lists(owner))).toBe(1);
});

// A part preview is the message's own cache: a reopened id must not show the part the deleted message had.
test('a deleted message takes its part previews with it', () => {
    const owner = 'owner-deleted';
    const queryClient = new QueryClient();
    const key = emailKeys.textPreview(owner, 'msg-1', 0);
    queryClient.setQueryData(key, { body: '<p>old</p>', mode: 'plaintext' });

    const event = { type: SSEventType.MAIL_DELETED, mail: { messageId: 'msg-1', mailbox: MAILBOX_INBOX } };
    handleMailSSEvent(event, queryClient, owner);

    expect(queryClient.getQueryData(key)).toBeUndefined();
});
