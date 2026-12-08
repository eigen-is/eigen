// A delete or a label change of a selection is one request, and the list shows it before the server answers. A fake
// server holds the book and each bulk request until the test answers it. What the server could not change comes back
// with the refetch after the answer, and one toast counts it. That refetch waits while another change is on its way, and
// a card a label change leaves alone keeps its reference.
import { afterEach, describe, expect, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { Contact } from '@workspace/lib/types/contact';
import { renderHook } from '../../../render-hook';
import { installTransferHarness, OWNER, toasts } from '../../../transfer-harness';

installTransferHarness();

const { act } = await import('react');
const { useContacts, useDeleteContacts, useSetContactLabel } = await import(
    '../../../../core/contacts/hooks/use-contacts'
);
const { contactKeys } = await import('../../../../core/contacts/hooks/keys');

const card = (id: string, labels: string[] = []): Contact => ({
    id,
    etag: `e-${id}`,
    firstName: id,
    lastName: '',
    email: [],
    phone: [],
    labels,
});

type Body = { ids: string[]; labelId?: string; labeled?: boolean };
type Bulk = { path: string; body: Body; answer: (failed?: string[]) => void };

// The server's book, how often the list was asked for, and the bulk requests waiting for an answer.
const server = {
    book: [] as Contact[],
    listRequests: 0,
    waiting: [] as Bulk[],
    requests: [] as string[],
};

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
    server.book = [];
    server.listRequests = 0;
    server.waiting.length = 0;
    server.requests.length = 0;
    toasts.length = 0;
});

function installServer(book: Contact[]): void {
    server.book = book;
    globalThis.fetch = Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = input instanceof Request ? input.url : String(input);
            const method = init?.method ?? 'GET';
            const path = new URL(url).pathname.replace(`/contacts/${OWNER}`, '');
            if (method === 'GET' && path === '/contacts') {
                server.listRequests++;
                return Response.json(server.book);
            }
            if (method === 'GET') return Response.json(null);
            server.requests.push(`${method} ${path}`);
            const body: Body = JSON.parse(String(init?.body));
            return new Promise<Response>((resolve) =>
                server.waiting.push({
                    path,
                    body,
                    answer: (failed = []) => {
                        const done = new Set(body.ids.filter((id) => !failed.includes(id)));
                        server.book =
                            path === '/contacts/delete'
                                ? server.book.filter((c) => !done.has(c.id))
                                : server.book.map((c) => (done.has(c.id) ? withLabel(c, body) : c));
                        const result: BulkResult = { failed: failed.map((id) => ({ id, message: 'refused' })) };
                        resolve(Response.json(result));
                    },
                }),
            );
        },
        { preconnect: realFetch.preconnect },
    );
}

function withLabel(contact: Contact, { labelId = '', labeled }: Body): Contact {
    const others = (contact.labels ?? []).filter((id) => id !== labelId);
    return { ...contact, labels: labeled ? [...others, labelId] : others };
}

async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) {
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
    }
}

// Past the debounce the list refetches once a change is answered.
async function afterTheRefetchWaits(): Promise<void> {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 300));
    });
    await settle();
}

function nextBulk(): Bulk {
    const bulk = server.waiting.shift();
    if (!bulk) throw new Error('no bulk request is waiting');
    return bulk;
}

async function openBook(book: Contact[]) {
    installServer(book);
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const { latest, unmount } = await renderHook(
        () => ({ list: useContacts(), remove: useDeleteContacts(), label: useSetContactLabel() }),
        queryClient,
    );
    await settle();
    const cached = () => queryClient.getQueryData<Contact[]>(contactKeys.lists(OWNER));
    return { latest, unmount, cached };
}

describe('a delete of a selection', () => {
    test('is one request, and the rows leave the list before it is answered', async () => {
        const { latest, unmount, cached } = await openBook([card('a'), card('b'), card('c'), card('d')]);
        latest.remove.mutate({ ids: ['a', 'b', 'c'] });
        await settle();

        expect(server.requests).toEqual(['POST /contacts/delete']);
        expect(server.waiting[0].body).toEqual({ ids: ['a', 'b', 'c'] });
        expect(cached()?.map((c) => c.id)).toEqual(['d']);

        const before = server.listRequests;
        nextBulk().answer();
        await afterTheRefetchWaits();
        expect(server.listRequests).toBe(before + 1);
        expect(toasts).toEqual([]);
        await unmount();
    });

    test('a part the server could not delete comes back with the refetch, and one toast counts it', async () => {
        const { latest, unmount, cached } = await openBook([card('a'), card('b'), card('c')]);
        latest.remove.mutate({ ids: ['a', 'b', 'c'] });
        await settle();
        nextBulk().answer(['b']);
        await afterTheRefetchWaits();

        expect(toasts).toEqual(["error: 1 of 3 contacts couldn't be deleted: refused"]);
        expect(cached()?.map((c) => c.id)).toEqual(['b']);
        await unmount();
    });

    test('one contact the server could not delete is named as the contact', async () => {
        const { latest, unmount } = await openBook([card('a')]);
        latest.remove.mutate({ ids: ['a'] });
        await settle();
        nextBulk().answer(['a']);
        await afterTheRefetchWaits();

        expect(toasts).toEqual(["error: The contact couldn't be deleted: refused"]);
        await unmount();
    });
});

describe('a label change of a selection', () => {
    test('sets the label on the cards that lack it in one request, and leaves the rest alone', async () => {
        const { latest, unmount, cached } = await openBook([card('a'), card('b', ['l1']), card('c')]);
        const [, labeled, untouched] = cached() ?? [];
        latest.label.mutate({ ids: ['a', 'b'], labelId: 'l1', labeled: true });
        await settle();

        expect(server.requests).toEqual(['PUT /contacts/labels']);
        expect(server.waiting[0].body).toEqual({ ids: ['a', 'b'], labelId: 'l1', labeled: true });
        expect(cached()?.map((c) => c.labels)).toEqual([['l1'], ['l1'], []]);
        expect(cached()?.[1]).toBe(labeled);
        expect(cached()?.[2]).toBe(untouched);
        nextBulk().answer();
        await afterTheRefetchWaits();
        await unmount();
    });

    test('unsets it from every card named', async () => {
        const { latest, unmount, cached } = await openBook([card('a', ['l1', 'l2']), card('b', ['l1'])]);
        latest.label.mutate({ ids: ['a', 'b'], labelId: 'l1', labeled: false });
        await settle();

        expect(cached()?.map((c) => c.labels)).toEqual([['l2'], []]);
        nextBulk().answer();
        await afterTheRefetchWaits();
        await unmount();
    });

    test('that changes no card leaves the cached list as it was', async () => {
        const { latest, unmount, cached } = await openBook([card('a', ['l1'])]);
        const before = cached();
        latest.label.mutate({ ids: ['a'], labelId: 'l1', labeled: true });
        await settle();

        expect(cached()).toBe(before);
        nextBulk().answer();
        await afterTheRefetchWaits();
        await unmount();
    });
});

test('the refetch waits while a second change is on its way, then runs once', async () => {
    const { latest, unmount, cached } = await openBook([card('a'), card('b')]);
    latest.remove.mutate({ ids: ['a'] });
    latest.label.mutate({ ids: ['b'], labelId: 'l1', labeled: true });
    await settle();
    const before = server.listRequests;

    nextBulk().answer();
    await afterTheRefetchWaits();
    expect(server.listRequests).toBe(before);

    nextBulk().answer();
    await afterTheRefetchWaits();
    expect(server.listRequests).toBe(before + 1);
    expect(cached()).toEqual([card('b', ['l1'])]);
    await unmount();
});
