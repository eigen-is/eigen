// A save of a text file puts what it sent and the etag it was answered with into the editor's cache, so Edit right
// after Save opens the saved text against that etag, with no read of the whole file again.
import { expect, test } from 'bun:test';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';
import { waitUntil } from '../../../wait-until';

installHappyDom();

// biome-ignore lint/suspicious/noExplicitAny: test-only globalThis injection
const g = globalThis as any;

test('a save fills the cache with the sent text and the answered etag, and reads nothing', async () => {
    const { act } = await import('react');
    const { QueryClient } = await import('@tanstack/react-query');
    const { useFileContent, useFileSave } = await import('../../../../core/editor');
    const requests: string[] = [];
    g.fetch = async (_url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        requests.push(method);
        if (method === 'GET') return Response.json({ content: 'first draft', etag: '"opened"' });
        return Response.json({ conflict: false, etag: '"saved"' });
    };
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const seen: { latest?: { content: ReturnType<typeof useFileContent>; save: ReturnType<typeof useFileSave> } } = {};
    const { unmount } = await renderHook(() => {
        seen.latest = {
            content: useFileContent('owner-1', 'mount-1', 'file-1'),
            save: useFileSave('owner-1', 'mount-1', 'file-1'),
        };
        return null;
    }, queryClient);
    await waitUntil(() => seen.latest?.content.data !== undefined, 'the first read');

    await act(async () => {
        await seen.latest?.save.mutateAsync({ content: 'second draft', expectedEtag: '"opened"' });
    });
    await waitUntil(() => seen.latest?.content.data?.etag === '"saved"', 'the saved etag in the cache');
    await unmount();

    expect(seen.latest?.content.data).toEqual({ content: 'second draft', etag: '"saved"' });
    expect(requests).toEqual(['GET', 'PUT']);
});
