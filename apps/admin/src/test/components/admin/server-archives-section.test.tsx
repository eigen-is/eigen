// A backup of the whole server is restored in a terminal, so its Restore shows the commands with that backup's name
// filled in. A backup still being made, one that wrote no file and one that failed its check offer none. The users and
// teams a backup lacks stay folded under it until they are opened.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { ServerArchive } from '@workspace/lib/types/backup';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

let archives: ServerArchive[] | undefined = [];
const mutation = { isPending: false, mutate: () => {}, mutateAsync: async () => {} };
const realAdmin = { ...(await import('@workspace/lib/admin')) };
mock.module('@workspace/lib/admin', () => ({
    ...realAdmin,
    useServerArchives: () => ({ data: archives && { archives, hasS3Mounts: false }, error: null }),
    useServerBackupJobs: () => ({ data: [], isError: false }),
    useStartServerBackup: () => mutation,
    useUploadServerArchive: () => mutation,
    useDeleteServerArchive: () => mutation,
}));
afterAll(() => {
    mock.module('@workspace/lib/admin', () => realAdmin);
});

const { act, createElement } = await import('react');
const { ServerArchivesSection } = await import('../../../components/admin/server-archives-section');

const NAME = 'server-manual-full-20261101-120000.tar';
const AT = new Date('2026-11-01T12:00:00Z');
const VERIFIED: NonNullable<ServerArchive['record']> = {
    state: 'done',
    startedAt: AT,
    verify: { status: 'verified', failures: [] },
};
const archive = (patch: Partial<ServerArchive> = {}): ServerArchive => ({
    name: NAME,
    level: 'full',
    reason: 'manual',
    createdAt: AT,
    bytes: 1024,
    record: VERIFIED,
    ...patch,
});

let unmount = async () => {};
afterEach(() => unmount());
async function render(shown?: ServerArchive) {
    archives = shown && [shown];
    ({ unmount } = await renderInDocument(createElement(ServerArchivesSection, { uploadSaved: false })));
}

const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label);

test('Restore shows the commands for that backup', async () => {
    await render(archive());
    await act(async () => button('Restore')?.click());
    const commands = [...document.querySelectorAll('[role="dialog"] pre')].map((pre) => pre.textContent);
    expect(commands).toEqual([`./eigen restore ${NAME}`, `scp you@server:/opt/eigen/backups/${NAME} .`]);
});

test.each([
    ['one copied in by hand', { record: null }, true],
    ['one that lacks a user', { record: { ...VERIFIED, state: 'failed', error: 'Ada failed' } }, true],
    ['one still being made', { record: { state: 'running', startedAt: AT } }, false],
    ['one that wrote no file', { bytes: null, record: { state: 'failed', startedAt: AT } }, false],
    [
        'one that failed its check',
        { record: { ...VERIFIED, verify: { status: 'failed', failures: ['a file is missing'] } } },
        false,
    ],
] satisfies [string, Partial<ServerArchive>, boolean][])('%s offers Restore: %#', async (_name, patch, offered) => {
    await render(archive(patch));
    expect(button('Restore') !== undefined).toBe(offered);
});

test('a list that waits for the network never says that there are no backups', async () => {
    await render();
    expect(document.querySelectorAll('[aria-label="Loading"]')).toHaveLength(1);
    expect(document.body.textContent).not.toContain('No backups yet.');
});

test('the users a backup lacks open from one line', async () => {
    const homes = [{ ownerId: 'user-1', kind: 'user' as const, name: 'Ada', failed: 'its disk is gone' }];
    await render(archive({ record: { ...VERIFIED, state: 'failed', manifest: { homes } } }));
    expect(document.body.textContent).not.toContain('Ada: its disk is gone');
    await act(async () => button('Not in this backup (1)')?.click());
    expect(document.body.textContent).toContain('Ada: its disk is gone');
});
