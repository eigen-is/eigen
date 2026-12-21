// What an .eml import tells the user, and which caches it revives. One mutation takes both identities (a
// Drive path the server copies, bytes the browser fetched) and lands one message in the inbox, so the
// copy, the invalidation and the metered bytes are pinned here rather than in each caller. The new row
// reaches the inbox list with its event, so the import refetches no list.
import { afterAll, afterEach, beforeEach, describe, expect, jest, mock, test } from 'bun:test';
import type { ImportMailResult } from '@workspace/lib/types/mail';
import { BURST_MAX_WAIT_MS } from '../../../../core/debounce-per-owner';
import { emailKeys, mailboxKeys } from '../../../../core/mail/hooks/keys';
import { renderHook } from '../../../render-hook';
import {
    fetchCalls,
    hasKey,
    installTransferHarness,
    OWNER,
    served,
    toasts,
    trackingClient,
} from '../../../transfer-harness';

installTransferHarness();

// The Eden client, stubbed to the one call the drive-import path makes. The real one is a copy, because mock.module
// rewrites a loaded module in place.
const driveImportResult: ImportMailResult = { id: 'imported-1' };
const realApiModule = { ...(await import('../../../../core/api')) };
mock.module('../../../../core/api', () => ({
    ...realApiModule,
    mailApi: () => ({
        'import-from-drive': {
            post: async () => ({ data: driveImportResult, error: null, status: 200 }),
        },
    }),
}));

afterAll(() => {
    mock.module('../../../../core/api', () => realApiModule);
});

// Past every wait of the refetch every mail change shares.
function afterTheRefetchWaits(): Promise<void> {
    jest.advanceTimersByTime(BURST_MAX_WAIT_MS);
    return new Promise((resolve) => setImmediate(resolve));
}

afterEach(() => {
    jest.useRealTimers();
});

describe('useImportMail', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        toasts.length = 0;
        fetchCalls.length = 0;
        served.importResponse = { id: 'imported-2' };
    });

    test('a file picked from Drive lands in the inbox and refreshes the counts, not the list', async () => {
        const { act } = await import('react');
        const { useImportMail } = await import('../../../../core/mail/hooks/use-transfer');
        const { queryClient, invalidated } = trackingClient();
        const { latest, unmount } = await renderHook(() => useImportMail(), queryClient);

        await act(async () => {
            await latest.mutateAsync({
                source: { drive: { sourceOwnerId: OWNER, sourceMountId: 'm1', sourcePathId: 'p1' } },
            });
            await afterTheRefetchWaits();
        });
        await unmount();

        expect(toasts.at(-1)).toBe('success: Imported to the inbox');
        expect(hasKey(invalidated, emailKeys.lists(OWNER))).toBe(false);
        expect(hasKey(invalidated, mailboxKeys.lists(OWNER))).toBe(true);
    });

    test('a part with no Drive path behind it posts the bytes it fetched', async () => {
        const { act } = await import('react');
        const { useImportMail } = await import('../../../../core/mail/hooks/use-transfer');
        const { queryClient, invalidated } = trackingClient();
        const { latest, unmount } = await renderHook(() => useImportMail(), queryClient);

        await act(async () => {
            await latest.mutateAsync({ source: { url: '/mail/owner/message/m1/attachment/0' } });
            await afterTheRefetchWaits();
        });
        await unmount();

        expect(fetchCalls[0]!.url).toBe('/mail/owner/message/m1/attachment/0');
        expect(fetchCalls[1]!.body).toBeInstanceOf(Blob);
        expect(toasts.at(-1)).toBe('success: Imported to the inbox');
        expect(hasKey(invalidated, mailboxKeys.lists(OWNER))).toBe(true);
    });
});
