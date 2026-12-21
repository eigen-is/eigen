// Making, renaming and deleting a folder. Each write goes to its route with the folder's dot path, settles only once
// the folder list on screen holds the change, and leaves a refusal about the typed name to the form instead of a toast.
// A delete names its folder while it runs, so the sidebar can hide it.
import { afterAll, afterEach, beforeEach, describe, expect, jest, mock, test } from 'bun:test';
import type { MaildirMailbox } from '@workspace/lib/types/mail';
import { renderHook } from '../../../render-hook';
import { hasKey, installTransferHarness, OWNER, toasts, trackingClient } from '../../../transfer-harness';

installTransferHarness();

type Answer = { data: unknown; error: { status: number; value: unknown } | null; status: number };

const folder = (path: string): MaildirMailbox => ({ path, flags: ['\\HasNoChildren'], total: 0, unread: 0 });
const ok = (data: unknown): Answer => ({ data, error: null, status: 200 });
const refused = (status: number, value: string): Answer => ({ data: null, error: { status, value }, status });

// What the folder list answers: each GET takes the next, so a refetch after a write reads the list the write made.
let listings: MaildirMailbox[][];
let answer: Answer;
// A delete held until the test releases it, for what shows while one runs.
let held: Promise<void> | null;
let release: () => void;
const sent: { write: string; mailboxPath?: string; args: unknown[] }[] = [];

const realApiModule = await import('../../../../core/api');
mock.module('../../../../core/api', () => ({
    ...realApiModule,
    mailApi: () => ({
        mailboxes: {
            // A turn of the event loop, as a real fetch takes, so a write that doesn't wait for it settles first.
            get: async () => {
                await new Promise((resolve) => setImmediate(resolve));
                return ok(listings.length > 1 ? listings.shift() : listings[0]);
            },
            post: async (...args: unknown[]) => {
                sent.push({ write: 'post', args });
                return answer;
            },
        },
        mailbox: ({ mailboxPath }: { mailboxPath: string }) => ({
            put: async (...args: unknown[]) => {
                sent.push({ write: 'put', mailboxPath, args });
                return answer;
            },
            delete: async (...args: unknown[]) => {
                sent.push({ write: 'delete', mailboxPath, args });
                await held;
                return answer;
            },
        }),
    }),
}));

afterAll(() => {
    mock.module('../../../../core/api', () => realApiModule);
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
    test('a create posts the typed name', async () => {
        await run(useCreateMailbox, { name: 'Ärger' });
        expect(sent).toEqual([{ write: 'post', args: [{ name: 'Ärger' }] }]);
    });

    test("a rename puts the new name to the folder's dot path", async () => {
        await run(useRenameMailbox, { mailbox: 'Projects.Acme', name: 'Clients' });
        expect(sent).toEqual([{ write: 'put', mailboxPath: 'Projects.Acme', args: [{ name: 'Clients' }] }]);
    });

    test("a delete deletes the folder's dot path", async () => {
        await run(useDeleteMailbox, { mailbox: 'Projects.Acme' });
        expect(sent).toEqual([{ write: 'delete', mailboxPath: 'Projects.Acme', args: [] }]);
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
        expect(failure).toMatchObject({ status: refusal.status, message: refusal.error?.value });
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
        listings = [[folder('INBOX')], [folder('INBOX'), folder('Projects')]];
        const { queryClient } = trackingClient();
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
