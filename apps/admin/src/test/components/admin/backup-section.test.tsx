// Uploading an archive is the owner's alone: another admin's Backup section offers no Upload backup. A team's archive
// holds its mounts' secrets, so another admin can't create or download one either. A restore or delete asks first in
// one red confirm that names the copy it acts on, and a restore of the whole account names the person or team.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { BackupArtifact, BackupSafetyCopy } from '@workspace/lib/types/backup';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

let isOwner = false;
const backups: { artifacts: BackupArtifact[]; safetyCopies: BackupSafetyCopy[] } = { artifacts: [], safetyCopies: [] };
const mutation = { isPending: false, mutate: () => {}, mutateAsync: async () => {} };
const realAdmin = { ...(await import('@workspace/lib/admin')) };
mock.module('@workspace/lib/admin', () => ({
    ...realAdmin,
    useIsOrgOwner: () => isOwner,
    useBackupArtifacts: () => ({ data: backups, isLoading: false, isError: false }),
    useBackupJobs: () => ({ data: [], isError: false }),
    useStartBackup: () => mutation,
    useUploadBackup: () => mutation,
    useVerifyBackup: () => mutation,
    useRestoreBackup: () => mutation,
    useRestoreSafetyCopy: () => mutation,
    useDeleteBackupArtifact: () => mutation,
    useDeleteSafetyCopy: () => mutation,
}));
afterAll(() => {
    mock.module('@workspace/lib/admin', () => realAdmin);
});

const { act, createElement } = await import('react');
const { BackupSection } = await import('../../../components/admin/backup-section');

let unmount = async () => {};
afterEach(async () => {
    await unmount();
    isOwner = false;
    backups.artifacts = [];
    backups.safetyCopies = [];
});

test('the owner sees Upload backup, and another admin does not', async () => {
    ({ unmount } = await renderInDocument(
        createElement(BackupSection, { ownerId: 'user-1', ownerName: 'Ada Lovelace' }),
    ));
    expect(document.body.textContent).toContain('Create backup');
    expect(document.body.textContent).not.toContain('Upload backup');
    await unmount();

    isOwner = true;
    ({ unmount } = await renderInDocument(
        createElement(BackupSection, { ownerId: 'user-1', ownerName: 'Ada Lovelace' }),
    ));
    expect(document.body.textContent).toContain('Upload backup');
});

test("a team's archive is created and downloaded by the owner alone", async () => {
    const team = `team_${'a'.repeat(32)}`;
    backups.artifacts = [
        {
            name: `home-${team}-20261101-120000.tar.zst`,
            bytes: 1024,
            createdAt: new Date(),
            manifest: null,
            verify: { status: 'unverified', failures: [] },
        },
    ];
    const download = () => document.querySelector('button[aria-label="Download"]');
    ({ unmount } = await renderInDocument(createElement(BackupSection, { ownerId: team, ownerName: 'Design' })));
    expect(document.body.textContent).not.toContain('Create backup');
    expect(download()).toBeNull();
    expect(document.querySelector('button[aria-label="Verify"]')).not.toBeNull();
    await unmount();

    isOwner = true;
    ({ unmount } = await renderInDocument(createElement(BackupSection, { ownerId: team, ownerName: 'Design' })));
    expect(document.body.textContent).toContain('Create backup');
    expect(download()).not.toBeNull();
});

test('Restore this copy asks in a red confirm that names the copy', async () => {
    const name = 'user-1.pre-restore-20261101-120000';
    backups.safetyCopies = [{ name, kind: 'pre-restore', createdAt: new Date(), bytes: 1024, truncated: false }];
    ({ unmount } = await renderInDocument(
        createElement(BackupSection, { ownerId: 'user-1', ownerName: 'Ada Lovelace' }),
    ));
    const restore = document.querySelector('button[aria-label="Restore this copy"]');
    await act(async () => {
        restore?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.querySelector('h2')?.textContent).toBe('Restore this safety copy');
    expect(dialog?.querySelector('p')?.innerHTML).toBe(
        `Restore the copy <strong>${name}</strong>? The account goes back to the state this copy holds, and the state ` +
            "it is in now becomes a new safety copy beside it. Drive files on a remote mount are restored from the copy's " +
            'own bucket objects.',
    );
    const confirm = [...(dialog?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Restore');
    expect(confirm?.getAttribute('data-variant')).toBe('destructive');
});

test('a backup shows its size, and its restore names the person, never the id in its file name', async () => {
    backups.artifacts = [
        {
            name: 'home-user-1-20261101-120000.tar.zst',
            bytes: 1024,
            createdAt: new Date(),
            manifest: {
                kind: 'user',
                ownerId: 'user-1',
                name: 'Ada Lovelace',
                appVersion: '0.5.1',
                counts: { databases: 1, files: 0, bytes: 1024 },
                level: 'full-s3',
                mounts: [],
            },
            verify: { status: 'verified', failures: [] },
        },
    ];
    ({ unmount } = await renderInDocument(
        createElement(BackupSection, { ownerId: 'user-1', ownerName: 'Ada Lovelace' }),
    ));
    expect(document.body.textContent).toContain('1.00 KB');
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Restore"]')?.click());
    expect(document.querySelector('[role="dialog"] strong')?.textContent).toBe('Ada Lovelace');
    expect(document.body.textContent).not.toContain('user-1');
});
