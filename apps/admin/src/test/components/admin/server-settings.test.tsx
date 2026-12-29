// Server settings keeps the page contract, and its one save carries only the drafts that changed: a new organization
// name alone sends the name and nothing else, and an emptied one says so only once Save was pressed. Send test mail is
// a button of its own, so Enter in a field saves rather than sending, and a click sends without saving. A save refused
// for an incomplete bucket says which field under it and focuses that field. A saved secret is never shown: the page
// opens with nothing to save, and saves and tests the default storage with it blank. A bucket typed before a switch
// away from S3 is still there on the way back, and a save without S3 leaves it out. Each switch is named by its label
// and described by its sentence. The days the security log keeps are a whole number between the allowed bounds. A quota
// can be emptied and retyped, and Save refuses an empty one under its field. Only an owner with 2FA of their own gets
// the switch that requires it.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { UPLOAD_CAP_MAX_MB } from '@workspace/lib/constants/mount';
import { SECURITY_LOG_DAYS_MAX, SECURITY_LOG_DAYS_MIN } from '@workspace/lib/constants/settings';
import type { ServerSettingsView } from '@workspace/lib/types/settings';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pressEnter } from '@workspace/ui/test/press-enter';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const SETTINGS: ServerSettingsView = {
    quotas: { homeDataMaxMB: 100, defaultMountMaxSizeMB: 500, maxUploadSizeMB: 35, trashRetentionDays: 30 },
    defaults: { mount: { storageType: 'local-fullnames' } },
    onboarding: {
        waitlist: { enabled: false },
        autoAddOwnerContact: false,
        welcomeMail: { enabled: false, subject: '', body: '' },
        inviteEmail: { subject: '', body: '' },
    },
    guests: { openSignup: false, inactivityDays: 7 },
    landing: {
        links: [
            { title: 'Docs', url: 'https://docs.example.com' },
            { title: ' ', url: 'https://blog.example.com' },
        ],
        showInstall: false,
    },
    notifications: {
        email: {
            guestOnAclAdd: true,
            userOnAclAdd: false,
            userOnCalendarInvite: true,
            ownerOnAccessRequest: true,
            guestOnAssign: true,
            userOnAssign: false,
        },
    },
    mail: { senderName: '', senderAddress: '', relaySendsAsUsers: false },
    backups: {
        schedule: { enabled: false, hourUtc: 2, withS3: false, keep: 7 },
        upload: {
            enabled: false,
            s3: { endpoint: '', bucket: '', prefix: '', accessKeyId: '', secretSaved: false },
            keep: 30,
        },
    },
    sharing: { publicLinks: false },
    security: { logDays: 90, requireTwoFactor: false },
};
let settings = SETTINGS;
let ownerHasTwoFactor = true;
const mutation = { mutate: () => {}, mutateAsync: async () => {}, isPending: false };
const check = mock(async (_input: object) => ({ ok: true, message: 'Connected' }));
const save = mock(async (_parts: object) => null);
const sendTestMail = mock(() => {});
afterEach(() => {
    settings = SETTINGS;
    ownerHasTwoFactor = true;
    save.mockClear();
    check.mockClear();
    sendTestMail.mockClear();
});

// The settings hooks and the public config are stubbed so the page needs no server, and the sections this test
// doesn't read draw nothing. Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts
// the originals back.
const realSettings = { ...(await import('@workspace/lib/settings')) };
mock.module('@workspace/lib/settings', () => ({
    ...realSettings,
    useServerSettings: () => ({ data: settings, isLoading: false }),
    useServerStatus: () => ({ data: undefined }),
    useSaveServerSettingsPage: () => ({ ...mutation, mutateAsync: save }),
    useCheckS3Connection: () => ({ ...mutation, mutateAsync: check }),
    useHardenS3Bucket: () => mutation,
    useSendTestMail: () => ({ ...mutation, mutate: sendTestMail }),
}));
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePublicConfig: () => ({
        data: { orgId: 'org-1', orgName: 'Acme', domain: 'acme.test', mailDomain: 'acme.test' },
    }),
    useMailEnabled: () => true,
    useHomeDataLabel: () => 'Mail, Contacts & Calendar',
}));
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useTwoFactorEnabled: () => ({ data: ownerHasTwoFactor }),
}));
const realStatus = { ...(await import('../../../components/admin/server-status-section')) };
mock.module('../../../components/admin/server-status-section', () => ({ ServerStatusSection: () => null }));
afterAll(() => {
    mock.module('@workspace/lib/settings', () => realSettings);
    mock.module('@workspace/lib/public', () => realPublic);
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('../../../components/admin/server-status-section', () => realStatus);
});

const { act, createElement } = await import('react');
const router = await import('@tanstack/react-router');
const { ServerSettingsPage } = await import('../../../components/admin/server-settings');

async function openPage() {
    const root = router.createRootRoute({ component: router.Outlet });
    const page = router.createRoute({ getParentRoute: () => root, path: '/', component: ServerSettingsPage });
    const memory = router.createRouter({
        routeTree: root.addChildren([page]),
        history: router.createMemoryHistory({ initialEntries: ['/'] }),
    });
    await memory.load();
    return renderInDocument(createElement(router.RouterProvider, { router: memory }));
}

const button = (label: string) =>
    [...document.querySelectorAll('button')].find((b) => b.lastChild?.textContent?.trim() === label);

test('Server settings keeps the page contract', async () => {
    await expectFormContract({
        kind: 'page',
        render: () => createElement(ServerSettingsPage),
        submitLabel: 'Save',
        firstField: 'Organization name',
        onSubmit: save,
        makeChanged: () => type('Organization name', 'Acme Labs'),
        makeInvalid: () => type('Organization name', ' '),
        invalidField: 'Organization name',
    });
});

test('a new organization name alone saves the trimmed name and nothing else', async () => {
    await openPage();
    await type('Organization name', ' Acme Labs ');
    await act(async () => pressEnter(field('Organization name')));
    expect(save.mock.calls).toEqual([[{ orgName: 'Acme Labs', settings: undefined }]]);
});

test('an emptied organization name says so only once Save was pressed', async () => {
    await openPage();
    await type('Organization name', '');
    expect(document.body.textContent).not.toContain('Add a name');
    await act(async () => button('Save')?.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(save).not.toHaveBeenCalled();
    const name = field('Organization name');
    expect(document.getElementById(name.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Add a name');
    expect(document.activeElement).toBe(name);
});

test('a change put back by hand leaves nothing to save', async () => {
    await openPage();
    await type('Organization name', 'Acme Labs');
    await type('Organization name', 'Acme');
    await act(async () => button('Save')?.click());
    expect(save).not.toHaveBeenCalled();
});

test('Send test mail sends without saving, and Enter in a field saves rather than sending', async () => {
    await openPage();
    const send = button('Send test mail');
    expect(send?.type).toBe('button');
    await act(async () => send?.click());
    expect(sendTestMail).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();

    await type('Max upload (MB)', '50');
    await act(async () => pressEnter(field('Max upload (MB)')));
    expect(sendTestMail).toHaveBeenCalledTimes(1);
    expect(save.mock.calls).toEqual([[{ orgName: undefined, settings: { quotas: { maxUploadSizeMB: 50 } } }]]);
});

test('a save refused for an incomplete bucket says so under the field and focuses it', async () => {
    settings = { ...SETTINGS, defaults: { mount: { storageType: 's3' } } };
    await openPage();
    await type('Organization name', 'Acme Labs');
    await act(async () => button('Save')?.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(save).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field('Endpoint'));
    expect(document.getElementById(field('Endpoint').getAttribute('aria-describedby') ?? '')?.textContent).toBe(
        'Add an endpoint',
    );
});

test('the default storage shows its secret as saved, and saves and tests the bucket with it blank', async () => {
    const shown = { endpoint: 'https://s3.example.com', bucket: 'eigen', prefix: '', accessKeyId: 'AKIA1' };
    settings = { ...SETTINGS, defaults: { mount: { storageType: 's3', s3Config: { ...shown, secretSaved: true } } } };
    await openPage();
    const secret = field('Secret access key');
    if (!(secret instanceof HTMLInputElement)) throw new Error('no secret field');
    expect(secret.value).toBe('');
    expect(secret.placeholder).toBe('Saved. Leave empty to keep it');

    await type('Region', 'eu-west-1');
    const blank = { ...shown, region: 'eu-west-1', secretAccessKey: '' };
    await act(async () => button('Test connection')?.click());
    expect(check.mock.calls).toEqual([[{ ...blank, saved: 'default' }]]);
    await act(async () => button('Save')?.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(save.mock.calls).toEqual([[{ orgName: undefined, settings: { defaults: { mount: { s3Config: blank } } } }]]);
});

const pick = (element: Element | null | undefined) =>
    act(async () => {
        if (!element) throw new Error('nothing to click');
        element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
// The storage type is the page's only select.
const pickStorageType = async (label: string) => {
    await pick(document.querySelector('[role="combobox"]'));
    await pick([...document.querySelectorAll('[role="option"]')].find((option) => option.textContent === label));
};

test('the typed S3 fields survive a switch away from S3 and back', async () => {
    await openPage();
    await pickStorageType('S3 bucket');
    await type('Endpoint', 'https://s3.example.com');
    await type('Bucket', 'eigen');
    await pickStorageType('Local (full names)');
    await pickStorageType('S3 bucket');
    const endpoint = field('Endpoint');
    if (!(endpoint instanceof HTMLInputElement)) throw new Error('no endpoint field');
    expect(endpoint.value).toBe('https://s3.example.com');
});

test('a switch away from S3 saves the type without the bucket typed before it', async () => {
    await openPage();
    await pickStorageType('S3 bucket');
    await type('Endpoint', 'https://s3.example.com');
    await pickStorageType('Local (ID-based)');
    await act(async () => button('Save')?.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(save.mock.calls).toEqual([
        [{ orgName: undefined, settings: { defaults: { mount: { storageType: 'local-id' } } } }],
    ]);
});

// The default storage with its secret saved, as the owner reads it.
const withSavedSecret: ServerSettingsView = {
    ...SETTINGS,
    defaults: {
        mount: {
            storageType: 's3',
            s3Config: {
                endpoint: 'https://s3.example.com',
                bucket: 'eigen',
                prefix: '',
                accessKeyId: 'A1',
                secretSaved: true,
            },
        },
    },
};

test('the settings page with a saved secret opens with nothing to save', async () => {
    settings = withSavedSecret;
    await openPage();
    await act(async () => button('Save')?.click());
    expect(save).not.toHaveBeenCalled();
});

test('each notification switch is named by its label and described by its sentence', async () => {
    await openPage();
    const tag = [...document.querySelectorAll('label')].find(
        (l) => l.textContent === 'Email users for calendar invites',
    );
    const toggle = tag && document.getElementById(tag.htmlFor);
    expect(toggle?.getAttribute('role')).toBe('switch');
    const description = document.getElementById(toggle?.getAttribute('aria-describedby') ?? '');
    expect(description?.textContent).toBe("An invitation can't wait, and Google Calendar and Outlook email it too.");
});

test('a quota can be emptied and retyped, and an empty one saves nothing', async () => {
    await openPage();
    const quotas = {
        'Mail, Contacts & Calendar (MB)': 'Use at least 10 MB',
        'Default mount (MB)': 'Use at least 10 MB',
        'Max upload (MB)': `Use 1 to ${UPLOAD_CAP_MAX_MB} MB`,
        'Trash retention (days)': 'Use a whole number, 0 or more',
    };
    for (const [label, message] of Object.entries(quotas)) {
        const quota = field(label);
        if (!(quota instanceof HTMLInputElement)) throw new Error(`${label} is no input`);
        const saved = quota.value;
        await type(label, '');
        expect(quota.value).toBe('');
        await act(async () => pressEnter(quota));
        const described = quota.getAttribute('aria-describedby')?.split(' ').at(-1);
        expect(document.getElementById(described ?? '')?.textContent).toBe(message);
        expect(save).not.toHaveBeenCalled();
        await type(label, saved);
    }
    await act(async () => button('Save')?.click());
    expect(save).not.toHaveBeenCalled();
});

test("a quota's first digit can be replaced, with the zeros after it left alone", async () => {
    await openPage();
    const mount = field('Default mount (MB)');
    if (!(mount instanceof HTMLInputElement)) throw new Error('the quota is no input');
    await type('Default mount (MB)', '00');
    expect(mount.value).toBe('00');
});

test("the security log's days save as a whole number within the bounds, and say so under the field otherwise", async () => {
    await openPage();
    const days = 'Days to keep the security log';
    for (const value of [String(SECURITY_LOG_DAYS_MIN - 1), String(SECURITY_LOG_DAYS_MAX + 1), '7.5']) {
        await type(days, value);
        expect(field(days).getAttribute('aria-invalid')).toBe('true');
        expect(document.getElementById(field(days).getAttribute('aria-describedby') ?? '')?.textContent).toBe(
            `Use a whole number from ${SECURITY_LOG_DAYS_MIN} to ${SECURITY_LOG_DAYS_MAX}`,
        );
        await act(async () => pressEnter(field(days)));
        expect(save).not.toHaveBeenCalled();
    }
    await type(days, String(SECURITY_LOG_DAYS_MIN));
    expect(field(days).getAttribute('aria-invalid')).toBeNull();
    await act(async () => pressEnter(field(days)));
    expect(save.mock.calls).toEqual([
        [{ orgName: undefined, settings: { security: { logDays: SECURITY_LOG_DAYS_MIN } } }],
    ]);
});

const switchNames = () =>
    [...document.querySelectorAll('[role="switch"]')].map(
        ({ id }) => document.querySelector(`label[for="${id}"]`)?.textContent,
    );

test('the owner requires 2FA with a switch, and a change of the log days in the same save keeps it', async () => {
    await openPage();
    expect(switchNames()).toContain('Require two-factor authentication');
    const required = field('Require two-factor authentication');
    expect(required.getAttribute('aria-checked')).toBe('false');
    await act(async () => required.click());
    await type('Days to keep the security log', '45');
    await act(async () => pressEnter(field('Days to keep the security log')));
    expect(save.mock.calls).toEqual([
        [{ orgName: undefined, settings: { security: { requireTwoFactor: true, logDays: 45 } } }],
    ]);
});

test('an owner without 2FA gets the way to set it up in place of the switch', async () => {
    ownerHasTwoFactor = false;
    await openPage();
    expect(switchNames()).not.toContain('Require two-factor authentication');
    const link = [...document.querySelectorAll('a')].find((a) => a.textContent === 'Set up two-factor authentication');
    expect(link?.getAttribute('href')).toEndWith('/security/2fa');
});

test('the storage type select is tied to its label', async () => {
    await openPage();
    expect(field('Storage type').getAttribute('role')).toBe('combobox');
});
