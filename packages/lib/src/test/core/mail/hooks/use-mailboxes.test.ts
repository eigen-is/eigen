// Making, renaming and deleting a folder. Each write goes to its route with the folder's whole dot path, a `#` or `?`
// in it included, settles only once the folder list on screen holds the change, and leaves a refusal about the typed
// name to the form instead of a toast. A delete names its folder while it runs, so the sidebar can hide it.
import { afterAll, afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import type { MaildirMailbox } from '@workspace/lib/types/mail';
import { renderHook } from '../../../render-hook';
import { hasKey, installTransferHarness, OWNER, toasts, trackingClient } from '../../../transfer-harness';

installTransferHarness();

type Answer = { status: number; body: unknown };
type Sent = { method: string; path: string; body?: unknown };

const folder = (path: string): MaildirMailbox => ({ path, flags: ['\\HasNoChildren'], total: 0, unread: 0 });
const ok = (body: unknown): Answer => ({ status: 200, body });
const refused = (status: number, message: string): Answer => ({ status, body: message });

// What the folder list answers: each GET takes the next, so a refetch after a write reads the list the write made.
let listings: MaildirMailbox[][];
let answer: Answer;
// A delete held until the test releases it, for what shows while one runs.
let held: Promise<void> | null;
let release: () => void;
// Every write as the server receives it, its path after the account's.
const sent: Sent[] = [];

const harnessFetch = globalThis.fetch;
globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        const method = init?.method ?? 'GET';
        if (method === 'GET') {
            // A turn of the event loop, as a real fetch takes, so a write that doesn't wait for it settles first.
            await new Promise((resolve) => setImmediate(resolve));
            return Response.json(listings.length > 1 ? listings.shift() : listings[0]);
        }
        const path = new URL(url).pathname.replace(/^.*\/mail\/[^/]+/, '');
        sent.push(init?.body ? { method, path, body: JSON.parse(String(init.body)) } : { method, path });
        if (method === 'DELETE') await held;
        return typeof answer.body === 'string'
            ? new Response(answer.body, { status: answer.status })
            : Response.json(answer.body, { status: answer.status });
    },
    { preconnect: harnessFetch.preconnect },
);

afterAll(() => {
    globalThis.fetch = harnessFetch;
});

const { act } = await import('react');
const { BURST_MAX_WAIT_MS } = await import('../../../../core/debounce-per-owner');
const { emailKeys, mailboxKeys } = await import('../../../../core/mail/hooks/keys');
const { useCreateMailbox, useDeleteMailbox, useMailboxes, useMailboxesBeingDeleted, useRenameMailbox } = await import(
    '../../../../core/mail/hooks/use-mailboxes'
);

beforeEach(() => {
    jest.useFakeTimers();
    toasts.length = 0;
    sent.length = 0;
    listings = [[folder('INBOX')]];
    answer = ok(folder('Projects'));
    held = null;
});

afterEach(() => {
    jest.useRealTimers();
});

// The folder list on screen beside the write, as the sidebar holds it.
function useListAnd<T>(useWrite: () => T) {
    return { write: useWrite(), list: useMailboxes() };
}

async function run<Input>(useWrite: () => { mutateAsync: (input: Input) => Promise<unknown> }, input: Input) {
    const { queryClient, invalidated } = trackingClient();
    const { latest, unmount } = await renderHook(useWrite, queryClient);
    let failure: unknown = null;
    await act(async () => {
        await latest.mutateAsync(input).catch((error: unknown) => (failure = error));
        jest.advanceTimersByTime(BURST_MAX_WAIT_MS);
    });
    await unmount();
    return { failure, invalidated };
}

describe('what a folder write sends', () => {
    test.each([
        [
            'a create posts the typed name',
            () => run(useCreateMailbox, { name: 'Ärger' }),
            {
                method: 'POST',
                path: '/mailboxes',
                body: { name: 'Ärger' },
            },
        ],
        [
            "a rename puts the new name to the folder's dot path",
            () => run(useRenameMailbox, { mailbox: 'Projects.Acme', name: 'Clients' }),
            { method: 'PUT', path: '/mailbox/Projects.Acme', body: { name: 'Clients' } },
        ],
        [
            "a delete deletes the folder's dot path",
            () => run(useDeleteMailbox, { mailbox: 'Projects.Acme' }),
            { method: 'DELETE', path: '/mailbox/Projects.Acme' },
        ],
        [
            'a rename of a folder with # in its name names the whole folder',
            () => run(useRenameMailbox, { mailbox: 'Taxes#2', name: 'Taxes' }),
            { method: 'PUT', path: '/mailbox/Taxes%232', body: { name: 'Taxes' } },
        ],
        [
            'a delete of a folder with ? or % in its name names the whole folder',
            () => run(useDeleteMailbox, { mailbox: 'Q?A 100%' }),
            { method: 'DELETE', path: '/mailbox/Q%3FA%20100%25' },
        ],
    ])('%s', async (_, write, request) => {
        await write();
        expect(sent).toEqual([request]);
    });

    test('a write refreshes the lists and the open message of the account too', async () => {
        const { invalidated } = await run(useCreateMailbox, { name: 'Projects' });
        expect(hasKey(invalidated, mailboxKeys.lists(OWNER))).toBe(true);
        expect(hasKey(invalidated, emailKeys.lists(OWNER))).toBe(true);
        expect(hasKey(invalidated, emailKeys.details(OWNER))).toBe(true);
    });
});

describe('a refusal of the typed name', () => {
    test.each([
        [
            'a create of a name that exists',
            refused(409, 'A folder with this name already exists'),
            () => run(useCreateMailbox, { name: 'Projects' }),
        ],
        [
            'a rename to a name that is too long',
            refused(400, 'The folder name is too long'),
            () => run(useRenameMailbox, { mailbox: 'Projects', name: 'Work' }),
        ],
    ])('%s is left to the form, with no toast', async (_, refusal, write) => {
        answer = refusal;
        const { failure } = await write();
        expect(toasts).toEqual([]);
        expect(failure).toMatchObject({ status: refusal.status, message: refusal.body });
    });

    test('any other failure toasts', async () => {
        answer = refused(500, 'Server error');
        await run(useCreateMailbox, { name: 'Projects' });
        expect(toasts).toEqual(['error: Server error']);
    });

    test("a delete's refusal toasts, since the delete has no field", async () => {
        answer = refused(400, 'A standard folder cannot be deleted');
        await run(useDeleteMailbox, { mailbox: 'Trash' });
        expect(toasts).toEqual(['error: A standard folder cannot be deleted']);
    });
});

describe('a write and the folder list on screen', () => {
    test('a create settles only once the refetched list holds the new folder', async () => {
        listings = [[folder('INBOX'), folder('Projects')]];
        const { queryClient } = trackingClient();
        queryClient.setQueryData(mailboxKeys.lists(OWNER), [folder('INBOX')]);
        const { latest, unmount } = await renderHook(() => useListAnd(useCreateMailbox), queryClient);

        await act(async () => {
            await latest.write.mutateAsync({ name: 'Projects' });
            expect(queryClient.getQueryData(mailboxKeys.lists(OWNER))).toEqual([folder('INBOX'), folder('Projects')]);
            jest.advanceTimersByTime(BURST_MAX_WAIT_MS);
        });
        await unmount();
    });

    test('a folder is named as being deleted until the list without it is in', async () => {
        listings = [[folder('INBOX'), folder('Projects')], [folder('INBOX')]];
        held = new Promise<void>((resolve) => (release = resolve));
        const { queryClient } = trackingClient();
        const harness = () => ({
            delete: useDeleteMailbox(),
            deleting: useMailboxesBeingDeleted(),
            list: useMailboxes(),
        });
        const seen: { latest: ReturnType<typeof harness> | null } = { latest: null };
        const { latest, unmount } = await renderHook(() => {
            seen.latest = harness();
            return seen.latest;
        }, queryClient);

        let deleted: Promise<unknown> = Promise.resolve();
        await act(async () => {
            deleted = latest.delete.mutateAsync({ mailbox: 'Projects' });
            // TanStack hands a state change to React on a timer, which these tests drive.
            jest.advanceTimersByTime(0);
        });
        expect([...(seen.latest?.deleting ?? [])]).toEqual(['Projects']);

        await act(async () => {
            release();
            await deleted;
            jest.advanceTimersByTime(0);
        });
        expect([...(seen.latest?.deleting ?? [])]).toEqual([]);
        expect(seen.latest?.list.data).toEqual([folder('INBOX')]);
        await act(async () => {
            jest.advanceTimersByTime(BURST_MAX_WAIT_MS);
        });
        await unmount();
    });
});
