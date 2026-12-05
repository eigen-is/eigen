// The owner's home is the owner's alone: an admin who opens the owner's account sees no Backup section, as they see
// no Reset password and no Delete, while every other account shows it. The owner sees it on their own account. A
// delete keeps its question busy until the page has left for the users list. A role change waits for Save, whose
// button spins while it saves and sends once however often it is pressed. A member on a proven SSO domain shows
// whether they sign in with SSO or are allowed to, or a button that asks first and then allows them. Making a member who signs in with
// SSO an admin asks for a password first; a member only allowed or not yet allowed is promoted at once.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { NavigateOptions } from '@tanstack/react-router';
import type { AdminUserRow } from '@workspace/lib/types/admin';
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
const updateRole = mock(async (_member: { memberId: string; userId: string; role: string }) => {});
const allowSso = mock(async (_userIds: readonly string[]) => {});
const makeAdmin = mock(async (_input: { memberId: string; userId: string; password: string }) => {});
const realAdmin = { ...(await import('@workspace/lib/admin')) };
mock.module('@workspace/lib/admin', () => ({
    ...realAdmin,
    useAllowSso: () => ({ mutateAsync: allowSso, isPending: false }),
    useMakeAdminWithPassword: () => ({ mutateAsync: makeAdmin, isPending: false }),
    useDeleteUser: () => ({ mutateAsync: deleteUser, isPending: false }),
    useUpdateMemberRole: () => ({ mutate: updateRole, mutateAsync: updateRole, isPending: false }),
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

const { act, createElement } = await import('react');
const { UserDetail, UserDetailToolbar } = await import('../../../components/admin/user-detail');

let unmount = async () => {};
afterEach(() => unmount());

const account = (id: string, role: AdminUserRow['role']): AdminUserRow => ({
    id,
    name: 'Ada',
    email: 'ada@test.eigen.is',
    memberId: `m-${id}`,
    role,
    createdAt: new Date('2026-10-01'),
    lastActiveAt: null,
    teams: [],
});

async function renderDetail(user: AdminUserRow) {
    let container: HTMLElement;
    ({ container, unmount } = await renderInDocument(createElement(UserDetail, { user, organizationId: 'org-1' })));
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
    expect(navigate.mock.calls).toEqual([[{ to: '/users', search: {} }]]);
    expect(confirm()?.getAttribute('aria-busy')).toBe('true');
    await act(async () => leave());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test('Save sends a role change once and spins while it saves', async () => {
    me = { id: 'admin-1' };
    const { promise: saved, resolve: save } = Promise.withResolvers<void>();
    updateRole.mockImplementation(() => saved);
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
    expect(updateRole).not.toHaveBeenCalled();
    const saveButton = () => [...detail.querySelectorAll('button')].find((b) => b.textContent?.endsWith('Save'));
    await click(saveButton());
    await click(saveButton());
    expect(updateRole.mock.calls).toEqual([[{ memberId: `m-${USER}`, userId: USER, role: 'admin' }]]);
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

test('Allow SSO asks first, says what to do with an account that may not be theirs, then allows this one member', async () => {
    me = { id: 'admin-1' };
    allowSso.mockClear();
    const detail = await renderDetail({ ...account(USER, 'member'), sso: 'eligible' });
    expect(ssoRow(detail)).toBe('Allow SSO');
    await act(async () => [...detail.querySelectorAll('button')].find((b) => b.textContent === 'Allow SSO')?.click());
    expect(allowSso).not.toHaveBeenCalled();
    const question = document.querySelector('[role="dialog"]');
    expect(question?.textContent).toContain('Allow Ada to sign in with SSO?');
    expect(question?.textContent).toContain('reset the password first');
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

test('Save of admin on a member who signs in with SSO asks for a password, which Make admin sends', async () => {
    me = { id: 'admin-1' };
    updateRole.mockClear();
    makeAdmin.mockClear();
    const detail = await renderDetail({ ...account(USER, 'member'), sso: 'linked' });
    await saveAsAdmin(detail);
    expect(prompt()?.textContent).toContain('This person signs in with SSO, and an admin signs in with a password.');
    expect(updateRole).not.toHaveBeenCalled();
    await pick(promptButton('Make admin'));
    expect(makeAdmin.mock.calls).toEqual([
        [{ memberId: `m-${USER}`, userId: USER, password: expect.stringMatching(/^[a-zA-Z2-9]{12}$/) }],
    ]);
    expect(updateRole).not.toHaveBeenCalled();
    expect(prompt()).toBeNull();
});

test('Cancel on the password question changes nothing', async () => {
    me = { id: 'admin-1' };
    updateRole.mockClear();
    makeAdmin.mockClear();
    const detail = await renderDetail({ ...account(USER, 'member'), sso: 'linked' });
    await saveAsAdmin(detail);
    await pick(promptButton('Cancel'));
    expect(prompt()).toBeNull();
    expect(makeAdmin).not.toHaveBeenCalled();
    expect(updateRole).not.toHaveBeenCalled();
});

test('a member only allowed, or not yet allowed, is made an admin with no question', async () => {
    me = { id: 'admin-1' };
    updateRole.mockImplementation(async () => {});
    for (const sso of ['allowed', 'eligible'] as const) {
        updateRole.mockClear();
        const detail = await renderDetail({ ...account(USER, 'member'), sso });
        await saveAsAdmin(detail);
        expect(prompt()).toBeNull();
        expect(updateRole.mock.calls).toEqual([[{ memberId: `m-${USER}`, userId: USER, role: 'admin' }]]);
        await unmount();
    }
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
