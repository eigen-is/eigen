// The owner's home is the owner's alone: an admin who opens the owner's account sees no Backup section, as they see
// no Reset password and no Delete, while every other account shows it. The owner sees it on their own account. A
// delete keeps its question busy until the page has left for the users list. A role change keeps the page contract:
// it waits for Save, which spins while it saves and sends once however often it is pressed, Cmd+Enter saves it, and
// a leave with it unsaved asks first. Cancel puts the saved role back. A member on a proven SSO domain shows
// whether they sign in with SSO or are allowed to, or a button that asks first and then allows them. Making a member
// an admin asks for a password first when their row says a promotion needs one, whatever their SSO state, and
// otherwise sends the one role write at once. A member's Two-factor row says whether 2FA is on, off or through SSO.
// Remove 2FA shows for a member's account with 2FA on, never an admin's or the owner's, and asks first in red, saying what the
// person signs in with, that their apps take the password, and the mail. Its question stays in sight when 2FA goes off
// behind it, so it can't come back by itself when 2FA is on again. Sign out everywhere shows for anyone but the owner
// and yourself, guests included, and asks first in red. Its question names what still lets the person back in: their
// password, in a browser and in apps; SSO too for a member who may use it; only SSO for a member without a password;
// and an emailed code for a guest.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { NavigateOptions } from '@tanstack/react-router';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import { expectFormContract } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

// User ids as the server makes them, since the page asks who its user is by reference.
const OWNER = 'owner'.padEnd(32, '0');
const USER = 'user'.padEnd(32, '0');

// The signed-in account is the test's to pick. The delete's navigate is a spy, and the sections load
// data of their own, so they render as their names. Copies, because mock.module rewrites a loaded module's exports
// in place, and afterAll puts the originals back.
let me = { id: 'admin-1' };
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => ({ user: me }) }));
const navigate = mock(async (_options: NavigateOptions) => {});
const realRouter = { ...(await import('@tanstack/react-router')) };
mock.module('@tanstack/react-router', () => ({ ...realRouter, useNavigate: () => navigate }));
const deleteUser = mock(async (_userId: string) => {});
const setRole = mock(async (_input: { userId: string; role: string; password?: string }) => {});
const allowSso = mock(async (_userIds: readonly string[]) => {});
const removeTwoFactor = mock(async (_userId: string) => {});
const signOutEverywhere = mock(async (_userId: string) => {});
const realAdmin = { ...(await import('@workspace/lib/admin')) };
mock.module('@workspace/lib/admin', () => ({
    ...realAdmin,
    useAllowSso: () => ({ mutateAsync: allowSso, isPending: false }),
    useRemoveTwoFactor: () => ({ mutateAsync: removeTwoFactor, isPending: false }),
    useSignOutEverywhere: () => ({ mutateAsync: signOutEverywhere, isPending: false }),
    useDeleteUser: () => ({ mutateAsync: deleteUser, isPending: false }),
    useSetMemberRole: () => ({ mutateAsync: setRole, isPending: false }),
}));
const sections = {
    '../../../components/admin/backup-section': 'BackupSection',
    '../../../components/admin/user-teams-section': 'UserTeamsSection',
};
const realSections = new Map<string, Record<string, unknown>>();
for (const [path, name] of Object.entries(sections)) {
    realSections.set(path, { ...(await import(path)) });
    mock.module(path, () => ({ [name]: () => name }));
}
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@tanstack/react-router', () => realRouter);
    mock.module('@workspace/lib/admin', () => realAdmin);
    for (const [path, real] of realSections) mock.module(path, () => real);
});

const { act, createElement, useState } = await import('react');
const router = await import('@tanstack/react-router');
const { UserDetail, UserDetailToolbar } = await import('../../../components/admin/user-detail');

let unmount = async () => {};
afterEach(() => unmount());

const account = (id: string, role: AdminUserRow['role']): AdminUserRow => ({
    id,
    name: 'Ada',
    email: 'ada@test.eigen.is',
    role,
    createdAt: new Date('2026-10-01'),
    lastActiveAt: null,
    teams: [],
    promotionNeedsPassword: false,
    twoFactor: 'off',
});

// In a memory router, since the role's leave guard asks the router.
async function renderDetail(user: AdminUserRow, guest?: boolean) {
    const root = router.createRootRoute({ component: router.Outlet });
    const page = router.createRoute({
        getParentRoute: () => root,
        path: '/',
        component: () => createElement(UserDetail, { user, guest }),
    });
    const memory = router.createRouter({
        routeTree: root.addChildren([page]),
        history: router.createMemoryHistory({ initialEntries: ['/'] }),
    });
    await memory.load();
    let container: HTMLElement;
    ({ container, unmount } = await renderInDocument(createElement(router.RouterProvider, { router: memory })));
    return container;
}

test("an admin sees no Backup section on the owner's account", async () => {
    me = { id: 'admin-1' };
    const detail = await renderDetail(account(OWNER, 'owner'));
    expect(detail.textContent).toContain('UserTeamsSection');
    expect(detail.textContent).not.toContain('BackupSection');
});

test('an admin sees the Backup section on any other account', async () => {
    me = { id: 'admin-1' };
    for (const role of ['admin', 'member'] as const) {
        const detail = await renderDetail(account(USER, role));
        expect(detail.textContent).toContain('BackupSection');
        await unmount();
    }
});

test('the owner sees the Backup section on their own account', async () => {
    me = { id: OWNER };
    const detail = await renderDetail(account(OWNER, 'owner'));
    expect(detail.textContent).toContain('BackupSection');
});

test('Delete user keeps its question busy until the page has left for the users list', async () => {
    me = { id: 'admin-1' };
    const { promise: left, resolve: leave } = Promise.withResolvers<void>();
    navigate.mockImplementation(() => left);
    const detail = await renderDetail(account(USER, 'member'));
    const button = (scope: ParentNode, label: string) =>
        [...scope.querySelectorAll('button')].find((b) => b.textContent?.includes(label));
    await act(async () => button(detail, 'Delete user')?.click());
    const confirm = () => button(document.querySelector('[role="dialog"]') ?? document, 'Delete');
    await act(async () => confirm()?.click());
    expect(deleteUser.mock.calls).toEqual([[USER]]);
    // An unsaved role change must not ask about leaving the page of an account that is gone.
    expect(navigate.mock.calls).toEqual([[{ to: '/users', search: {}, ignoreBlocker: true }]]);
    expect(confirm()?.getAttribute('aria-busy')).toBe('true');
    await act(async () => leave());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test('Save sends one role write once and spins while it saves', async () => {
    me = { id: 'admin-1' };
    const { promise: saved, resolve: save } = Promise.withResolvers<void>();
    setRole.mockImplementation(() => saved);
    const detail = await renderDetail(account(USER, 'member'));
    const click = (element: Element | null | undefined) =>
        act(async () => {
            if (!element) throw new Error('nothing to click');
            element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
            element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
            element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
    await click(detail.querySelector('[role="combobox"]'));
    await click([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === 'Admin'));
    expect(setRole).not.toHaveBeenCalled();
    const saveButton = () => [...detail.querySelectorAll('button')].find((b) => b.textContent?.endsWith('Save'));
    await click(saveButton());
    await click(saveButton());
    expect(setRole.mock.calls).toEqual([[{ userId: USER, role: 'admin' }]]);
    expect(saveButton()?.getAttribute('aria-busy')).toBe('true');
    await act(async () => save());
    expect(saveButton()?.getAttribute('aria-busy')).toBeNull();
});

// The value beside "Single sign-on", or null when the row is not there.
const ssoRow = (detail: HTMLElement) => {
    const label = [...detail.querySelectorAll('span')].find((span) => span.textContent === 'Single sign-on');
    return label ? (label.nextElementSibling?.textContent ?? '') : null;
};

test('a member off a proven SSO domain has no Single sign-on row', async () => {
    me = { id: 'admin-1' };
    expect(ssoRow(await renderDetail(account(USER, 'member')))).toBeNull();
});

test('Single sign-on says whether the member signs in with SSO or is allowed to', async () => {
    me = { id: 'admin-1' };
    expect(ssoRow(await renderDetail({ ...account(USER, 'member'), sso: 'linked' }))).toBe('Signs in with SSO');
    await unmount();
    expect(ssoRow(await renderDetail({ ...account(USER, 'member'), sso: 'allowed' }))).toBe('Allowed');
});

// The value beside "Two-factor", or null when the row is not there.
const twoFactorRow = (detail: HTMLElement) => {
    const label = [...detail.querySelectorAll('span')].find((span) => span.textContent === 'Two-factor');
    return label ? (label.nextElementSibling?.textContent ?? '') : null;
};

test('Two-factor says whether 2FA is on, off or through SSO', async () => {
    me = { id: 'admin-1' };
    for (const [twoFactor, text] of [
        ['on', 'On'],
        ['off', 'Off'],
        ['sso', 'Through SSO'],
    ] as const) {
        expect(twoFactorRow(await renderDetail({ ...account(USER, 'member'), twoFactor }))).toBe(text);
        await unmount();
    }
});

test('a guest has no Two-factor row', async () => {
    me = { id: 'admin-1' };
    expect(twoFactorRow(await renderDetail({ ...account(USER, null), twoFactor: 'sso' }, true))).toBeNull();
});

test('Allow SSO asks first, naming the member, then allows this one member', async () => {
    me = { id: 'admin-1' };
    allowSso.mockClear();
    const detail = await renderDetail({ ...account(USER, 'member'), sso: 'eligible' });
    expect(ssoRow(detail)).toBe('Allow SSO');
    await act(async () => [...detail.querySelectorAll('button')].find((b) => b.textContent === 'Allow SSO')?.click());
    expect(allowSso).not.toHaveBeenCalled();
    const question = document.querySelector('[role="dialog"]');
    expect(question?.querySelector('h2')?.textContent).toBe('Allow SSO for Ada');
    expect(question?.textContent).toContain('Allow Ada to sign in with SSO?');
    await act(async () =>
        [...(question?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Allow')?.click(),
    );
    expect(allowSso.mock.calls).toEqual([[[USER]]]);
});

const pick = (element: Element | null | undefined) =>
    act(async () => {
        if (!element) throw new Error('nothing to click');
        element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
async function saveAsAdmin(detail: HTMLElement) {
    await pick(detail.querySelector('[role="combobox"]'));
    await pick([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === 'Admin'));
    await pick([...detail.querySelectorAll('button')].find((b) => b.textContent?.endsWith('Save')));
}

const prompt = () => document.querySelector('[role="dialog"]');
const promptButton = (label: string) =>
    [...(prompt()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === label);

test('Save of admin asks for a password when the row says a promotion needs one, whatever the SSO state', async () => {
    me = { id: 'admin-1' };
    setRole.mockImplementation(async () => {});
    for (const sso of [undefined, 'linked', 'allowed', 'eligible'] as const) {
        setRole.mockClear();
        const detail = await renderDetail({ ...account(USER, 'member'), sso, promotionNeedsPassword: true });
        await saveAsAdmin(detail);
        expect(prompt()?.textContent).toContain('From now on they sign in with this password.');
        expect(setRole).not.toHaveBeenCalled();
        await pick(promptButton('Make admin'));
        expect(setRole.mock.calls).toEqual([
            [{ userId: USER, role: 'admin', password: expect.stringMatching(/^[a-zA-Z2-9]{12}$/) }],
        ]);
        expect(prompt()).toBeNull();
        await unmount();
    }
});

test('Cancel on the password question changes nothing', async () => {
    me = { id: 'admin-1' };
    setRole.mockClear();
    const detail = await renderDetail({ ...account(USER, 'member'), promotionNeedsPassword: true });
    await saveAsAdmin(detail);
    await pick(promptButton('Cancel'));
    expect(prompt()).toBeNull();
    expect(setRole).not.toHaveBeenCalled();
});

test('a member who has a password is made an admin with no question', async () => {
    me = { id: 'admin-1' };
    setRole.mockImplementation(async () => {});
    for (const sso of [undefined, 'allowed', 'eligible'] as const) {
        setRole.mockClear();
        const detail = await renderDetail({ ...account(USER, 'member'), sso });
        await saveAsAdmin(detail);
        expect(prompt()).toBeNull();
        expect(setRole.mock.calls).toEqual([[{ userId: USER, role: 'admin' }]]);
        await unmount();
    }
});

test('the role keeps the page contract', async () => {
    me = { id: 'admin-1' };
    setRole.mockReset();
    setRole.mockImplementation(async () => {});
    await expectFormContract({
        kind: 'page',
        render: () => createElement(UserDetail, { user: account(USER, 'member') }),
        submitLabel: 'Save',
        firstField: 'Role',
        onSubmit: setRole,
        // Radix hands the focus back to the select a task after it closes, as a person's next click comes later.
        makeChanged: async () => {
            await pick(document.querySelector('[role="combobox"]'));
            await pick([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === 'Admin'));
            await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
        },
        except: { focus: 'the detail opens on the account it shows, not on its role select' },
    });
});

test('Cancel puts the saved role back and saves nothing', async () => {
    me = { id: 'admin-1' };
    setRole.mockClear();
    const detail = await renderDetail(account(USER, 'member'));
    await pick(detail.querySelector('[role="combobox"]'));
    await pick([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === 'Admin'));
    await pick([...detail.querySelectorAll('button')].find((b) => b.textContent === 'Cancel'));
    expect(detail.querySelector('[role="combobox"]')?.textContent).toBe('Member');
    expect([...detail.querySelectorAll('button')].some((b) => b.textContent?.endsWith('Save'))).toBe(false);
    expect(setRole).not.toHaveBeenCalled();
});

test('Reset password on a member who signs in with SSO says it ends their SSO sign-in', async () => {
    me = { id: 'admin-1' };
    let container: HTMLElement;
    ({ container, unmount } = await renderInDocument(
        createElement(UserDetailToolbar, { user: { ...account(USER, 'member'), sso: 'linked' } }),
    ));
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Reset password"]')?.click());
    expect(prompt()?.textContent).toContain('Their SSO sign-in ends too');
});

async function renderToolbar(user: AdminUserRow, guest?: boolean) {
    let container: HTMLElement;
    ({ container, unmount } = await renderInDocument(createElement(UserDetailToolbar, { user, guest })));
    return container;
}
const removeButton = (scope: ParentNode) => scope.querySelector<HTMLButtonElement>('button[aria-label="Remove 2FA"]');

test("Remove 2FA shows for a member's account with 2FA on, never an admin's or the owner's", async () => {
    me = { id: 'admin-1' };
    expect(removeButton(await renderToolbar({ ...account(USER, 'member'), twoFactor: 'on' }))).not.toBeNull();
    await unmount();
    const hidden: AdminUserRow[] = [
        { ...account(USER, 'admin'), twoFactor: 'on' },
        { ...account(USER, 'member'), twoFactor: 'off' },
        { ...account(USER, 'member'), twoFactor: 'sso' },
        { ...account(OWNER, 'owner'), twoFactor: 'on' },
        { ...account('admin-1', 'admin'), twoFactor: 'on' },
    ];
    for (const user of hidden) {
        expect(removeButton(await renderToolbar(user))).toBeNull();
        await unmount();
    }
    me = { id: OWNER };
    expect(removeButton(await renderToolbar({ ...account(OWNER, 'owner'), twoFactor: 'on' }))).toBeNull();
});

test('Remove 2FA asks first in red, saying how they sign in, that their apps take the password, and the mail', async () => {
    me = { id: 'admin-1' };
    removeTwoFactor.mockClear();
    const toolbar = await renderToolbar({ ...account(USER, 'member'), twoFactor: 'on' });
    await act(async () => removeButton(toolbar)?.click());
    expect(removeTwoFactor).not.toHaveBeenCalled();
    expect(prompt()?.querySelector('h2')?.textContent).toBe('Remove 2FA for Ada');
    expect(prompt()?.querySelector('strong')?.textContent).toBe('Ada');
    expect(prompt()?.textContent).toContain(
        'Ada signs in with their password alone until they set up 2FA again, and their mail, calendar and file apps accept that password too. We email them that it was removed.',
    );
    expect(promptButton('Remove 2FA')?.getAttribute('data-variant')).toBe('destructive');
    await act(async () => promptButton('Remove 2FA')?.click());
    expect(removeTwoFactor.mock.calls).toEqual([[USER]]);
    expect(prompt()).toBeNull();
});

test('the Remove 2FA question does not come back by itself when 2FA goes off and on again', async () => {
    me = { id: 'admin-1' };
    let setTwoFactor: (twoFactor: AdminUserRow['twoFactor']) => void = () => {};
    function Toolbar() {
        const [twoFactor, set] = useState<AdminUserRow['twoFactor']>('on');
        setTwoFactor = set;
        return createElement(UserDetailToolbar, { user: { ...account(USER, 'member'), twoFactor } });
    }
    let container: HTMLElement;
    ({ container, unmount } = await renderInDocument(createElement(Toolbar)));
    await act(async () => removeButton(container)?.click());
    expect(prompt()?.querySelector('h2')?.textContent).toBe('Remove 2FA for Ada');
    // Someone else removes it while the question is open: it stays in sight until it is answered.
    await act(async () => setTwoFactor('off'));
    expect(prompt()?.querySelector('h2')?.textContent).toBe('Remove 2FA for Ada');
    await act(async () => promptButton('Cancel')?.click());
    // The person sets 2FA up again later.
    await act(async () => setTwoFactor('on'));
    expect(prompt()).toBeNull();
});

const signOutButton = (scope: ParentNode) =>
    scope.querySelector<HTMLButtonElement>('button[aria-label="Sign out everywhere"]');

test('Sign out everywhere shows for anyone but the owner and yourself', async () => {
    me = { id: 'admin-1' };
    for (const role of ['admin', 'member'] as const) {
        expect(signOutButton(await renderToolbar(account(USER, role)))).not.toBeNull();
        await unmount();
    }
    expect(signOutButton(await renderToolbar(account(USER, null), true))).not.toBeNull();
    await unmount();
    expect(signOutButton(await renderToolbar(account(OWNER, 'owner')))).toBeNull();
    await unmount();
    expect(signOutButton(await renderToolbar(account('admin-1', 'admin')))).toBeNull();
    await unmount();
    me = { id: OWNER };
    expect(signOutButton(await renderToolbar(account(OWNER, 'owner')))).toBeNull();
});

const PASSWORD_TEXT =
    'Ada is signed out in every browser and their app passwords stop working. Their password still works, in a browser and in a mail, calendar or file app; only a password reset stops that.';
const TWO_FACTOR_TEXT =
    'Ada is signed out in every browser, their app passwords stop working, and browsers they trusted ask for the 2FA code again. They can sign back in with their password and 2FA code; their mail, calendar and file apps stay out until they make a new app password.';
const SSO_TEXT = 'With SSO they can also sign back in through your login system until you remove them there.';

test('Sign out everywhere asks first in red and says the password still works', async () => {
    me = { id: 'admin-1' };
    signOutEverywhere.mockClear();
    const toolbar = await renderToolbar(account(USER, 'member'));
    await act(async () => signOutButton(toolbar)?.click());
    expect(signOutEverywhere).not.toHaveBeenCalled();
    expect(prompt()?.querySelector('h2')?.textContent).toBe('Sign out Ada everywhere');
    expect(prompt()?.querySelector('strong')?.textContent).toBe('Ada');
    expect(prompt()?.textContent).toContain(PASSWORD_TEXT);
    expect(prompt()?.textContent).not.toContain('login system');
    expect(promptButton('Sign out everywhere')?.getAttribute('data-variant')).toBe('destructive');
    await act(async () => promptButton('Sign out everywhere')?.click());
    expect(signOutEverywhere.mock.calls).toEqual([[USER]]);
    expect(prompt()).toBeNull();
});

test('a member with 2FA is told their apps stay out until a new app password', async () => {
    me = { id: 'admin-1' };
    const toolbar = await renderToolbar({ ...account(USER, 'member'), twoFactor: 'on' });
    await act(async () => signOutButton(toolbar)?.click());
    expect(prompt()?.textContent).toContain(TWO_FACTOR_TEXT);
    expect(prompt()?.textContent).not.toContain('password reset');
});

test("a guest's question says they sign in again with a code", async () => {
    me = { id: 'admin-1' };
    const toolbar = await renderToolbar(account(USER, null), true);
    await act(async () => signOutButton(toolbar)?.click());
    expect(prompt()?.textContent).toContain(
        'Ada is signed out in every browser and signs in again with a code by email.',
    );
    expect(prompt()?.textContent).not.toContain('password');
});

test('a member who may use SSO is told it lets them back in too, beside the password', async () => {
    me = { id: 'admin-1' };
    for (const sso of ['linked', 'allowed'] as const) {
        const toolbar = await renderToolbar({ ...account(USER, 'member'), sso });
        await act(async () => signOutButton(toolbar)?.click());
        expect(prompt()?.textContent).toContain(`${PASSWORD_TEXT} ${SSO_TEXT}`);
        await unmount();
    }
});

test('a member without a password is told only SSO lets them back in', async () => {
    me = { id: 'admin-1' };
    const toolbar = await renderToolbar({ ...account(USER, 'member'), sso: 'linked', twoFactor: 'sso' });
    await act(async () => signOutButton(toolbar)?.click());
    expect(prompt()?.textContent).toContain(
        'Ada is signed out in every browser and their app passwords stop working. They can sign back in through your login system until you remove them there.',
    );
    expect(prompt()?.textContent).not.toContain('password reset');
});
