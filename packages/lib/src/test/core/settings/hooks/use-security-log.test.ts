// Each day and kind of the security log is its own query, sent with its day and kind, and one already read is not
// read again while it is fresh.
import { afterAll, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { renderHook } from '../../../render-hook';
import { installTransferHarness } from '../../../transfer-harness';

installTransferHarness();

const DAY = { lines: [], skipped: 0, matched: 0, failingSinceAt: null };
const sent: string[] = [];
const realApiModule = { ...(await import('../../../../core/api')) };
const securityLog = ({ day }: { day: string }) => ({
    get: async ({ query }: { query: { kind?: string } }) => {
        sent.push(`${day} ${query.kind ?? 'all'}`);
        return { data: DAY, error: null, status: 200 };
    },
});
mock.module('../../../../core/api', () => ({ ...realApiModule, settingsApi: { 'security-log': securityLog } }));
afterAll(() => {
    mock.module('../../../../core/api', () => realApiModule);
});

const { act } = await import('react');
const { useSecurityLogDay } = await import('../../../../core/settings/hooks/use-security-log');

const settle = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 10)));

test('each day and kind is read once, with its day and kind', async () => {
    const queryClient = new QueryClient();
    const shown = [
        ['2032-01-01', 'admin'],
        ['2032-01-01', undefined],
        ['2032-01-02', 'admin'],
        ['2032-01-01', 'admin'],
    ] as const;
    for (const [day, kind] of shown) {
        const { unmount } = await renderHook(() => useSecurityLogDay(day, kind), queryClient);
        await settle();
        await unmount();
    }
    expect(sent).toEqual(['2032-01-01 admin', '2032-01-01 all', '2032-01-02 admin']);
});
