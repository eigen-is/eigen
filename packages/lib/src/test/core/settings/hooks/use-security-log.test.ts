// Every read of the security log writes a line of its own, so the page reads a day once when it shows it and never
// behind the admin's back: not when the queries are invalidated, as the event stream does after a reconnect. Shown
// again, the day is read again, each tab is its own read, and a failed read is not retried on its own.
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { renderHook } from '../../../render-hook';
import { installTransferHarness } from '../../../transfer-harness';

installTransferHarness();

const DAY = { lines: [], skipped: 0, matched: 0, failingSinceAt: null };
const sent: string[] = [];
const realApiModule = { ...(await import('../../../../core/api')) };
// A day of FAILING answers an error, as a read the server refuses.
const FAILING = '2032-02-02';
const securityLog = ({ day }: { day: string }) => ({
    get: async ({ query }: { query: { kind?: string } }) => {
        sent.push(`${day} ${query.kind ?? 'all'}`);
        if (day === FAILING) return { data: null, error: { status: 500, value: 'failed' }, status: 500 };
        return { data: DAY, error: null, status: 200 };
    },
});
mock.module('../../../../core/api', () => ({ ...realApiModule, settingsApi: { 'security-log': securityLog } }));
afterAll(() => {
    mock.module('../../../../core/api', () => realApiModule);
});

const { act } = await import('react');
const { useSecurityLogDay } = await import('../../../../core/settings/hooks/use-security-log');

beforeEach(() => {
    sent.length = 0;
});

const settle = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 10)));

test('a day is read once with its kind, and an invalidation of every query does not read it again', async () => {
    const queryClient = new QueryClient();
    const { unmount } = await renderHook(() => useSecurityLogDay('2032-01-01', 'admin'), queryClient);
    await settle();
    await act(async () => {
        await queryClient.invalidateQueries();
    });
    await settle();
    await unmount();
    expect(sent).toEqual(['2032-01-01 admin']);
});

test('a day shown again is read again', async () => {
    const queryClient = new QueryClient();
    for (let i = 0; i < 2; i++) {
        const { unmount } = await renderHook(() => useSecurityLogDay('2032-01-01', undefined), queryClient);
        await settle();
        await unmount();
        await settle();
    }
    expect(sent).toEqual(['2032-01-01 all', '2032-01-01 all']);
});

test('a failed read is not retried on its own, as each try writes a line', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, retryDelay: 0 } } });
    const { unmount } = await renderHook(() => useSecurityLogDay(FAILING, undefined), queryClient);
    await settle();
    await unmount();
    expect(sent).toEqual([`${FAILING} all`]);
});
