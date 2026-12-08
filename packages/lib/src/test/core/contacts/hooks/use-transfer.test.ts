// What an import run tells the user. Every import path (a file from the disk, a file from Drive, the
// bytes behind a subject with no Drive path) reports its three counts through one copy, so the message is
// pinned here rather than in each caller. An export names the selected cards, but a selection of the whole book asks
// for the book, so a select-all exports a book of any size, and a larger pick says how many fit.
import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import type { ImportCountsResult } from '@workspace/lib/types/transfer';
import { renderHook } from '../../../render-hook';
import { fetchCalls, installTransferHarness, OWNER, served, toasts, trackingClient } from '../../../transfer-harness';

installTransferHarness();

// The Eden client, stubbed to the one call the drive-import path makes.
let driveImportResult: ImportCountsResult = { imported: 0, skipped: 0, failed: 0 };
const realApiModule = await import('../../../../core/api');
mock.module('../../../../core/api', () => ({
    ...realApiModule,
    contactsApi: () => ({
        'import-from-drive': {
            post: async () => ({ data: driveImportResult, error: null, status: 200 }),
        },
    }),
}));

afterAll(() => {
    mock.module('../../../../core/api', () => realApiModule);
});

async function importFile(result: ImportCountsResult): Promise<string> {
    const { act } = await import('react');
    const { useImportContacts } = await import('../../../../core/contacts/hooks/use-transfer');
    served.importResponse = result;
    const { queryClient } = trackingClient();
    const { latest, unmount } = await renderHook(() => useImportContacts(), queryClient);

    await act(async () => {
        await latest.mutateAsync(new File(['BEGIN:VCARD\r\nEND:VCARD\r\n'], 'contacts.vcf'));
    });
    await unmount();
    return toasts.at(-1) ?? '';
}

describe('useImportContacts', () => {
    beforeEach(() => {
        toasts.length = 0;
    });

    test('a clean run reports the count it imported', async () => {
        expect(await importFile({ imported: 3, skipped: 0, failed: 0 })).toBe('success: Imported 3 contacts');
    });

    test('duplicates are named beside the import count, pluralized on their own count', async () => {
        expect(await importFile({ imported: 0, skipped: 3, failed: 0 })).toBe(
            'success: Imported 0 contacts, skipped 3 duplicates',
        );
    });

    test('one of each reads in the singular throughout', async () => {
        expect(await importFile({ imported: 1, skipped: 1, failed: 1 })).toBe(
            'success: Imported 1 contact, skipped 1 duplicate, 1 unreadable',
        );
    });

    test('a file that yielded nothing at all is an error, not a success with zeroes', async () => {
        expect(await importFile({ imported: 0, skipped: 0, failed: 0 })).toBe('error: No contacts found in this file');
    });

    test('a file whose every card was unreadable says so, not that it held no contacts', async () => {
        expect(await importFile({ imported: 0, skipped: 0, failed: 2 })).toBe('error: 2 contacts could not be read');
        expect(await importFile({ imported: 0, skipped: 0, failed: 1 })).toBe('error: 1 contact could not be read');
    });
});

describe('useImportContactsFile', () => {
    beforeEach(() => {
        toasts.length = 0;
        fetchCalls.length = 0;
    });

    test('a file picked from Drive reports through the same copy as a file picked from the disk', async () => {
        const { act } = await import('react');
        const { useImportContactsFile } = await import('../../../../core/contacts/hooks/use-transfer');
        driveImportResult = { imported: 1, skipped: 1, failed: 1 };
        const { queryClient } = trackingClient();
        const { latest, unmount } = await renderHook(() => useImportContactsFile(), queryClient);

        await act(async () => {
            await latest.mutateAsync({ drive: { sourceOwnerId: OWNER, sourceMountId: 'm1', sourcePathId: 'p1' } });
        });
        await unmount();

        expect(toasts.at(-1)).toBe('success: Imported 1 contact, skipped 1 duplicate, 1 unreadable');
    });

    test('a subject with no Drive path behind it posts the bytes it fetched', async () => {
        const { act } = await import('react');
        const { useImportContactsFile } = await import('../../../../core/contacts/hooks/use-transfer');
        served.importResponse = { imported: 2, skipped: 0, failed: 0 };
        const { queryClient } = trackingClient();
        const { latest, unmount } = await renderHook(() => useImportContactsFile(), queryClient);

        await act(async () => {
            await latest.mutateAsync({ url: '/mail/owner/message/m1/attachment/0' });
        });
        await unmount();

        expect(fetchCalls[0]!.url).toBe('/mail/owner/message/m1/attachment/0');
        expect(fetchCalls[1]!.body).toBeInstanceOf(Blob);
        expect(toasts.at(-1)).toBe('success: Imported 2 contacts');
    });
});

describe('useExportContacts', () => {
    beforeEach(() => {
        toasts.length = 0;
        fetchCalls.length = 0;
    });

    async function exportOf(bookSize: number, picked: number): Promise<BodyInit | null | undefined> {
        const { act } = await import('react');
        const { contactKeys } = await import('../../../../core/contacts/hooks/keys');
        const { useExportContacts } = await import('../../../../core/contacts/hooks/use-transfer');
        const ids = Array.from({ length: bookSize }, (_, i) => `c${i}`);
        const { queryClient } = trackingClient();
        queryClient.setQueryData(
            contactKeys.lists(OWNER),
            ids.map((id) => ({ id })),
        );
        const { latest, unmount } = await renderHook(() => useExportContacts(), queryClient);
        await act(async () => {
            await latest.exportContacts(ids.slice(0, picked));
        });
        await unmount();
        return fetchCalls.at(-1)?.body;
    }

    test('a pick of some cards names them', async () => {
        expect(await exportOf(3, 2)).toBe(JSON.stringify({ ids: ['c0', 'c1'] }));
    });

    test('a selection of the whole book asks for the book, past the cap too', async () => {
        expect(await exportOf(3, 3)).toBe('{}');
        expect(await exportOf(10_001, 10_001)).toBe('{}');
    });

    test('a pick over the cap asks for nothing and says how many fit', async () => {
        expect(await exportOf(10_002, 10_001)).toBeUndefined();
        expect(toasts.at(-1)).toBe('error: Export up to 10,000 contacts at a time');
    });
});
