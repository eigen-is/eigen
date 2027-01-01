// Team settings, opened with Edit, keeps the page contract and saves its email address, name, calendar access and
// settings through one save, then goes back to the view. An empty name and a quota below the minimum are refused under
// their fields and nothing is written, the empty name only once Save was pressed, a name put back to the saved one is
// left out of the save, and Cancel, or Save with nothing changed, goes back unsaved. With hosted mail on, a choice gives
// the team no address, copies to every member or a mailbox: each shows its own fields, keeps the typed address, sends
// the address only when something changed and warns before Save of what a switch costs. A taken address is refused
// under its field. The view names the address, its kind and whether its mail reaches anyone.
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
    mailbox: false,
    internalOnly: false,
    aliases: [],
    noMemberMailbox: false,
};
let teamSettings: TeamSettingsRead | undefined = NO_ADDRESS;
let settingsError: Error | null = null;
let calendarList: { data?: object[]; isLoading: boolean; error?: Error } = { data: [], isLoading: false };
let mailEnabled = true;
const ADA = { userId: 'a'.repeat(32), ref: 'a'.repeat(32), email: 'ada@test.eigen.is', name: 'Ada' };
let teamMembers = [ADA];
afterEach(() => {
    save.mockClear();
    teamMembers = [ADA];
    teamSettings = NO_ADDRESS;
    settingsError = null;
    calendarList = { data: [], isLoading: false };
    mailEnabled = true;
});

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realTeam = { ...(await import('@workspace/lib/team')) };
mock.module('@workspace/lib/team', () => ({
    ...realTeam,
    useTeamSettings: () => ({ data: teamSettings, error: settingsError }),
    useTeamMembers: () => ({ data: teamMembers }),
    useSaveTeamSettings: () => ({ mutateAsync: save, isPending: false }),
    isTeamAddressTaken: (error: unknown) => error === takenAddress,
    useUploadTeamAvatar: () => mutation,
    useRemoveTeamAvatar: () => mutation,
}));
const realCalendar = { ...(await import('@workspace/lib/calendar')) };
mock.module('@workspace/lib/calendar', () => ({ ...realCalendar, useCalendars: () => calendarList }));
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
    expect(message?.textContent).toBe(`Use at least ${QUOTA_MIN_MB} MB`);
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

test('Edit stays out of the focus on open and takes it back after Cancel and Save', async () => {
    await renderPage(Section);
    expect(document.activeElement === button('Edit')).toBe(false);
    await click('Edit');
    await click('Cancel');
    expect(document.activeElement === button('Edit')).toBe(true);
    await click('Edit');
    await click('Save');
    expect(document.activeElement === button('Edit')).toBe(true);
});

const INTERNAL_ONLY_HINT = 'Only people with a mailbox on this server can send to it, in the team or not.';
const OFF_HINT = 'The team has no address, so it gets no mail.';
const COPIES_HINT = 'Each member gets a copy in their own inbox and answers from their own address.';
const MAILBOX_HINT = 'Mail lands in one mailbox that every member opens in Mail and answers from as the team.';

const shown = () => document.body.textContent;
const toggle = (label: string) => act(async () => field(label).click());

// Picks an option of the Team mail select, as a press on it and then on the option does.
async function choose(option: string) {
    const press = (element: Element | undefined) =>
        act(async () => {
            element?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
            element?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
            element?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
    await press(field('Team mail'));
    const row = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === option);
    if (!row) throw new Error(`no option ${option}`);
    await press(row);
    // A closed select gives its focus back on the next timer, which would take it from what the test does next.
    await act(() => new Promise<void>((resolve) => setTimeout(resolve)));
}

const SALES = { ...NO_ADDRESS, address: 'sales@test.eigen.is' };
const SALES_INTERNAL = { ...SALES, internalOnly: true };
const SALES_MAILBOX = { ...SALES, mailbox: true };

test('Off shows no address, and says what it does', async () => {
    await openForm();
    expect(field('Team mail').textContent).toBe('Off');
    expect(shown()).toContain(OFF_HINT);
    expect(() => field('Address')).toThrow();
    expect(() => field('Internal only')).toThrow();
});

test('Copy to every member shows the address and Internal only, and says what it does', async () => {
    await openForm();
    await choose('Copy to every member');
    expect(field('Team mail').textContent).toBe('Copy to every member');
    expect(shown()).toContain(COPIES_HINT);
    expect(shown()).not.toContain(OFF_HINT);
    expect(field('Address')).toBeDefined();
    expect(field('Internal only').getAttribute('aria-checked')).toBe('false');
    expect(shown()).toContain(INTERNAL_ONLY_HINT);
});

test('Team mailbox shows the address alone, and says what it does', async () => {
    await openForm();
    await choose('Team mailbox');
    expect(field('Team mail').textContent).toBe('Team mailbox');
    expect(shown()).toContain(MAILBOX_HINT);
    expect(field('Address')).toBeDefined();
    expect(() => field('Internal only')).toThrow();
});

test('an address turned on is saved on the mail domain, internal only when switched so', async () => {
    await openForm();
    await choose('Copy to every member');
    await type('Address', ' Sales ');
    await toggle('Internal only');
    await click('Save');
    expect(save.mock.calls).toEqual([
        [
            {
                address: { address: 'sales@test.eigen.is', mailbox: false, internalOnly: true },
                name: undefined,
                calendar: undefined,
                settings: SETTINGS,
            },
        ],
    ]);
});

for (const [from, saved, to, address] of [
    ['Off', NO_ADDRESS, 'Team mailbox', { address: 'sales@test.eigen.is', mailbox: true, internalOnly: false }],
    ['copies', SALES, 'Team mailbox', { address: 'sales@test.eigen.is', mailbox: true, internalOnly: false }],
    [
        'internal-only copies',
        SALES_INTERNAL,
        'Team mailbox',
        { address: 'sales@test.eigen.is', mailbox: true, internalOnly: false },
    ],
    [
        'a mailbox',
        SALES_MAILBOX,
        'Copy to every member',
        { address: 'sales@test.eigen.is', mailbox: false, internalOnly: false },
    ],
    ['copies', SALES_INTERNAL, 'Off', { address: null, mailbox: false, internalOnly: false }],
    ['a mailbox', SALES_MAILBOX, 'Off', { address: null, mailbox: false, internalOnly: false }],
] as const) {
    test(`a switch from ${from} to ${to} is saved`, async () => {
        teamSettings = saved;
        await openForm();
        await choose(to);
        if (from === 'Off') await type('Address', 'sales');
        else if (to !== 'Off') expect(field('Address')).toHaveProperty('value', 'sales');
        await click('Save');
        expect(save.mock.calls[0]?.[0]).toMatchObject({ address });
    });
}

test('a typed address stays across every switch of the choice', async () => {
    await openForm();
    await choose('Copy to every member');
    await type('Address', 'desk');
    await choose('Team mailbox');
    expect(field('Address')).toHaveProperty('value', 'desk');
    await choose('Off');
    await choose('Copy to every member');
    expect(field('Address')).toHaveProperty('value', 'desk');
});

test('a choice put back to the saved one sends no address', async () => {
    teamSettings = SALES_MAILBOX;
    await openForm();
    await choose('Copy to every member');
    await choose('Team mailbox');
    await type('Team name', 'Studio');
    await click('Save');
    expect(save.mock.calls[0]?.[0]).toMatchObject({ address: undefined, name: 'Studio' });
});

test('an address turned on and left empty is refused under its field, and nothing is written', async () => {
    await openForm();
    await choose('Team mailbox');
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
    await choose('Team mailbox');
    await type('Address', 'sales');
    await click('Save');
    const address = field('Address');
    expect(address.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(address.getAttribute('aria-describedby') ?? '')?.textContent).toBe(TAKEN);
    expect(document.activeElement).toBe(address);
    expect(button('Edit')).toBeUndefined();
    await type('Address', 'billing');
    expect(shown()).not.toContain(TAKEN);
});

test('a team mailbox stays one when its address is changed', async () => {
    teamSettings = SALES_MAILBOX;
    await openForm();
    await type('Address', 'desk');
    await click('Save');
    expect(save.mock.calls[0]?.[0]).toMatchObject({
        address: { address: 'desk@test.eigen.is', mailbox: true, internalOnly: false },
    });
});

test('with hosted mail off there is no Team mail choice', async () => {
    mailEnabled = false;
    await openForm();
    expect(() => field('Team mail')).toThrow();
});

const CLOSED_WARNING =
    "The mailbox's mail stays on this server out of sight, and comes back when the mailbox is turned on again. Until then members can't open it, and the team's events stop sending updates to guests outside this server.";
const RENAMED_WARNING = 'The old address stays as an email alias, so its mail still arrives.';
const SIGN_IN_WARNING = 'Members must sign in again with the new address in their mail apps.';
const EXTRAS_WARNING = 'The email aliases are removed for good, and mail to them is refused.';
const OPENED_WARNING = 'Internal only turns off, so people outside this server can write to the team.';
const NO_MEMBERS_NOTE = 'This team has no members, so nobody can read its mailbox.';

const warnings = () => [...document.querySelectorAll('[role="alert"] p')].map((p) => p.textContent);

for (const choice of ['Copy to every member', 'Off']) {
    test(`a mailbox switched to ${choice} warns what happens to its mail, until it is switched back`, async () => {
        teamSettings = SALES_MAILBOX;
        await openForm();
        expect(warnings()).toEqual([]);
        await choose(choice);
        expect(warnings()).toEqual([CLOSED_WARNING]);
        await choose('Team mailbox');
        expect(warnings()).toEqual([]);
    });
}

for (const [kind, settings, expected] of [
    ['a mailbox', SALES_MAILBOX, [RENAMED_WARNING, SIGN_IN_WARNING]],
    ['copies', SALES, [RENAMED_WARNING]],
] as const) {
    test(`the new address of ${kind} says what happens to the old one, until the old one is typed back`, async () => {
        teamSettings = settings;
        await openForm();
        await type('Address', 'desk');
        expect(warnings()).toEqual([...expected]);
        await type('Address', ' Sales ');
        expect(warnings()).toEqual([]);
    });
}

test('a team with aliases switched Off warns that they go, until it is switched back', async () => {
    teamSettings = { ...SALES, aliases: ['press@test.eigen.is'] };
    await openForm();
    expect(warnings()).toEqual([]);
    await choose('Off');
    expect(warnings()).toEqual([EXTRAS_WARNING]);
    await choose('Copy to every member');
    expect(warnings()).toEqual([]);
});

test('an internal-only team warns that a mailbox opens it to people outside', async () => {
    teamSettings = SALES_INTERNAL;
    await openForm();
    await choose('Team mailbox');
    expect(warnings()).toEqual([OPENED_WARNING]);
    await choose('Copy to every member');
    expect(warnings()).toEqual([]);
    expect(field('Internal only').getAttribute('aria-checked')).toBe('true');
});

test('a mailbox for a team with no members warns that nobody can read it', async () => {
    teamMembers = [];
    await openForm();
    await choose('Copy to every member');
    expect(warnings()).toEqual([]);
    await choose('Team mailbox');
    expect(warnings()).toEqual([NO_MEMBERS_NOTE]);
});

test('two warnings at once share one block', async () => {
    teamSettings = SALES_INTERNAL;
    teamMembers = [];
    await openForm();
    await choose('Team mailbox');
    expect(document.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(warnings()).toEqual([OPENED_WARNING, NO_MEMBERS_NOTE]);
});

test('copies changed or turned off, and a mailbox for a team with members, warn of nothing', async () => {
    teamSettings = SALES;
    await openForm();
    await toggle('Internal only');
    expect(warnings()).toEqual([]);
    await choose('Team mailbox');
    expect(warnings()).toEqual([]);
    await choose('Off');
    expect(warnings()).toEqual([]);
});

const NO_MEMBER_MAILBOX_NOTE =
    "No active member has a mailbox on this server, so mail to this address goes to the organization's admins.";

for (const [kind, settings] of [
    ['Copy to every member', SALES],
    ['Copy to every member, internal only', SALES_INTERNAL],
    ['Team mailbox', SALES_MAILBOX],
] as const) {
    test(`the view shows the address and its kind: ${kind}`, async () => {
        teamSettings = settings;
        await renderPage(Section);
        expect(shown()).toContain(`Team mailsales@test.eigen.is (${kind})`);
        expect(shown()).not.toContain(NO_MEMBER_MAILBOX_NOTE);
        expect(shown()).not.toContain(NO_MEMBERS_NOTE);
    });
}

test('copies that reach no member with a mailbox here say their mail goes to the admins', async () => {
    teamSettings = { ...SALES, noMemberMailbox: true };
    teamMembers = [];
    await renderPage(Section);
    expect(shown()).toContain(NO_MEMBER_MAILBOX_NOTE);
    expect(shown()).not.toContain(NO_MEMBERS_NOTE);
});

test('a mailbox whose members have their mail elsewhere has no note', async () => {
    teamSettings = { ...SALES_MAILBOX, noMemberMailbox: true };
    await renderPage(Section);
    expect(shown()).not.toContain(NO_MEMBER_MAILBOX_NOTE);
    expect(shown()).not.toContain(NO_MEMBERS_NOTE);
});

test('a mailbox of a team with no members says nobody can read it', async () => {
    teamSettings = { ...SALES_MAILBOX, noMemberMailbox: true };
    teamMembers = [];
    await renderPage(Section);
    expect(shown()).toContain(NO_MEMBERS_NOTE);
    expect(shown()).not.toContain(NO_MEMBER_MAILBOX_NOTE);
});

test('a team without an address shows None and no note', async () => {
    teamSettings = { ...NO_ADDRESS, noMemberMailbox: true };
    teamMembers = [];
    await renderPage(Section);
    expect(shown()).toContain('Team mailNone');
    expect(shown()).not.toContain(NO_MEMBER_MAILBOX_NOTE);
    expect(shown()).not.toContain(NO_MEMBERS_NOTE);
});

const TEAM_CALENDAR = { id: 'cal-1', isDefault: true, shares: null };

test.each([
    ['the settings have not loaded', undefined, { data: [], isLoading: false }, true],
    ['the calendar has not loaded', { ...NO_ADDRESS, calendar: { enabled: true } }, { isLoading: true }, true],
    ['both have', { ...NO_ADDRESS, calendar: { enabled: true } }, { data: [TEAM_CALENDAR], isLoading: false }, false],
])('Edit waits for what is saved: %s', async (_, settings, calendars, disabled) => {
    teamSettings = settings;
    calendarList = calendars;
    await renderPage(Section);
    expect(button('Edit')?.disabled).toBe(disabled);
});

test('settings that fail to load say why, and never show the defaults as what is saved', async () => {
    teamSettings = undefined;
    settingsError = new Error('Server error (500)');
    await renderPage(Section);
    expect(document.body.textContent).toContain('Could not load the settings of this team. Server error (500)');
    expect(document.body.textContent).not.toContain('Enabled');
    expect(document.body.textContent).not.toContain('None');
});

test('a calendar that fails to load says so, and names no access it does not know', async () => {
    teamSettings = { ...NO_ADDRESS, calendar: { enabled: true } };
    calendarList = { isLoading: false, error: new Error('Server error (500)') };
    await renderPage(Section);
    expect(document.body.textContent).toContain('Could not load what members can do in it.');
    expect(document.body.textContent).not.toContain('Viewer');
});

test('a calendar just turned on offers no member access, which only a saved calendar keeps', async () => {
    // The list stays cached after the calendar was turned off.
    calendarList = { data: [TEAM_CALENDAR], isLoading: false };
    await openForm();
    await act(async () => document.querySelector<HTMLElement>('[role="switch"]')?.click());
    expect(document.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true');
    expect(document.body.textContent).not.toContain('Member access');
});
