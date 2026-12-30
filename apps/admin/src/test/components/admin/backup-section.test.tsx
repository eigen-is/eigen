// Uploading an archive is the owner's alone: another admin's Backup section offers no Upload backup. A team's archive
// holds its mounts' secrets, so another admin can't create or download one either. A restore or delete asks first in
// one red confirm that names the copy it acts on, and a restore of the whole account names the person or team. A list
// that isn't there yet says so or waits, and never that there are no backups. The line that a backup was made or checked
// goes with that backup, and what a restore or a failure says stays.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { BackupArtifact, BackupJob, BackupSafetyCopy } from '@workspace/lib/types/backup';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { menuRows } from '@workspace/ui/test/menu-rows';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

let isOwner = false;
const backups: { artifacts: BackupArtifact[]; safetyCopies: BackupSafetyCopy[] } = { artifacts: [], safetyCopies: [] };
// A read that waits for the network or that failed has no backups to give.
const loaded: { data: typeof backups | undefined; error: Error | null } = {
    data: backups,
    error: null,
};
let backupRead = loaded;
let jobs: BackupJob[] = [];
const mutation = { isPending: false, mutate: () => {}, mutateAsync: async () => {} };
const realAdmin = { ...(await import('@workspace/lib/admin')) };
mock.module('@workspace/lib/admin', () => ({
    ...realAdmin,
    useIsOrgOwner: () => isOwner,
    useBackupArtifacts: () => backupRead,
    useBackupJobs: () => ({ data: jobs, isError: false }),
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

const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label);

// The rows of the first backup's ⋮ menu, which Radix opens on a pointer press.
async function menuOfFirst() {
    const menu = document.querySelector('button[aria-label="More actions"]');
    await act(async () => {
        menu?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    return menuRows();
}

let unmount = async () => {};
afterEach(async () => {
    await unmount();
    isOwner = false;
    backupRead = loaded;
    jobs = [];
    backups.artifacts = [];
    backups.safetyCopies = [];
});

test('the owner sees Upload backup, and another admin does not', async () => {
    ({ unmount } = await renderInDocument(
        createElement(BackupSection, { ownerId: 'user-1', ownerName: 'Ada Lovelace' }),
    ));
    expect(document.body.textContent).toContain('Back up now');
    expect(document.body.textContent).not.toContain('Upload backup');
    await unmount();

    isOwner = true;
    ({ unmount } = await renderInDocument(
        createElement(BackupSection, { ownerId: 'user-1', ownerName: 'Ada Lovelace' }),
    ));
    expect(document.body.textContent).toContain('Upload backup');
});

test.each([
    { read: 'waits for the network', error: null, shown: undefined },
    { read: 'failed', error: new Error('Server error (500)'), shown: 'Could not load the backups. Server error (500)' },
])('a list whose read $read never says that there are no backups', async ({ error, shown }) => {
    backupRead = { data: undefined, error };
    ({ unmount } = await renderInDocument(
        createElement(BackupSection, { ownerId: 'user-1', ownerName: 'Ada Lovelace' }),
    ));
    expect(document.body.textContent).not.toContain('No backups yet.');
    expect(document.querySelectorAll('[aria-label="Loading"]')).toHaveLength(shown ? 0 : 1);
    expect(document.body.textContent).toContain(shown ?? 'Backups');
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
    ({ unmount } = await renderInDocument(createElement(BackupSection, { ownerId: team, ownerName: 'Design' })));
    expect(document.body.textContent).not.toContain('Back up now');
    expect(button('Verify')).toBeDefined();
    expect(await menuOfFirst()).toEqual(['Delete']);
    await unmount();

    isOwner = true;
    ({ unmount } = await renderInDocument(createElement(BackupSection, { ownerId: team, ownerName: 'Design' })));
    expect(document.body.textContent).toContain('Back up now');
    expect(await menuOfFirst()).toEqual(['Download', '—', 'Delete']);
});

test('Restore on a safety copy asks in a red confirm that names the copy', async () => {
    const name = 'user-1.pre-restore-20261101-120000';
    backups.safetyCopies = [{ name, kind: 'pre-restore', createdAt: new Date(), bytes: 1024, truncated: false }];
    ({ unmount } = await renderInDocument(
        createElement(BackupSection, { ownerId: 'user-1', ownerName: 'Ada Lovelace' }),
    ));
    await act(async () => button('Restore')?.click());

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
    await act(async () => button('Restore')?.click());
    expect(document.querySelector('[role="dialog"] strong')?.textContent).toBe('Ada Lovelace');
    expect(document.body.textContent).not.toContain('user-1');
});

test('a backup that failed its check offers no Restore, and its failures open from one line', async () => {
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
            verify: { status: 'failed', failures: ['mail.db is damaged', 'a file is missing'] },
        },
    ];
    ({ unmount } = await renderInDocument(
        createElement(BackupSection, { ownerId: 'user-1', ownerName: 'Ada Lovelace' }),
    ));
    expect(button('Restore')).toBeUndefined();
    expect(document.body.textContent).not.toContain('mail.db is damaged');
    await act(async () => button('Failed checks (2)')?.click());
    expect(document.body.textContent).toContain('mail.db is damaged');
    expect(await menuOfFirst()).toEqual(['Verify again', 'Download', '—', 'Delete']);
});

const MADE = 'home-user-1-20261101-120000.tar.zst';
const finished = (patch: Partial<BackupJob>): BackupJob => ({
    id: 'job-1',
    kind: 'backup',
    ownerId: 'user-1',
    state: 'done',
    progress: { step: 'packing', done: 1, total: 1 },
    artifact: MADE,
    startedAt: new Date(),
    ...patch,
});
const listed = (name: string): BackupArtifact => ({
    name,
    bytes: 1024,
    createdAt: new Date(),
    manifest: null,
    verify: { status: 'unverified', failures: [] },
});

test.each([
    { what: 'a backup that is listed', job: {}, names: [MADE], line: 'Backup created' },
    { what: 'a deleted backup', job: {}, names: [], line: undefined },
    { what: 'a deleted backup beside another', job: {}, names: ['other.tar.zst'], line: undefined },
    { what: 'the check of a deleted backup', job: { kind: 'verify' }, names: [], line: undefined },
    { what: 'a restore from a deleted backup', job: { kind: 'restore' }, names: [], line: 'Account restored' },
    {
        what: 'a failed backup',
        job: { state: 'failed', error: 'The disk is full' },
        names: [],
        line: 'Creating backup failed: The disk is full',
    },
] satisfies { what: string; job: Partial<BackupJob>; names: string[]; line: string | undefined }[])(
    'the line of a finished job goes with its backup: $what',
    async ({ job, names, line }) => {
        jobs = [finished(job)];
        backups.artifacts = names.map(listed);
        ({ unmount } = await renderInDocument(
            createElement(BackupSection, { ownerId: 'user-1', ownerName: 'Ada Lovelace' }),
        ));
        expect(document.querySelectorAll('button[aria-label="Dismiss"]')).toHaveLength(line ? 1 : 0);
        expect(document.body.textContent).toContain(line ?? 'Backups');
    },
);

test('while the list loads, the line of a finished backup stays', async () => {
    jobs = [finished({})];
    backupRead = { data: undefined, error: null };
    ({ unmount } = await renderInDocument(
        createElement(BackupSection, { ownerId: 'user-1', ownerName: 'Ada Lovelace' }),
    ));
    expect(document.body.textContent).toContain('Backup created');
});
