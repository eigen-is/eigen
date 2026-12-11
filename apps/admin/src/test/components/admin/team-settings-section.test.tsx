// Team settings, opened with Edit, keeps the page contract and saves its email address, name, calendar access and
// settings through one save, then goes back to the view. An empty name and a quota below the minimum are refused under
// their fields and nothing is written, the empty name only once Save was pressed, a name put back to the saved one is
// left out of the save, and Cancel, or Save with nothing changed, goes back unsaved. The email address shows only with
// hosted mail on, is left out of the save while unchanged, moves off a mail domain the server has left, and a taken
// one is refused under its field. A saved address that reaches no member with a mailbox here says that its mail goes to
// the admins, and turning a saved address off, making it internal only or changing it says before Save what it costs.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { AppError } from '@workspace/lib/api-error';
import { QUOTA_MIN_MB } from '@workspace/lib/constants/settings';
import type { OrgTeam } from '@workspace/lib/types/admin';
import type { TeamSettingsRead } from '@workspace/lib/types/settings';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const TEAM: OrgTeam = { id: 't'.repeat(32), name: 'Design', createdAt: new Date() };
const mutation = { mutate: () => {}, isPending: false };
const save = mock(async (_parts: object) => {});
// The hook's own test pins which failure of its write is a taken address; here it is this one.
const TAKEN = 'This address is already in use';
const takenAddress = new AppError({ status: 409, error: { status: 409, value: TAKEN } });
const NO_ADDRESS: TeamSettingsRead = {
    calendar: { enabled: false },
    address: null,
    internalOnly: false,
    noMemberMailbox: false,
};
let teamSettings = NO_ADDRESS;
let mailEnabled = true;
afterEach(() => {
    save.mockClear();
    teamSettings = NO_ADDRESS;
    mailEnabled = true;
});

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realTeam = { ...(await import('@workspace/lib/team')) };
mock.module('@workspace/lib/team', () => ({
    ...realTeam,
    useTeamSettings: () => ({ data: teamSettings }),
    useSaveTeamSettings: () => ({ mutateAsync: save, isPending: false }),
    isTeamAddressTaken: (error: unknown) => error === takenAddress,
    useUploadTeamAvatar: () => mutation,
    useRemoveTeamAvatar: () => mutation,
}));
const realCalendar = { ...(await import('@workspace/lib/calendar')) };
mock.module('@workspace/lib/calendar', () => ({ ...realCalendar, useCalendars: () => ({ data: [] }) }));
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    useHomeDataLabel: () => 'Mail, Contacts & Calendar',
    usePublicConfig: () => ({ data: { mailEnabled, mailDomain: 'test.eigen.is' } }),
}));
// The avatars read the address book, which this test has no server for.
const realUser = { ...(await import('@workspace/ui/components/user')) };
mock.module('@workspace/ui/components/user', () => ({ ...realUser, UserAvatar: () => null }));
const realAvatarEditor = { ...(await import('@workspace/ui/components/avatar-editor')) };
mock.module('@workspace/ui/components/avatar-editor', () => ({ AvatarEditor: () => null }));
afterAll(() => {
    mock.module('@workspace/ui/components/user', () => realUser);
    mock.module('@workspace/ui/components/avatar-editor', () => realAvatarEditor);
    mock.module('@workspace/lib/team', () => realTeam);
    mock.module('@workspace/lib/calendar', () => realCalendar);
    mock.module('@workspace/lib/public', () => realPublic);
});

const { act, createElement, useEffect } = await import('react');
const router = await import('@tanstack/react-router');
const { TeamSettingsSection } = await import('../../../components/admin/team-settings-section');

const button = (label: string) =>
    [...document.querySelectorAll('button')].find((b) => b.lastChild?.textContent?.trim() === label);

// The section with its Edit pressed as it mounts, as an admin opens it.
function EditedSection() {
    useEffect(() => button('Edit')?.click(), []);
    return createElement(TeamSettingsSection, { team: TEAM, organizationId: 'org-1' });
}

function Section() {
    return createElement(TeamSettingsSection, { team: TEAM, organizationId: 'org-1' });
}

async function renderPage(component: () => ReturnType<typeof createElement>) {
    const root = router.createRootRoute({ component: router.Outlet });
    const page = router.createRoute({ getParentRoute: () => root, path: '/', component });
    const memory = router.createRouter({
        routeTree: root.addChildren([page]),
        history: router.createMemoryHistory({ initialEntries: ['/'] }),
    });
    await memory.load();
    await renderInDocument(createElement(router.RouterProvider, { router: memory }));
}

const openForm = () => renderPage(EditedSection);

const click = (label: string) => act(async () => button(label)?.click());

const SETTINGS = {
    calendar: { enabled: false },
    notifyMembers: true,
    memberOverrides: { homeDataMaxMB: undefined, defaultMountMaxSizeMB: undefined },
};

test('Team settings keeps the page contract', async () => {
    await expectFormContract({
        kind: 'page',
        render: () => createElement(EditedSection),
        submitLabel: 'Save',
        firstField: 'Team name',
        onSubmit: save,
        makeChanged: () => type('Team name', 'Studio'),
        makeInvalid: () => type('Team name', '  '),
        invalidField: 'Team name',
    });
});

test('a new name is saved trimmed with the settings, and the form goes back to the view', async () => {
    await openForm();
    await type('Team name', ' Studio ');
    await click('Save');
    expect(save.mock.calls).toEqual([
        [{ address: undefined, name: 'Studio', calendar: undefined, settings: SETTINGS }],
    ]);
    expect(button('Edit')).toBeDefined();
});

test('a name put back to the saved one is left out of the save', async () => {
    await openForm();
    await type('Team name', 'Studio');
    await type(`Mail, Contacts & Calendar (MB)`, '500');
    await type('Team name', 'Design');
    await click('Save');
    expect(save.mock.calls).toEqual([
        [
            {
                address: undefined,
                name: undefined,
                calendar: undefined,
                settings: { ...SETTINGS, memberOverrides: { homeDataMaxMB: 500, defaultMountMaxSizeMB: undefined } },
            },
        ],
    ]);
});

test('a quota below the minimum is refused under its field, and nothing is written', async () => {
    await openForm();
    await type('Default mount (MB)', String(QUOTA_MIN_MB - 1));
    await click('Save');
    expect(save).not.toHaveBeenCalled();
    const mount = field('Default mount (MB)');
    expect(mount.getAttribute('aria-invalid')).toBe('true');
    const message = document.getElementById(mount.getAttribute('aria-describedby') ?? '');
    expect(message?.textContent).toBe(`At least ${QUOTA_MIN_MB} MB`);
    expect(document.activeElement).toBe(mount);
});

test('an emptied name says so only once Save was pressed, and nothing is written', async () => {
    await openForm();
    await type('Team name', '');
    expect(document.body.textContent).not.toContain('Add a name');
    await click('Save');
    expect(save).not.toHaveBeenCalled();
    const name = field('Team name');
    expect(document.getElementById(name.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Add a name');
    expect(document.activeElement).toBe(name);
});

test('Cancel goes back to the view and writes nothing', async () => {
    await openForm();
    await type('Team name', 'Studio');
    await click('Cancel');
    expect(save).not.toHaveBeenCalled();
    expect(button('Edit')).toBeDefined();
});

test('Save with nothing changed goes back to the view and writes nothing', async () => {
    await openForm();
    await click('Save');
    expect(save).not.toHaveBeenCalled();
    expect(button('Edit')).toBeDefined();
});

const INTERNAL_ONLY_HINT = 'Only people with a mailbox on this server can send to it, in the team or not.';

const toggle = (label: string) => act(async () => field(label).click());

test('the email address is off until its switch shows the address and Internal only', async () => {
    await openForm();
    expect(field('Email address').getAttribute('aria-checked')).toBe('false');
    expect(() => field('Address')).toThrow();
    await toggle('Email address');
    expect(field('Address')).toBeDefined();
    expect(field('Internal only').getAttribute('aria-checked')).toBe('false');
    expect(document.body.textContent).toContain(INTERNAL_ONLY_HINT);
});

test('an address turned on is saved on the mail domain, internal only when switched so', async () => {
    await openForm();
    await toggle('Email address');
    await type('Address', ' Sales ');
    await toggle('Internal only');
    await click('Save');
    expect(save.mock.calls).toEqual([
        [
            {
                address: { address: 'sales@test.eigen.is', internalOnly: true },
                name: undefined,
                calendar: undefined,
                settings: SETTINGS,
            },
        ],
    ]);
});

test('an address turned on and left empty is refused under its field, and nothing is written', async () => {
    await openForm();
    await toggle('Email address');
    await click('Save');
    expect(save).not.toHaveBeenCalled();
    const address = field('Address');
    expect(document.getElementById(address.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Add an address');
    expect(document.activeElement).toBe(address);
});

test('a taken address is shown under its field, and the form stays', async () => {
    save.mockImplementationOnce(async () => {
        throw takenAddress;
    });
    await openForm();
    await toggle('Email address');
    await type('Address', 'sales');
    await click('Save');
    const address = field('Address');
    expect(address.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(address.getAttribute('aria-describedby') ?? '')?.textContent).toBe(TAKEN);
    expect(document.activeElement).toBe(address);
    expect(button('Edit')).toBeUndefined();
    await type('Address', 'billing');
    expect(document.body.textContent).not.toContain(TAKEN);
});

test('an address turned off is saved as none, which frees it', async () => {
    teamSettings = { ...NO_ADDRESS, address: 'sales@test.eigen.is', internalOnly: true };
    await openForm();
    expect(field('Address')).toHaveProperty('value', 'sales');
    await toggle('Email address');
    await click('Save');
    expect(save.mock.calls[0]?.[0]).toMatchObject({ address: { address: null, internalOnly: false } });
});

test('with hosted mail off there is no email address switch', async () => {
    mailEnabled = false;
    await openForm();
    expect(() => field('Email address')).toThrow();
});

const NO_MEMBER_NOTE =
    "No member has a mailbox on this server, so mail to this address goes to the organization's admins.";
const SALES = { ...NO_ADDRESS, address: 'sales@test.eigen.is' };

test('an address that reaches no member with a mailbox here says its mail goes to the admins', async () => {
    teamSettings = { ...SALES, noMemberMailbox: true };
    await renderPage(Section);
    expect(document.body.textContent).toContain(NO_MEMBER_NOTE);
});

test('an address that reaches a member with a mailbox here has no note', async () => {
    teamSettings = SALES;
    await renderPage(Section);
    expect(document.body.textContent).toContain('sales@test.eigen.is');
    expect(document.body.textContent).not.toContain(NO_MEMBER_NOTE);
});

test('a team without an address shows None and no note', async () => {
    teamSettings = { ...NO_ADDRESS, noMemberMailbox: true };
    await renderPage(Section);
    expect(document.body.textContent).toContain('Email addressNone');
    expect(document.body.textContent).not.toContain(NO_MEMBER_NOTE);
});

const OFF_WARNING =
    "Turning this off frees the address. The team's events stop sending updates to guests outside this server, and mail to the address is refused.";
const CLOSED_WARNING =
    "Guests outside this server can't reply to the team's events any more: their replies to this address are refused.";
const CHANGED_WARNING = 'The old address is freed at once, and replies to it bounce.';

test('turning a saved address off warns what its events lose, and Save still saves it as none', async () => {
    teamSettings = SALES;
    await openForm();
    expect(document.body.textContent).not.toContain(OFF_WARNING);
    await toggle('Email address');
    expect(document.body.textContent).toContain(OFF_WARNING);
    await click('Save');
    expect(save.mock.calls[0]?.[0]).toMatchObject({ address: { address: null, internalOnly: false } });
});

test('making a saved open address internal only warns that guests can no longer reply', async () => {
    teamSettings = SALES;
    await openForm();
    expect(document.body.textContent).not.toContain(CLOSED_WARNING);
    await toggle('Internal only');
    expect(document.body.textContent).toContain(CLOSED_WARNING);
    expect(document.body.textContent).not.toContain(OFF_WARNING);
    await click('Save');
    expect(save.mock.calls[0]?.[0]).toMatchObject({ address: { address: 'sales@test.eigen.is', internalOnly: true } });
});

test('changing a saved address warns that the old one is freed', async () => {
    teamSettings = SALES;
    await openForm();
    expect(document.body.textContent).not.toContain(CHANGED_WARNING);
    await type('Address', 'deals');
    expect(document.body.textContent).toContain(CHANGED_WARNING);
    await click('Save');
    expect(save.mock.calls[0]?.[0]).toMatchObject({ address: { address: 'deals@test.eigen.is', internalOnly: false } });
});

test('turning an address on warns of nothing', async () => {
    await openForm();
    await toggle('Email address');
    await type('Address', 'sales');
    await toggle('Internal only');
    for (const warning of [OFF_WARNING, CLOSED_WARNING, CHANGED_WARNING]) {
        expect(document.body.textContent).not.toContain(warning);
    }
});
