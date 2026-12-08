// A CardDAV bulk sync broadcasts one contacts:contact-* per card, so the handler's job during a burst is to
// refetch the list once, and the batched contacts:changed a whole-file import sends instead has to reach the
// very same keys. A label rename or delete refetches the labels at once and the cards through the same debounce,
// so it never brings back the rows a bulk delete of this tab is still waiting on.
import { describe, expect, jest, test } from 'bun:test';
import { MutationObserver, QueryClient } from '@tanstack/react-query';
import { SSEventType } from '@workspace/lib/types/sse';
import { contactKeys, labelKeys } from '../../../core/contacts/hooks/keys';
import { handleContactsSSEvent } from '../../../core/contacts/sse-handlers';
import { BURST_MAX_WAIT_MS } from '../../../core/debounce-per-owner';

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

// The debounce is a trailing timer; the list refetch lands after one window, not before it.
async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 400));
}

describe('handleContactsSSEvent — burst', () => {
    test('50 mixed card events refetch the list once', async () => {
        const owner = 'owner-burst';
        const { queryClient, touched } = trackingClient();

        for (let i = 0; i < 50; i++) {
            const contactId = `card-${i}`;
            const type =
                i % 3 === 0
                    ? SSEventType.CONTACT_CREATED
                    : i % 3 === 1
                      ? SSEventType.CONTACT_UPDATED
                      : SSEventType.CONTACT_DELETED;
            handleContactsSSEvent({ type, contactId }, queryClient, owner);
        }

        expect(countKey(touched, contactKeys.lists(owner))).toBe(0);

        await settle();
        expect(countKey(touched, contactKeys.lists(owner))).toBe(1);
        expect(countKey(touched, contactKeys.me(owner))).toBe(1);
    });

    test('the batched event invalidates the same keys a card event does', async () => {
        const owner = 'owner-batched';
        const { queryClient, touched } = trackingClient();

        handleContactsSSEvent({ type: SSEventType.CONTACTS_CHANGED }, queryClient, owner);
        await settle();

        expect(countKey(touched, contactKeys.lists(owner))).toBe(1);
        expect(countKey(touched, contactKeys.me(owner))).toBe(1);
    });

    test('a single event still refetches the list, one window later', async () => {
        const owner = 'owner-single';
        const { queryClient, touched } = trackingClient();

        handleContactsSSEvent({ type: SSEventType.CONTACT_CREATED, contactId: 'a' }, queryClient, owner);
        await settle();

        expect(countKey(touched, contactKeys.lists(owner))).toBe(1);
    });

    // A phone syncing for minutes never pauses, and each refetch reloads the whole list.
    test('a steady stream refetches the list once per max wait', async () => {
        const owner = 'owner-stream';
        const { queryClient, touched } = trackingClient();
        jest.useFakeTimers();
        try {
            for (let at = 0; at < 2 * BURST_MAX_WAIT_MS; at += 100) {
                handleContactsSSEvent(
                    { type: SSEventType.CONTACT_UPDATED, contactId: `card-${at}` },
                    queryClient,
                    owner,
                );
                jest.advanceTimersByTime(100);
                // The refetch runs once the list's fetches in flight are cancelled or done, a few promises on.
                await new Promise((resolve) => setImmediate(resolve));
            }
        } finally {
            jest.useRealTimers();
        }

        expect(countKey(touched, contactKeys.lists(owner))).toBe(2);
    });
});

describe('handleContactsSSEvent — a label rename or delete', () => {
    test('refetches the labels at once and the cards one window later', async () => {
        const owner = 'owner-label';
        const { queryClient, touched } = trackingClient();

        handleContactsSSEvent({ type: SSEventType.LABEL_UPDATED, labelId: 'l1' }, queryClient, owner);
        expect(countKey(touched, labelKeys.lists(owner))).toBe(1);
        expect(countKey(touched, contactKeys.lists(owner))).toBe(0);

        await settle();
        expect(countKey(touched, contactKeys.lists(owner))).toBe(1);
    });

    test('leaves the cards alone while a bulk change of this tab waits for its answer', async () => {
        const owner = 'owner-label-held';
        const { queryClient, touched } = trackingClient();
        const bulkDelete = new MutationObserver(queryClient, {
            mutationKey: contactKeys.owner(owner),
            mutationFn: () => new Promise(() => {}),
        });
        void bulkDelete.mutate();

        handleContactsSSEvent({ type: SSEventType.LABEL_DELETED, labelId: 'l1' }, queryClient, owner);
        await settle();
        expect(countKey(touched, labelKeys.lists(owner))).toBe(1);
        expect(countKey(touched, contactKeys.lists(owner))).toBe(0);
    });
});
