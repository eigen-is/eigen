// Downloading a folder or a selection asks the drive's zip route for the picked items and says for three seconds that
// the download starts, or until the server refuses it. It also says at once how many of the items can't go in: a
// document or a chat, which the server leaves out.
import { afterAll, afterEach, beforeEach, expect, jest, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { DrivePath } from '../../../../types/drive';
import { DRIVE_MIME_CHAT, DRIVE_MIME_DOC, DRIVE_MIME_FOLDER } from '../../../../types/drive';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';

installHappyDom();

const toasts: string[] = [];
let spinning: string[] = [];
const realSonnerModule = { ...(await import('sonner')) };
mock.module('sonner', () => ({
    toast: {
        info: (message: string) => toasts.push(`info: ${message}`),
        error: (message: string) => toasts.push(`error: ${message}`),
        loading: (message: string) => {
            spinning.push(message);
            return message;
        },
        dismiss: (id: string) => {
            spinning = spinning.filter((message) => message !== id);
        },
    },
}));

type Submit = { url: string; fields: Record<string, string>; onRefused: (error: Error) => void };
const submits: Submit[] = [];
const realDownloadModule = { ...(await import('../../../../core/download')) };
mock.module('../../../../core/download', () => ({
    ...realDownloadModule,
    submitDownload: (url: string, fields: Record<string, string>, onRefused: (error: Error) => void) =>
        submits.push({ url, fields, onRefused }),
}));
afterAll(() => {
    mock.module('sonner', () => realSonnerModule);
    mock.module('../../../../core/download', () => realDownloadModule);
});

const { useDownloadPaths } = await import('../../../../core/drive/hooks/use-download-paths');

beforeEach(() => {
    jest.useFakeTimers();
    toasts.length = 0;
    spinning = [];
    submits.length = 0;
});
afterEach(() => {
    jest.useRealTimers();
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
    ['one item by its name', [folder], 'Starting download of "photos"'],
    ['several by their number', [folder, file], 'Starting download of 2 items'],
    ['only what goes in the zip', [folder, doc], 'Starting download of "photos"'],
])('says for three seconds that the download starts, naming %s', async (_name, items, message) => {
    await download(items);
    jest.advanceTimersByTime(2999);
    expect(spinning).toEqual([message]);
    jest.advanceTimersByTime(1);
    expect(spinning).toEqual([]);
});

test('a refusal takes the place of the starting toast, also once the view that asked is gone', async () => {
    const { onRefused } = await download([folder]);
    onRefused(new Error('No access'));
    expect(spinning).toEqual([]);
    expect(toasts).toEqual(['error: No access']);
});

test.each([
    [[file, doc], "info: 1 item can't go in a zip and is left out"],
    [[folder, doc, chat], "info: 2 items can't go in a zip and are left out"],
])('picked documents and chats are counted as left out', async (items, message) => {
    await download(items);
    expect(toasts).toEqual([message]);
});
