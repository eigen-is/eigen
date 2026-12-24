// A save of a text file puts what it sent and the etag it was answered with into the editor's cache, so Edit right
// after Save opens the saved text against that etag, with no read of the whole file again.
import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import type { FileEditorContent } from '@workspace/lib/types/file-kinds';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';
import { waitUntil } from '../../../wait-until';

installHappyDom();
afterEach(() => mock.restore());

const FIRST_DRAFT = { content: 'first draft', etag: '"opened"' };

// An open editor whose first read has landed. `laterRead` answers every read after it, such as a window focus's.
async function openEditor(saveAnswer: object, laterRead: Promise<object> = Promise.resolve(FIRST_DRAFT)) {
    const { act } = await import('react');
    const { QueryClient } = await import('@tanstack/react-query');
    const { editorKeys, useFileContent, useFileSave } = await import('../../../../core/editor');
    const requests: string[] = [];
    spyOn(globalThis, 'fetch').mockImplementation(
        Object.assign(
            async (_input: URL | RequestInfo, init?: RequestInit) => {
                const method = init?.method ?? 'GET';
                requests.push(method);
                if (method !== 'GET') return Response.json(saveAnswer);
                return Response.json(requests.length === 1 ? FIRST_DRAFT : await laterRead);
            },
            { preconnect: fetch.preconnect },
        ),
    );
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
    const save = () =>
        act(async () => {
            await seen.latest?.save.mutateAsync({ content: 'second draft', expectedEtag: '"opened"' });
        });
    const cached = () =>
        queryClient.getQueryData<FileEditorContent>(editorKeys.content('owner-1', 'mount-1', 'file-1'));
    return { seen, requests, save, cached, unmount };
}

test('a save fills the cache with the sent text and the answered etag, and reads nothing', async () => {
    const { seen, requests, save, unmount } = await openEditor({ conflict: false, etag: '"saved"' });
    await save();
    await waitUntil(() => seen.latest?.content.data?.etag === '"saved"', 'the saved etag in the cache');
    await unmount();

    expect(seen.latest?.content.data).toEqual({ content: 'second draft', etag: '"saved"' });
    expect(requests).toEqual(['GET', 'PUT']);
});

test.each([
    {
        when: 'a save that landed keeps its text when a read that began before it answers late',
        saveAnswer: { conflict: false, etag: '"saved"' },
        readAnswer: FIRST_DRAFT,
        kept: { content: 'second draft', etag: '"saved"' },
    },
    {
        when: 'a save that met a conflict lets a read under way bring the other text',
        saveAnswer: { conflict: true, currentEtag: '"theirs"' },
        readAnswer: { content: 'their draft', etag: '"theirs"' },
        kept: { content: 'their draft', etag: '"theirs"' },
    },
])('$when', async ({ saveAnswer, readAnswer, kept }) => {
    const { act } = await import('react');
    const { api } = await import('../../../../core/api');
    const held = Promise.withResolvers<object>();
    const { seen, requests, save, cached, unmount } = await openEditor(saveAnswer, held.promise);
    void seen.latest?.content.refetch();
    await waitUntil(() => requests.length === 2, 'the second read');
    await save();

    // A read of its own takes the same steps after the held one, so once it is done the held one is too.
    held.resolve(readAnswer);
    await act(async () => {
        await api.editor({ ownerId: 'owner-1' })({ mountId: 'mount-1' })({ pathId: 'file-1' }).content.get();
    });
    await unmount();

    expect(cached()).toEqual(kept);
    expect(requests).toEqual(['GET', 'GET', 'PUT', 'GET']);
});
