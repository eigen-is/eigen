// Backups keeps the page contract, and its Save sends only the backup settings that changed. A saved secret is never
// shown: the page opens with nothing to save and saves the bucket with it blank, until the bucket moves, which asks for
// it again. The number of backups to keep can be emptied and retyped, and one the server refuses saves nothing. A save
// that brings a notice about the bucket shows it until dismissed.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { BACKUP_KEEP_MAX } from '@workspace/lib/constants/backup';
import type { ServerSettingsView } from '@workspace/lib/types/settings';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument, unmountAllRoots } from '@workspace/ui/test/render-in-document';

installHappyDom();

const BACKUPS: ServerSettingsView['backups'] = {
    schedule: { enabled: false, hourUtc: 2, withS3: false, keep: 7 },
    upload: {
        enabled: false,
        s3: { endpoint: '', bucket: '', prefix: '', accessKeyId: '', secretSaved: false },
        keep: 30,
    },
};
// The backup bucket with its secret saved, as the owner reads it.
const destination = { endpoint: 'https://backups.example.com', bucket: 'eigen-backups', prefix: '', accessKeyId: 'B1' };
const WITH_SAVED_SECRET: ServerSettingsView['backups'] = {
    ...BACKUPS,
    upload: { enabled: true, s3: { ...destination, secretSaved: true }, keep: 30 },
};
let backups = BACKUPS;
let hasS3Mounts = false;
const mutation = { mutate: () => {}, mutateAsync: async () => {}, isPending: false };
const save = mock(async (_body: object): Promise<{ notice?: string; warning?: string }> => ({}));
afterEach(() => {
    backups = BACKUPS;
    hasS3Mounts = false;
    save.mockClear();
});

// The settings and backup hooks are stubbed so the page needs no server. Copies, because mock.module rewrites a loaded
// module's exports in place, and afterAll puts the originals back.
const realSettings = { ...(await import('@workspace/lib/settings')) };
mock.module('@workspace/lib/settings', () => ({
    ...realSettings,
    useServerSettings: () => ({ data: { backups }, isLoading: false }),
    useUpdateServerSettings: () => ({ ...mutation, mutateAsync: save }),
}));
const realAdmin = { ...(await import('@workspace/lib/admin')) };
mock.module('@workspace/lib/admin', () => ({
    ...realAdmin,
    useServerArchives: () => ({ data: { archives: [], hasS3Mounts }, isLoading: false, isError: false }),
    useServerBackupJobs: () => ({ data: [], isError: false }),
    useStartServerBackup: () => mutation,
    useUploadServerArchive: () => mutation,
    useDeleteServerArchive: () => mutation,
    useCheckBackupDestination: () => mutation,
}));
afterAll(() => {
    mock.module('@workspace/lib/settings', () => realSettings);
    mock.module('@workspace/lib/admin', () => realAdmin);
});

const { act, createElement } = await import('react');
const router = await import('@tanstack/react-router');
const { BackupSettingsPage } = await import('../../../components/admin/backup-settings');

async function openPage() {
    const root = router.createRootRoute({ component: router.Outlet });
    const page = router.createRoute({ getParentRoute: () => root, path: '/', component: BackupSettingsPage });
    const memory = router.createRouter({
        routeTree: root.addChildren([page]),
        history: router.createMemoryHistory({ initialEntries: ['/'] }),
    });
    await memory.load();
    return renderInDocument(createElement(router.RouterProvider, { router: memory }));
}

const button = (label: string) =>
    [...document.querySelectorAll('button')].find((b) => b.lastChild?.textContent?.trim() === label);
const input = (label: string) => {
    const found = field(label);
    if (!(found instanceof HTMLInputElement)) throw new Error(`no ${label} field`);
    return found;
};
const clickSave = async () => {
    await act(async () => button('Save')?.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
};

test('Backups keeps the page contract', async () => {
    await expectFormContract({
        kind: 'page',
        render: () => createElement(BackupSettingsPage),
        submitLabel: 'Save',
        firstField: 'Back up every night',
        onSubmit: save,
        makeChanged: () => act(async () => field('Back up every night').click()),
        makeInvalid: () => act(async () => field('Upload to a backup bucket').click()),
        invalidField: 'Endpoint',
    });
});

test('a change to the schedule alone saves the schedule and nothing else', async () => {
    await openPage();
    await act(async () => field('Back up every night').click());
    await type('Nightly backups to keep', '14');
    await clickSave();
    expect(save.mock.calls).toEqual([[{ backups: { schedule: { enabled: true, keep: 14 } } }]]);
});

test('the backups to keep can be emptied and retyped, and a number out of range saves nothing', async () => {
    const keep = 'Backups to keep in the bucket';
    backups = WITH_SAVED_SECRET;
    await openPage();
    for (const value of ['', '0', String(BACKUP_KEEP_MAX + 1), '2.5']) {
        await type(keep, value);
        expect(input(keep).value).toBe(value);
        await clickSave();
        expect(document.getElementById(input(keep).getAttribute('aria-describedby') ?? '')?.textContent).toBe(
            `Use a whole number from 1 to ${BACKUP_KEEP_MAX}`,
        );
        expect(save).not.toHaveBeenCalled();
    }
    await type(keep, '5');
    await clickSave();
    expect(save.mock.calls).toEqual([[{ backups: { upload: { keep: 5 } } }]]);
});

test('a half switched off with its number emptied saves without that number', async () => {
    backups = { schedule: { ...BACKUPS.schedule, enabled: true }, upload: WITH_SAVED_SECRET.upload };
    await openPage();
    await type('Nightly backups to keep', '');
    await act(async () => field('Back up every night').click());
    await type('Backups to keep in the bucket', '0');
    await act(async () => field('Upload to a backup bucket').click());
    await clickSave();
    expect(save.mock.calls).toEqual([[{ backups: { schedule: { enabled: false }, upload: { enabled: false } } }]]);
});

test('the backups page with a saved secret opens with nothing to save', async () => {
    backups = WITH_SAVED_SECRET;
    await openPage();
    await act(async () => button('Save')?.click());
    expect(save).not.toHaveBeenCalled();
});

test('a blank backup secret saves, the bucket sent whole', async () => {
    backups = WITH_SAVED_SECRET;
    await openPage();
    await type('Region', 'eu-west-1');
    await clickSave();
    const s3 = { ...destination, region: 'eu-west-1', secretAccessKey: '' };
    expect(save.mock.calls).toEqual([[{ backups: { upload: { s3 } } }]]);
});

test('a changed backup bucket marks its secret field invalid and saves nothing', async () => {
    backups = WITH_SAVED_SECRET;
    await openPage();
    await type('Bucket', 'elsewhere');
    await clickSave();
    expect(save).not.toHaveBeenCalled();
    expect(input('Secret access key').getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(input('Secret access key'));
});

test('a notice the save brings shows until dismissed', async () => {
    backups = WITH_SAVED_SECRET;
    save.mockImplementationOnce(async () => ({ notice: 'Write the keys down.', warning: 'Versioning is off.' }));
    await openPage();
    await type('Region', 'eu-west-1');
    await clickSave();
    expect(document.body.textContent).toContain('Write the keys down.');
    expect(document.body.textContent).toContain('Versioning is off.');
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')?.click());
    expect(document.body.textContent).not.toContain('Write the keys down.');
});

test('what to back up is a choice only while a mount keeps its files in a bucket', async () => {
    await openPage();
    expect(() => field('What to back up')).toThrow();
    await unmountAllRoots();
    hasS3Mounts = true;
    await openPage();
    expect(field('What to back up').getAttribute('role')).toBe('combobox');
});
