// Downloading a folder or a selection asks the drive's zip route for the picked items, and names the download after the
// one item or their number. It also says at once how many of the items can't go in: a document or a chat, which the
// server leaves out.
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { DrivePath } from '../../../../types/drive';
import { DRIVE_MIME_CHAT, DRIVE_MIME_DOC, DRIVE_MIME_FOLDER } from '../../../../types/drive';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';

installHappyDom();

const toasts: string[] = [];
const realSonnerModule = { ...(await import('sonner')) };
mock.module('sonner', () => ({ toast: { info: (message: string) => toasts.push(message) } }));

type Submit = { url: string; what: string; fields: Record<string, string> };
const submits: Submit[] = [];
const realDownloadModule = { ...(await import('../../../../core/download')) };
mock.module('../../../../core/download', () => ({
    ...realDownloadModule,
    submitDownload: (url: string, what: string, fields: Record<string, string>) => submits.push({ url, what, fields }),
}));
afterAll(() => {
    mock.module('sonner', () => realSonnerModule);
    mock.module('../../../../core/download', () => realDownloadModule);
});

const { useDownloadPaths } = await import('../../../../core/drive/hooks/use-download-paths');

beforeEach(() => {
    toasts.length = 0;
    submits.length = 0;
});

const item = (p: Pick<DrivePath, 'id' | 'type' | 'mimeType'>): DrivePath => ({
    name: p.id,
    mountId: 'default',
    parentId: 'root',
    ownerId: 'alice',
    size: 1,
    hash: null,
    thumbnail: null,
    acl: null,
    visibility: 'private',
    visibilityExpiresAt: null,
    endedVisibility: null,
    sharingRestricted: false,
    details: null,
    trashedAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...p,
});
const folder = item({ id: 'photos', type: 'folder', mimeType: DRIVE_MIME_FOLDER });
const file = item({ id: 'note', type: 'file', mimeType: 'text/markdown' });
const doc = item({ id: 'plan', type: 'doc', mimeType: DRIVE_MIME_DOC });
const chat = item({ id: 'talk', type: 'chat', mimeType: DRIVE_MIME_CHAT });

async function download(items: DrivePath[]): Promise<Submit> {
    const { latest, unmount } = await renderHook(() => useDownloadPaths(), new QueryClient());
    latest(items);
    await unmount();
    expect(submits).toHaveLength(1);
    return submits[0];
}

test("asks the items' drive for one zip of their ids", async () => {
    const { url, fields } = await download([folder, file]);
    expect(new URL(url).pathname).toEndWith('/drive/alice/default/path/download');
    expect(fields).toEqual({ ids: 'photos,note' });
    expect(toasts).toEqual([]);
});

test.each([
    ['one item by its name', [folder], '"photos"'],
    ['several by their number', [folder, file], '2 items'],
    ['only what goes in the zip', [folder, doc], '"photos"'],
])('names %s', async (_name, items, what) => {
    expect((await download(items)).what).toBe(what);
});

test.each([
    [[file, doc], "1 item can't go in a zip and is left out"],
    [[folder, doc, chat], "2 items can't go in a zip and are left out"],
])('picked documents and chats are counted as left out', async (items, message) => {
    await download(items);
    expect(toasts).toEqual([message]);
});
