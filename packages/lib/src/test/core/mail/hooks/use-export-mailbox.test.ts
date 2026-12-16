// Downloading a mailbox asks the export route of the account it is given, by GET into a hidden frame, and toasts what
// the server refuses.
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';

installHappyDom();

const toasts: string[] = [];
const realSonnerModule = { ...(await import('sonner')) };
mock.module('sonner', () => ({ toast: { error: (message: string) => toasts.push(message) } }));

type Submit = { url: string; fields: Record<string, string>; onRefused: (error: Error) => void; method?: string };
const submits: Submit[] = [];
const realDownloadModule = { ...(await import('../../../../core/download')) };
mock.module('../../../../core/download', () => ({
    ...realDownloadModule,
    submitDownload: (
        url: string,
        fields: Record<string, string>,
        onRefused: (error: Error) => void,
        method?: 'get' | 'post',
    ) => submits.push({ url, fields, onRefused, method }),
}));
afterAll(() => {
    mock.module('sonner', () => realSonnerModule);
    mock.module('../../../../core/download', () => realDownloadModule);
});

const { useExportMailbox } = await import('../../../../core/mail/hooks/use-export-mailbox');

beforeEach(() => {
    toasts.length = 0;
    submits.length = 0;
});

async function exportOf(ownerId: string): Promise<Submit> {
    const { latest, unmount } = await renderHook(() => useExportMailbox(), new QueryClient());
    latest(ownerId);
    await unmount();
    expect(submits).toHaveLength(1);
    return submits[0];
}

test('asks the export route of the account it is given, by GET', async () => {
    const { url, fields, method } = await exportOf('team_support');
    expect(new URL(url).pathname).toEndWith('/mail/team_support/export');
    expect([fields, method]).toEqual([{}, 'get']);
});

test('a refusal is toasted', async () => {
    const { onRefused } = await exportOf('alice');
    onRefused(new Error('Not a member of this team'));
    expect(toasts).toEqual(['Not a member of this team']);
});
