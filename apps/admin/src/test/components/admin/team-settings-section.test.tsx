// Team settings, opened with Edit, keeps the page contract and saves its email address, name, calendar access and
// settings through one save, then goes back to the view. An empty name and a quota below the minimum are refused under
// their fields and nothing is written, the empty name only once Save was pressed, a name put back to the saved one is
// left out of the save, and Cancel, or Save with nothing changed, goes back unsaved. With hosted mail on, a choice gives
// the team no address, copies to every member or a mailbox: each shows its own fields, keeps the typed address, sends
// the address only when something changed and warns before Save of what a switch costs. A taken address is refused
// under its field. Extra addresses sit under the address while the team has one: rows added and removed are saved as
// what changed, a bad row or one the server finds taken is refused under that row, a retry after a later write failed
// diffs against what the address write saved, one on a former mail domain shows whole and can be removed, Add stops at
// the cap, and Off warns that they go too. The view names the address, its kind, its extra addresses and whether its
// mail reaches anyone.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { AppError, onMutationError } from '@workspace/lib/api-error';
import { QUOTA_MIN_MB, TEAM_ALIASES_MAX } from '@workspace/lib/constants/settings';
import type { OrgTeam } from '@workspace/lib/types/admin';
import type { TeamMail, TeamSettingsRead } from '@workspace/lib/types/settings';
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
const TAKEN_EXTRA = 'press@test.eigen.is is already in use';
const takenExtra = new AppError({ status: 409, error: { status: 409, value: TAKEN_EXTRA } });
const NO_ADDRESS: TeamSettingsRead = {
    calendar: { enabled: false },
    address: null,
    mailbox: false,
    internalOnly: false,
    aliases: [],
    noMemberMailbox: false,
};
let teamSettings: TeamSettingsRead | undefined = NO_ADDRESS;
let calendarList: { data?: object[]; isLoading: boolean } = { data: [], isLoading: false };
let mailEnabled = true;
const ADA = { userId: 'a'.repeat(32), ref: 'a'.repeat(32), email: 'ada@test.eigen.is', name: 'Ada' };
let teamMembers = [ADA];
// What the form gives the hook to hear that the address write went through.
let addressSaved: (mail: TeamMail) => void = () => {};
afterEach(() => {
    save.mockClear();
    teamMembers = [ADA];
    teamSettings = NO_ADDRESS;
    calendarList = { data: [], isLoading: false };
    mailEnabled = true;
});

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realTeam = { ...(await import('@workspace/lib/team')) };
mock.module('@workspace/lib/team', () => ({
    ...realTeam,
    useTeamSettings: () => ({ data: teamSettings }),
    useTeamMembers: () => ({ data: teamMembers }),
    useSaveTeamSettings: (_teamId: string, _organizationId: string, onAddressSaved: (mail: TeamMail) => void) => {
        addressSaved = onAddressSaved;
        return { mutateAsync: save, isPending: false };
    },
    isTeamAddressTaken: (error: unknown) => error === takenAddress || error === takenExtra,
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
    expect(shown()).not.toContain('Extra addresses');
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

test('with hosted mail off there is no Team mail choice and no extra addresses', async () => {
    mailEnabled = false;
    teamSettings = { ...SALES_MAILBOX, aliases: ['press@test.eigen.is'] };
    await openForm();
    expect(() => field('Team mail')).toThrow();
    expect(shown()).not.toContain('Extra addresses');
});

const SALES_EXTRAS = { ...SALES_MAILBOX, aliases: ['contact@test.eigen.is', 'press@test.eigen.is'] };

const extraRows = () =>
    [...document.querySelectorAll('label')]
        .filter((tag) => tag.textContent === 'Extra address')
        .map((tag) => document.getElementById(tag.htmlFor))
        .filter((input) => input instanceof HTMLInputElement);
const extraRow = (index: number) => {
    const input = extraRows()[index];
    if (!input) throw new Error(`no extra address ${index}`);
    return input;
};
const removeButtons = () =>
    [...document.querySelectorAll('button')].filter((b) => b.getAttribute('aria-label') === 'Remove');
const describedBy = (input: HTMLElement) => document.getElementById(input.getAttribute('aria-describedby') ?? '');

test('extra addresses added and removed are saved as what changed, on the mail domain', async () => {
    teamSettings = SALES_EXTRAS;
    await openForm();
    expect(extraRows().map((input) => input.value)).toEqual(['contact', 'press']);
    await act(async () => removeButtons()[0]?.click());
    await click('Add address');
    expect(document.activeElement).toBe(extraRow(1));
    await type(extraRow(1), ' Careers ');
    await click('Save');
    expect(save.mock.calls[0]?.[0]).toMatchObject({
        address: {
            address: 'sales@test.eigen.is',
            mailbox: true,
            internalOnly: false,
            aliases: { add: ['careers@test.eigen.is'], remove: ['contact@test.eigen.is'] },
        },
    });
});

test('a list as saved, or with an empty row added, sends no extra addresses', async () => {
    teamSettings = SALES_EXTRAS;
    await openForm();
    await click('Add address');
    await type('Address', 'desk');
    await click('Save');
    expect(save.mock.calls[0]?.[0]).toMatchObject({
        address: { address: 'desk@test.eigen.is', mailbox: true, internalOnly: false },
    });
    expect(save.mock.calls[0]?.[0]).not.toHaveProperty('address.aliases');
});

for (const [typed, message] of [
    ['admin', 'This address is reserved'],
    ['pr..ess', 'The address may have letters, digits, dots, hyphens and underscores, with dots only between them'],
    ['Contact', 'Already in the list'],
    ['Sales', "This is the team's address"],
] as const) {
    test(`an extra address "${typed}" is refused under its row, and nothing is written`, async () => {
        teamSettings = SALES_EXTRAS;
        await openForm();
        await click('Add address');
        await type(extraRow(2), typed);
        await click('Save');
        expect(save).not.toHaveBeenCalled();
        const row = extraRow(2);
        expect(row.getAttribute('aria-invalid')).toBe('true');
        expect(describedBy(row)?.textContent).toBe(message);
        expect(extraRow(0).getAttribute('aria-invalid')).not.toBe('true');
        expect(document.activeElement).toBe(row);
    });
}

test('an extra address the server finds taken is shown under its row, and the form stays', async () => {
    save.mockImplementationOnce(async () => {
        throw takenExtra;
    });
    teamSettings = { ...SALES_MAILBOX, aliases: ['contact@test.eigen.is'] };
    await openForm();
    await click('Add address');
    await type(extraRow(1), 'press');
    await click('Save');
    const row = extraRow(1);
    expect(row.getAttribute('aria-invalid')).toBe('true');
    expect(describedBy(row)?.textContent).toBe(TAKEN_EXTRA);
    expect(field('Address').getAttribute('aria-invalid')).not.toBe('true');
    expect(document.activeElement).toBe(row);
    expect(button('Edit')).toBeUndefined();
    await type(extraRow(1), 'media');
    expect(shown()).not.toContain(TAKEN_EXTRA);
});

test('a row added, saved by the address write before a later write failed, and removed again is sent as a remove', async () => {
    const press = 'press@test.eigen.is';
    save.mockImplementationOnce(async () => {
        addressSaved({ ...SALES_MAILBOX, aliases: ['contact@test.eigen.is', press] });
        // The hook toasts the failure of a later write, as onMutationError does.
        const failure = new AppError({ status: 500, error: { status: 500, value: 'Settings failed' } });
        onMutationError(failure);
        throw failure;
    });
    teamSettings = { ...SALES_MAILBOX, aliases: ['contact@test.eigen.is'] };
    await openForm();
    await click('Add address');
    await type(extraRow(1), 'press');
    await click('Save');
    expect(button('Edit')).toBeUndefined();
    await act(async () => removeButtons()[1]?.click());
    await click('Save');
    expect(save.mock.calls[1]?.[0]).toMatchObject({
        address: { address: 'sales@test.eigen.is', mailbox: true, internalOnly: false, aliases: { remove: [press] } },
    });
});

test('a retry after a later write failed leaves an extra address another admin added meanwhile', async () => {
    const press = 'press@test.eigen.is';
    save.mockImplementationOnce(async () => {
        addressSaved({ ...SALES_MAILBOX, aliases: ['contact@test.eigen.is', press, 'jobs@test.eigen.is'] });
        const failure = new AppError({ status: 500, error: { status: 500, value: 'Settings failed' } });
        onMutationError(failure);
        throw failure;
    });
    teamSettings = { ...SALES_MAILBOX, aliases: ['contact@test.eigen.is'] };
    await openForm();
    await click('Add address');
    await type(extraRow(1), 'press');
    await click('Save');
    await act(async () => removeButtons()[1]?.click());
    await click('Save');
    expect(save.mock.calls[1]?.[0]).toMatchObject({
        address: { address: 'sales@test.eigen.is', mailbox: true, internalOnly: false, aliases: { remove: [press] } },
    });
});

test('a retry after mail was saved Off and a later write failed adds the extra addresses back', async () => {
    const press = 'press@test.eigen.is';
    save.mockImplementationOnce(async () => {
        addressSaved({ ...NO_ADDRESS });
        const failure = new AppError({ status: 500, error: { status: 500, value: 'Settings failed' } });
        onMutationError(failure);
        throw failure;
    });
    teamSettings = { ...SALES_MAILBOX, aliases: [press] };
    await openForm();
    await choose('Off');
    await click('Save');
    await choose('Team mailbox');
    await click('Save');
    expect(save.mock.calls[1]?.[0]).toMatchObject({
        address: { address: 'sales@test.eigen.is', mailbox: true, internalOnly: false, aliases: { add: [press] } },
    });
});

test('an extra address on a mail domain the server had before shows whole, keeps a save open and is removed', async () => {
    const old = 'contact@old.example';
    teamSettings = { ...SALES_MAILBOX, aliases: [old, 'press@test.eigen.is'] };
    await openForm();
    expect(extraRows().map((input) => input.value)).toEqual([old, 'press']);
    expect(extraRow(0).parentElement?.textContent).not.toContain('@test.eigen.is');
    expect(extraRow(1).parentElement?.textContent).toContain('@test.eigen.is');
    await type('Team name', 'Studio');
    await click('Save');
    expect(save.mock.calls[0]?.[0]).toMatchObject({ address: undefined, name: 'Studio' });
    await click('Edit');
    await act(async () => removeButtons()[0]?.click());
    await click('Save');
    expect(save.mock.calls[1]?.[0]).toMatchObject({
        address: { address: 'sales@test.eigen.is', mailbox: true, internalOnly: false, aliases: { remove: [old] } },
    });
});

test(`Add stops at ${TEAM_ALIASES_MAX} extra addresses and says why`, async () => {
    const full = Array.from({ length: TEAM_ALIASES_MAX }, (_, i) => `desk${i}@test.eigen.is`);
    const note = `A team can have up to ${TEAM_ALIASES_MAX} extra addresses.`;
    teamSettings = { ...SALES_MAILBOX, aliases: full };
    await openForm();
    expect(button('Add address')?.disabled).toBe(true);
    expect(shown()).toContain(note);
    await act(async () => removeButtons()[0]?.click());
    expect(button('Add address')?.disabled).toBe(false);
    expect(shown()).not.toContain(note);
});

const CLOSED_WARNING =
    "The mailbox's mail stays on this server out of sight, and comes back when the mailbox is turned on again. Until then members can't open it, and the team's events stop sending updates to guests outside this server.";
const RENAMED_WARNING =
    "The old address is freed at once: mail to it is refused, and so is a guest's answer to an invitation already sent. Members must sign in again with the new address in their mail apps.";
const KEPT_RENAMED_WARNING =
    'Mail to the old address still arrives, as an extra address. Members must sign in again with the new address in their mail apps.';
const OPENED_WARNING = 'Internal only turns off, so people outside this server can write to the team.';
const NO_MEMBERS_NOTE = 'This team has no members, so nobody can read its mailbox.';
const EXTRAS_WARNING = 'The extra addresses go too, and mail to them is refused.';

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

test('a team with extra addresses switched Off warns that they go too, hides them and sends none', async () => {
    teamSettings = { ...SALES, aliases: ['press@test.eigen.is'] };
    await openForm();
    await choose('Off');
    expect(warnings()).toEqual([EXTRAS_WARNING]);
    expect(extraRows()).toEqual([]);
    await click('Save');
    expect(save.mock.calls[0]?.[0]).toMatchObject({ address: { address: null, mailbox: false, internalOnly: false } });
    expect(save.mock.calls[0]?.[0]).not.toHaveProperty('address.aliases');
});

test("a mailbox's new address warns about the old one, until the old one is typed back", async () => {
    teamSettings = SALES_MAILBOX;
    await openForm();
    await type('Address', 'desk');
    expect(warnings()).toEqual([RENAMED_WARNING]);
    await type('Address', ' Sales ');
    expect(warnings()).toEqual([]);
});

test("a mailbox's new address that keeps the old one as an extra warns only about signing in again", async () => {
    teamSettings = SALES_MAILBOX;
    await openForm();
    await type('Address', 'desk');
    await click('Add address');
    await type(extraRow(0), 'sales');
    expect(warnings()).toEqual([KEPT_RENAMED_WARNING]);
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

test('copies turned on, changed or turned off, and a mailbox for a team with members, warn of nothing', async () => {
    teamSettings = SALES;
    await openForm();
    await type('Address', 'desk');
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

test('the view lists the extra addresses', async () => {
    teamSettings = SALES_EXTRAS;
    await renderPage(Section);
    expect(shown()).toContain('Extra addressescontact@test.eigen.is, press@test.eigen.is');
});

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

test('a calendar just turned on offers no member access, which only a saved calendar keeps', async () => {
    // The list stays cached after the calendar was turned off.
    calendarList = { data: [TEAM_CALENDAR], isLoading: false };
    await openForm();
    await act(async () => document.querySelector<HTMLElement>('[role="switch"]')?.click());
    expect(document.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true');
    expect(document.body.textContent).not.toContain('Member access');
});
