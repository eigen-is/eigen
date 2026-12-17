// The view shows the account's state only, Role as text among it, and Edit shows only while something in it can
// change. Edit opens the same rows, in the same order, as a form with each change beside its state: the role select,
// Allow SSO, Remove 2FA for a member with 2FA on, and Reactivate for a deactivated account. Reset password and Sign out
// everywhere sit under Sign-in, Deactivate and Delete user in the Danger zone, each section shown only while one of its
// buttons is; the owner's account and your own have no Danger zone. The owner's home is the owner's alone: an admin
// who opens the owner's account sees no Backup section and no Reset password, while the owner sees both on their own.
// A delete keeps its question busy until the page has left for the users list. The role keeps the page contract: it
// waits for Save, which spins and sends once, and Cancel closes the form with nothing saved. Making a member an admin
// asks for a password first when their row says a promotion needs one, whatever their SSO state, and otherwise sends
// the one role write at once. Remove 2FA, Allow SSO, Sign out everywhere, Deactivate and Reactivate each ask first,
// with words that say what the person signs in with afterwards; a question keeps its words while it closes, and the
// Remove 2FA one stays in sight when 2FA goes off behind it but never comes back by itself.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { NavigateOptions } from '@tanstack/react-router';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import { closingDialog, holdClosingDialogs } from '@workspace/ui/test/closing-dialog';
import { expectFormContract } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import type { ReactNode } from 'react';

installHappyDom();

// User ids as the server makes them, since the page asks who its user is by reference.
const OWNER = 'owner'.padEnd(32, '0');
const USER = 'user'.padEnd(32, '0');
const ADMIN = 'admin'.padEnd(32, '0');
const DEACTIVATED_AT = new Date('2026-11-20T10:00:00Z');

// The signed-in account is the test's to pick. The delete's navigate is a spy, and the sections load
// data of their own, so they render as their names. Copies, because mock.module rewrites a loaded module's exports
// in place, and afterAll puts the originals back.
let me = { id: 'admin-1' };
// The server hosts mail on the test's domain unless a test says otherwise.
let config = { mailEnabled: true, mailDomain: 'test.eigen.is' };
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/public', () => ({ ...realPublic, usePublicConfig: () => ({ data: config }) }));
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
const setUserActive = mock(async (_input: { userId: string; active: boolean }) => {});
const realAdmin = { ...(await import('@workspace/lib/admin')) };
mock.module('@workspace/lib/admin', () => ({
    ...realAdmin,
    useAllowSso: () => ({ mutateAsync: allowSso, isPending: false }),
    useRemoveTwoFactor: () => ({ mutateAsync: removeTwoFactor, isPending: false }),
    useSignOutEverywhere: () => ({ mutateAsync: signOutEverywhere, isPending: false }),
    useSetUserActive: () => ({ mutateAsync: setUserActive, isPending: false }),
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
    mock.module('@workspace/lib/public', () => realPublic);
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@tanstack/react-router', () => realRouter);
    mock.module('@workspace/lib/admin', () => realAdmin);
    for (const [path, real] of realSections) mock.module(path, () => real);
});

const { act, createElement, useEffect, useState } = await import('react');
const router = await import('@tanstack/react-router');
const { UserDetail } = await import('../../../components/admin/user-detail');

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
    return renderInRouter(() => createElement(UserDetail, { user, guest }));
}

async function renderInRouter(component: () => ReactNode) {
    const root = router.createRootRoute({ component: router.Outlet });
    const page = router.createRoute({ getParentRoute: () => root, path: '/', component });
    const memory = router.createRouter({
        routeTree: root.addChildren([page]),
        history: router.createMemoryHistory({ initialEntries: ['/'] }),
    });
    await memory.load();
    let container: HTMLElement;
    ({ container, unmount } = await renderInDocument(createElement(router.RouterProvider, { router: memory })));
    return container;
}

const editButton = (detail: HTMLElement) =>
    [...detail.querySelectorAll('button')].find((b) => b.textContent === 'Edit');

// The detail with its Edit pressed, as an admin opens the form.
async function renderForm(user: AdminUserRow, guest?: boolean) {
    const detail = await renderDetail(user, guest);
    await openForm(detail);
    return detail;
}

async function openForm(detail: HTMLElement) {
    const edit = editButton(detail);
    if (!edit) throw new Error('no Edit');
    await act(async () => edit.click());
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
    const detail = await renderForm(account(USER, 'member'));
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
    expect(saveButton()).toBeUndefined();
    expect(editButton(detail)).toBeDefined();
});

// The value beside "Single sign-on", or null when the row is not there.
const ssoRow = (detail: HTMLElement) => {
    const label = [...detail.querySelectorAll('dt')].find((dt) => dt.textContent === 'Single sign-on');
    return label ? (label.nextElementSibling?.textContent ?? '') : null;
};

test('a member off a proven SSO domain has no Single sign-on row', async () => {
    me = { id: 'admin-1' };
    expect(ssoRow(await renderDetail(account(USER, 'member')))).toBeNull();
});

test('Single sign-on says whether the member signs in with SSO, is allowed to, or is not', async () => {
    me = { id: 'admin-1' };
    for (const [sso, text] of [
        ['linked', 'Signs in with SSO'],
        ['allowed', 'Allowed'],
        ['eligible', 'Not allowed'],
    ] as const) {
        expect(ssoRow(await renderDetail({ ...account(USER, 'member'), sso }))).toBe(text);
        await unmount();
    }
});

test('Role reads the role as text in the view', async () => {
    me = { id: 'admin-1' };
    for (const [role, text] of [
        ['member', 'Member'],
        ['admin', 'Admin'],
        ['owner', 'Owner'],
        [null, 'No organization'],
    ] as const) {
        const detail = await renderDetail(account(USER, role));
        expect(rowState(detail, 'Role')).toBe(text);
        expect(detail.querySelector('[role="combobox"]')).toBeNull();
        await unmount();
    }
});

const ROW_LABELS = ['Role', 'Single sign-on', 'Two-factor', 'Deactivated', 'Last active', 'Joined'];
// The account's row labels in the order they show.
const rowLabels = (detail: HTMLElement) =>
    [...detail.querySelectorAll('dt')].filter((l) => ROW_LABELS.includes(l.textContent ?? ''));
// The row a label names, or undefined when the detail has none.
const detailRow = (detail: HTMLElement, label: string) =>
    rowLabels(detail).find((l) => l.textContent === label)?.parentElement ?? undefined;
// The state a row shows beside its label, without the button that changes it, or null when the row is not there.
const rowState = (detail: HTMLElement, label: string) => {
    const row = detailRow(detail, label);
    if (!row) return null;
    const state = row.querySelector('dd > div');
    return (state?.firstElementChild ?? state)?.textContent ?? '';
};
const twoFactorRow = (detail: HTMLElement) => rowState(detail, 'Two-factor');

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
    const detail = await renderForm({ ...account(USER, 'member'), sso: 'eligible' });
    expect(ssoRow(detail)).toBe('Not allowedAllow SSO');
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
    await openForm(detail);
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
    expect(rowState(detail, 'Role')).toBe('Member');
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

// The detail with its Edit pressed as it mounts.
function EditedDetail() {
    useEffect(() => editButton(document.body)?.click(), []);
    return createElement(UserDetail, { user: account(USER, 'member') });
}

test('the role keeps the page contract', async () => {
    me = { id: 'admin-1' };
    setRole.mockReset();
    setRole.mockImplementation(async () => {});
    await expectFormContract({
        kind: 'page',
        render: () => createElement(EditedDetail),
        submitLabel: 'Save',
        firstField: 'Role',
        onSubmit: setRole,
        // Radix hands the focus back to the select a task after it closes, as a person's next click comes later.
        makeChanged: async () => {
            await pick(document.querySelector('[role="combobox"]'));
            await pick([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === 'Admin'));
            await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
        },
    });
});

test('Cancel closes the form and saves nothing, and Edit opens it again on the saved role', async () => {
    me = { id: 'admin-1' };
    setRole.mockClear();
    const detail = await renderForm(account(USER, 'member'));
    await pick(detail.querySelector('[role="combobox"]'));
    await pick([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === 'Admin'));
    await pick([...detail.querySelectorAll('button')].find((b) => b.textContent === 'Cancel'));
    expect(detail.querySelector('[role="combobox"]')).toBeNull();
    expect([...detail.querySelectorAll('button')].some((b) => b.textContent?.endsWith('Save'))).toBe(false);
    expect(rowState(detail, 'Role')).toBe('Member');
    expect(setRole).not.toHaveBeenCalled();
    await openForm(detail);
    expect(detail.querySelector('[role="combobox"]')?.textContent).toBe('Member');
});

// A detail section by its caption, such as Sign-in or the Danger zone, or undefined when it is not there.
const section = (detail: HTMLElement, caption: string) =>
    [...detail.querySelectorAll('h3')].find((h3) => h3.textContent === caption)?.closest('section') ?? undefined;
// A button by its name, in a row or section that may be missing.
const buttonIn = (scope: ParentNode | undefined, name: string) =>
    [...(scope?.querySelectorAll('button') ?? [])].find((b) => b.textContent === name);

const signIn = (detail: HTMLElement) => section(detail, 'Sign-in');
const dangerZone = (detail: HTMLElement) => section(detail, 'Danger zone');
// A dialog text's later paragraphs, each its own block in the description.
const paragraphsOf = (dialog: Element | null | undefined) =>
    [...(dialog?.querySelectorAll('[data-slot="dialog-description"] span') ?? [])].map((p) => p.textContent);
const resetButton = (detail: HTMLElement) => buttonIn(signIn(detail), 'Reset password');
const signOutButton = (detail: HTMLElement) => buttonIn(signIn(detail), 'Sign out everywhere');
const removeButton = (detail: HTMLElement) => buttonIn(detailRow(detail, 'Two-factor'), 'Remove 2FA');
const reactivateButton = (detail: HTMLElement) => buttonIn(detailRow(detail, 'Deactivated'), 'Reactivate');
const allowSsoButton = (detail: HTMLElement) => buttonIn(detailRow(detail, 'Single sign-on'), 'Allow SSO');
const deactivateButton = (detail: HTMLElement) => buttonIn(dangerZone(detail), 'Deactivate');
const deleteButton = (detail: HTMLElement) => buttonIn(dangerZone(detail), 'Delete user');

const VIEW_ACTIONS = ['Reset password', 'Sign out everywhere', 'Deactivate', 'Delete user'];
const FORM_ACTIONS = ['Allow SSO', 'Remove 2FA', 'Reactivate'];
const countOf = (detail: HTMLElement, names: readonly string[]) =>
    [...detail.querySelectorAll('button')].filter((b) => names.includes(b.textContent ?? '')).length;

// Each account action by where it sits: the view's sections, then the form Edit opens, true where it shows and
// nowhere else. inRows lists any control the view's account rows hold, which must be none.
async function actionsOn(user: AdminUserRow, guest?: boolean) {
    const detail = await renderDetail(user, guest);
    const inRows = rowLabels(detail).flatMap((label) =>
        [...(label.parentElement?.querySelectorAll('button') ?? [])].map((b) => b.textContent),
    );
    const view = {
        signIn: !!signIn(detail),
        reset: !!resetButton(detail),
        signOut: !!signOutButton(detail),
        dangerZone: !!dangerZone(detail),
        deactivate: !!deactivateButton(detail),
        delete: !!deleteButton(detail),
        edit: !!editButton(detail),
    };
    let total = countOf(detail, [...VIEW_ACTIONS, ...FORM_ACTIONS]);
    const form = { role: false, allowSso: false, removeTwoFactor: false, reactivate: false };
    if (view.edit) {
        await openForm(detail);
        form.role = !!detailRow(detail, 'Role')?.querySelector('[role="combobox"]');
        form.allowSso = !!allowSsoButton(detail);
        form.removeTwoFactor = !!removeButton(detail);
        form.reactivate = !!reactivateButton(detail);
        total += countOf(detail, FORM_ACTIONS) + detail.querySelectorAll('[role="combobox"]').length;
    }
    await unmount();
    return { inRows, ...view, ...form, total };
}

const NONE = {
    inRows: [],
    signIn: false,
    reset: false,
    signOut: false,
    dangerZone: false,
    deactivate: false,
    delete: false,
    edit: false,
    role: false,
    allowSso: false,
    removeTwoFactor: false,
    reactivate: false,
};

test("the owner's account has no actions and no Edit for an admin", async () => {
    me = { id: 'admin-1' };
    expect(await actionsOn({ ...account(OWNER, 'owner'), twoFactor: 'on' })).toEqual({ ...NONE, total: 0 });
});

test('the owner resets their own password, and has no other action and no Edit on their own account', async () => {
    me = { id: OWNER };
    expect(await actionsOn({ ...account(OWNER, 'owner'), twoFactor: 'on' })).toEqual({
        ...NONE,
        signIn: true,
        reset: true,
        total: 1,
    });
});

// Deactivate and Reactivate draw each other away as the state flips, so the closing question hands the focus from the
// one to the other by their shared key.
test('Deactivate and Reactivate in the form share the focus key the closing question looks for', async () => {
    me = { id: 'admin-1' };
    const active = await renderDetail(account(USER, 'member'));
    const deactivateKey = deactivateButton(active)?.dataset.focusKey;
    await unmount();
    const deactivated = await renderForm({ ...account(USER, 'member'), deactivatedAt: DEACTIVATED_AT });
    const reactivateKey = reactivateButton(deactivated)?.dataset.focusKey;
    await unmount();
    expect(deactivateKey).toBeTruthy();
    expect(reactivateKey).toBe(deactivateKey);
});

// In the view Reactivate is behind Edit, so after a Deactivate there the focus goes to Edit.
test('Edit in the view carries the focus key Deactivate hands on', async () => {
    me = { id: 'admin-1' };
    const detail = await renderDetail({ ...account(USER, 'member'), deactivatedAt: DEACTIVATED_AT });
    const editKey = editButton(detail)?.dataset.focusKey;
    await unmount();
    const active = await renderDetail(account(USER, 'member'));
    expect(editKey).toBe(deactivateButton(active)?.dataset.focusKey);
});

test("another admin's role change arriving while the form is open leaves the form untouched", async () => {
    me = { id: 'admin-1' };
    setRole.mockClear();
    let setUserRole: (role: 'member' | 'admin') => void = () => {};
    function Detail() {
        const [role, set] = useState<'member' | 'admin'>('member');
        setUserRole = set;
        return createElement(UserDetail, { user: account(USER, role) });
    }
    const detail = await renderInRouter(() => createElement(Detail));
    await openForm(detail);
    await act(async () => setUserRole('admin'));
    expect([...detail.querySelectorAll('button')].some((b) => b.textContent?.endsWith('Save'))).toBe(true);
    await pick([...detail.querySelectorAll('button')].find((b) => b.textContent?.endsWith('Save')));
    expect(setRole).not.toHaveBeenCalled();
});

// The server refuses to delete your own account, so its Danger zone isn't offered either.
test('on your own account you reset your password and edit your role, and nothing else', async () => {
    me = { id: ADMIN };
    expect(await actionsOn({ ...account(ADMIN, 'admin'), twoFactor: 'on' })).toEqual({
        ...NONE,
        signIn: true,
        reset: true,
        edit: true,
        role: true,
        total: 2,
    });
});

test("another admin's account has every action but Remove 2FA", async () => {
    me = { id: 'admin-1' };
    expect(await actionsOn({ ...account(USER, 'admin'), twoFactor: 'on' })).toEqual({
        ...NONE,
        signIn: true,
        reset: true,
        signOut: true,
        dangerZone: true,
        deactivate: true,
        delete: true,
        edit: true,
        role: true,
        total: 5,
    });
});

test('a member with 2FA off has only the role in the form', async () => {
    me = { id: 'admin-1' };
    expect(await actionsOn(account(USER, 'member'))).toEqual({
        ...NONE,
        signIn: true,
        reset: true,
        signOut: true,
        dangerZone: true,
        deactivate: true,
        delete: true,
        edit: true,
        role: true,
        total: 5,
    });
});

test('a member with 2FA on has Remove 2FA in the form, on the Two-factor row beside On', async () => {
    me = { id: 'admin-1' };
    expect(await actionsOn({ ...account(USER, 'member'), twoFactor: 'on' })).toEqual({
        ...NONE,
        signIn: true,
        reset: true,
        signOut: true,
        dangerZone: true,
        deactivate: true,
        delete: true,
        edit: true,
        role: true,
        removeTwoFactor: true,
        total: 6,
    });
    const detail = await renderForm({ ...account(USER, 'member'), twoFactor: 'on' });
    expect(twoFactorRow(detail)).toBe('On');
});

test('a member with 2FA off or through SSO has no Remove 2FA', async () => {
    me = { id: 'admin-1' };
    for (const twoFactor of ['off', 'sso'] as const) {
        expect((await actionsOn({ ...account(USER, 'member'), twoFactor })).removeTwoFactor).toBe(false);
    }
});

test('a member on a proven SSO domain has Allow SSO in the form, and none once allowed', async () => {
    me = { id: 'admin-1' };
    expect(await actionsOn({ ...account(USER, 'member'), sso: 'eligible' })).toEqual({
        ...NONE,
        signIn: true,
        reset: true,
        signOut: true,
        dangerZone: true,
        deactivate: true,
        delete: true,
        edit: true,
        role: true,
        allowSso: true,
        total: 6,
    });
    for (const sso of ['linked', 'allowed'] as const) {
        expect((await actionsOn({ ...account(USER, 'member'), sso })).allowSso).toBe(false);
    }
});

test('a guest has no Reset password and no Edit, and can be signed out, deactivated and deleted', async () => {
    me = { id: 'admin-1' };
    expect(await actionsOn(account(USER, null), true)).toEqual({
        ...NONE,
        signIn: true,
        signOut: true,
        dangerZone: true,
        deactivate: true,
        delete: true,
        total: 3,
    });
});

test('a deactivated guest has Reactivate in the form and no Sign-in section, since Deactivate ended their sign-ins', async () => {
    me = { id: 'admin-1' };
    expect(await actionsOn({ ...account(USER, null), deactivatedAt: DEACTIVATED_AT }, true)).toEqual({
        ...NONE,
        dangerZone: true,
        delete: true,
        edit: true,
        reactivate: true,
        total: 2,
    });
});

test('a deactivated member has Reactivate in the form on the Deactivated row and no Deactivate', async () => {
    me = { id: 'admin-1' };
    expect(await actionsOn({ ...account(USER, 'member'), deactivatedAt: DEACTIVATED_AT })).toEqual({
        ...NONE,
        signIn: true,
        reset: true,
        signOut: true,
        dangerZone: true,
        delete: true,
        edit: true,
        role: true,
        reactivate: true,
        total: 5,
    });
    const detail = await renderForm({ ...account(USER, 'member'), deactivatedAt: DEACTIVATED_AT });
    expect(rowState(detail, 'Deactivated')).toBe('20 Nov 2026');
});

test('the form shows the rows of the view, in the same order', async () => {
    me = { id: 'admin-1' };
    const user: AdminUserRow = {
        ...account(USER, 'member'),
        sso: 'eligible',
        twoFactor: 'on',
        deactivatedAt: DEACTIVATED_AT,
    };
    const detail = await renderDetail(user);
    const text = (labels: Element[]) => labels.map((l) => l.textContent);
    expect(text(rowLabels(detail))).toEqual(ROW_LABELS);
    await openForm(detail);
    expect(text(rowLabels(detail))).toEqual(ROW_LABELS);
});

test('the Sign-in buttons are outline, not red, and the Danger zone buttons are red', async () => {
    me = { id: 'admin-1' };
    const detail = await renderForm({ ...account(USER, 'member'), twoFactor: 'on' });
    for (const button of [resetButton(detail), signOutButton(detail), removeButton(detail)]) {
        expect(button?.getAttribute('data-variant')).toBe('outline');
    }
    for (const button of [deactivateButton(detail), deleteButton(detail)]) {
        expect(button?.getAttribute('data-variant')).toBe('destructive');
    }
});

test('Reset password on a member who signs in with SSO says it ends their SSO sign-in', async () => {
    me = { id: 'admin-1' };
    const detail = await renderDetail({ ...account(USER, 'member'), sso: 'linked' });
    await act(async () => resetButton(detail)?.click());
    expect(prompt()?.textContent).toContain('Their SSO sign-in ends too');
});

test('Reset password on a deactivated account says they stay deactivated', async () => {
    me = { id: 'admin-1' };
    const detail = await renderDetail({ ...account(USER, 'member'), deactivatedAt: DEACTIVATED_AT });
    await act(async () => resetButton(detail)?.click());
    expect(prompt()?.textContent).toContain('They stay deactivated until you reactivate them.');
});

test('Remove 2FA asks first in red, saying how they sign in, that their apps take the password, and the mail', async () => {
    me = { id: 'admin-1' };
    removeTwoFactor.mockClear();
    const detail = await renderForm({ ...account(USER, 'member'), twoFactor: 'on' });
    await act(async () => removeButton(detail)?.click());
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
    function Detail() {
        const [twoFactor, set] = useState<AdminUserRow['twoFactor']>('on');
        setTwoFactor = set;
        return createElement(UserDetail, { user: { ...account(USER, 'member'), twoFactor } });
    }
    const detail = await renderInRouter(() => createElement(Detail));
    await openForm(detail);
    await act(async () => removeButton(detail)?.click());
    expect(prompt()?.querySelector('h2')?.textContent).toBe('Remove 2FA for Ada');
    // Someone else removes it while the question is open: it stays in sight until it is answered.
    await act(async () => setTwoFactor('off'));
    expect(prompt()?.querySelector('h2')?.textContent).toBe('Remove 2FA for Ada');
    await act(async () => promptButton('Cancel')?.click());
    // The person sets 2FA up again later.
    await act(async () => setTwoFactor('on'));
    expect(prompt()).toBeNull();
});

const LEAD = 'Ada is signed out in every browser and their app passwords stop working.';
const PASSWORD =
    ' Their password still works, in a browser and in their mail, calendar and file apps, until you reset it.';
const SSO = ' Your login system lets them back in until you remove them there.';

test('Sign out everywhere asks first in red and says the password still works', async () => {
    me = { id: 'admin-1' };
    signOutEverywhere.mockClear();
    const detail = await renderDetail(account(USER, 'member'));
    await act(async () => signOutButton(detail)?.click());
    expect(signOutEverywhere).not.toHaveBeenCalled();
    expect(prompt()?.querySelector('h2')?.textContent).toBe('Sign out Ada everywhere');
    expect(prompt()?.querySelector('strong')?.textContent).toBe('Ada');
    expect(prompt()?.textContent).toContain(LEAD + PASSWORD);
    expect(prompt()?.textContent).not.toContain('login system');
    expect(promptButton('Sign out everywhere')?.getAttribute('data-variant')).toBe('destructive');
    await act(async () => promptButton('Sign out everywhere')?.click());
    expect(signOutEverywhere.mock.calls).toEqual([[USER]]);
    expect(prompt()).toBeNull();
});

async function signOutText(user: AdminUserRow, guest?: boolean) {
    const detail = await renderDetail(user, guest);
    await act(async () => signOutButton(detail)?.click());
    const text = prompt()?.querySelector('[data-slot="dialog-description"]')?.textContent;
    await unmount();
    return text;
}

test('the question says what still lets them back in, for every way they sign in', async () => {
    me = { id: 'admin-1' };
    const member = account(USER, 'member');
    expect(await signOutText({ ...member, twoFactor: 'on' })).toBe(
        'Ada is signed out in every browser, their app passwords stop working and trusted browsers ask for the 2FA code again. Their mail, calendar and file apps stay out until they make a new app password.',
    );
    expect(await signOutText(account(USER, null), true)).toBe(
        'Ada is signed out in every browser and signs in again with a code by email.',
    );
    for (const sso of ['linked', 'allowed'] as const) {
        expect(await signOutText({ ...member, sso })).toBe(LEAD + PASSWORD + SSO);
        expect(await signOutText({ ...member, sso, twoFactor: 'sso' })).toBe(LEAD + SSO);
    }
    expect(await signOutText({ ...member, sso: 'eligible' })).toBe(LEAD + PASSWORD);
    // A member without a password whose domain is no longer proven has no SSO state, so nothing promises it.
    expect(await signOutText({ ...member, twoFactor: 'sso' })).toBe(LEAD);
});

test("a deactivated account's question says what it deletes, not that they can sign back in", async () => {
    me = { id: 'admin-1' };
    const cases: [AdminUserRow, boolean, string][] = [
        [
            { ...account(USER, 'member'), twoFactor: 'on', sso: 'linked' },
            false,
            'Ada is deactivated, so this deletes their app passwords and makes trusted browsers ask for the 2FA code again. After you reactivate them they make new app passwords.',
        ],
        [
            account(USER, 'member'),
            false,
            'Ada is deactivated, so this deletes their app passwords. After you reactivate them they make new app passwords.',
        ],
    ];
    for (const [user, guest, text] of cases) {
        const detail = await renderDetail({ ...user, deactivatedAt: DEACTIVATED_AT }, guest);
        await act(async () => signOutButton(detail)?.click());
        expect(prompt()?.textContent).toContain(text);
        expect(prompt()?.textContent).not.toMatch(/sign back in|signs in again|still works/);
        await unmount();
    }
});

test('Deactivate says in the Danger zone what it does', async () => {
    me = { id: 'admin-1' };
    const detail = await renderDetail(account(USER, 'member'));
    expect(dangerZone(detail)?.textContent).toContain(
        'Lock this user out of every sign-in, and keep their files and mail.',
    );
});

test('Deactivate asks first in red, naming what stops and what stays', async () => {
    me = { id: 'admin-1' };
    setUserActive.mockClear();
    const detail = await renderDetail(account(USER, 'member'));
    await act(async () => deactivateButton(detail)?.click());
    expect(setUserActive).not.toHaveBeenCalled();
    expect(prompt()?.querySelector('h2')?.textContent).toBe('Deactivate Ada');
    expect(prompt()?.querySelector('strong')?.textContent).toBe('Ada');
    expect(prompt()?.textContent).toContain(
        "Ada is signed out everywhere and can't sign in again, in a browser or in a mail, calendar or file app, until you reactivate the account. Connected mail apps are disconnected.",
    );
    expect(paragraphsOf(prompt())).toContain(
        'Their files, mail and calendars stay. Mail sent to them is refused, so its sender learns they left.',
    );
    expect(promptButton('Deactivate')?.getAttribute('data-variant')).toBe('destructive');
    await act(async () => promptButton('Deactivate')?.click());
    expect(setUserActive.mock.calls).toEqual([[{ userId: USER, active: false }]]);
    expect(prompt()).toBeNull();
});

test('Deactivate says nothing of mail refused where this server keeps no mailbox for the person', async () => {
    me = { id: 'admin-1' };
    const hosted = config;
    try {
        for (const elsewhere of [
            { mailEnabled: true, mailDomain: 'mail.eigen.is' },
            { mailEnabled: false, mailDomain: 'test.eigen.is' },
        ]) {
            config = elsewhere;
            const detail = await renderDetail(account(USER, 'member'));
            await act(async () => deactivateButton(detail)?.click());
            expect(paragraphsOf(prompt())).toContain('Their files, mail and calendars stay.');
            expect(prompt()?.textContent).not.toContain('refused');
            await unmount();
        }
    } finally {
        config = hosted;
    }
});

test("a guest's Deactivate says the code stops and what was shared stays", async () => {
    me = { id: 'admin-1' };
    const detail = await renderDetail(account(USER, null), true);
    await act(async () => deactivateButton(detail)?.click());
    expect(prompt()?.textContent).toContain(
        "Ada is signed out and can't sign in with a code by email until you reactivate them.",
    );
    expect(paragraphsOf(prompt())).toContain('What was shared with them stays shared.');
});

test('Reactivate asks first, not in red, saying they sign in as before', async () => {
    me = { id: 'admin-1' };
    setUserActive.mockClear();
    const detail = await renderForm({ ...account(USER, 'member'), deactivatedAt: DEACTIVATED_AT });
    await act(async () => reactivateButton(detail)?.click());
    expect(setUserActive).not.toHaveBeenCalled();
    expect(prompt()?.querySelector('h2')?.textContent).toBe('Reactivate Ada');
    expect(prompt()?.textContent).toContain('Ada can sign in again as before.');
    expect(promptButton('Reactivate')?.getAttribute('data-variant')).not.toBe('destructive');
    await act(async () => promptButton('Reactivate')?.click());
    expect(setUserActive.mock.calls).toEqual([[{ userId: USER, active: true }]]);
    await unmount();

    const guest = await renderForm({ ...account(USER, null), deactivatedAt: DEACTIVATED_AT }, true);
    await act(async () => reactivateButton(guest)?.click());
    expect(prompt()?.textContent).toContain('Ada can sign in again with a code by email.');
});

test('the Deactivate question keeps its words while it closes, though the row turns deactivated behind it', async () => {
    me = { id: 'admin-1' };
    const release = holdClosingDialogs();
    try {
        let setDeactivatedAt: (at: Date | undefined) => void = () => {};
        function Detail() {
            const [deactivatedAt, set] = useState<Date>();
            setDeactivatedAt = set;
            return createElement(UserDetail, { user: { ...account(USER, 'member'), deactivatedAt } });
        }
        setUserActive.mockImplementation(async () => setDeactivatedAt(DEACTIVATED_AT));
        const detail = await renderInRouter(() => createElement(Detail));
        await act(async () => deactivateButton(detail)?.click());
        await act(async () => promptButton('Deactivate')?.click());
        expect(closingDialog()?.querySelector('h2')?.textContent).toBe('Deactivate Ada');
    } finally {
        setUserActive.mockImplementation(async () => {});
        release();
    }
});

const deactivatedRow = (detail: HTMLElement) => rowState(detail, 'Deactivated');

test('a deactivated account shows since when, a member or a guest, and an active one has no such row', async () => {
    me = { id: 'admin-1' };
    expect(deactivatedRow(await renderDetail(account(USER, 'member')))).toBeNull();
    await unmount();
    expect(deactivatedRow(await renderDetail({ ...account(USER, 'member'), deactivatedAt: DEACTIVATED_AT }))).toBe(
        '20 Nov 2026',
    );
    await unmount();
    const guest = await renderDetail({ ...account(USER, null), deactivatedAt: DEACTIVATED_AT }, true);
    expect(deactivatedRow(guest)).toBe('20 Nov 2026');
});
