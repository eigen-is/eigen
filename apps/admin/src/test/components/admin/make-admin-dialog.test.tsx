// Make admin keeps the dialog contract. It says what setting the password ends, suggests one the admin may edit, and
// sends it with the admin role in one write. A failure keeps the dialog open, and a retry sends the same password.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

type MakeAdminInput = { userId: string; role: 'admin' | 'member'; password?: string };
const makeAdmin = mock(async (_input: MakeAdminInput) => {});
const organizations: string[] = [];
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAdmin = { ...(await import('@workspace/lib/admin')) };
mock.module('@workspace/lib/admin', () => ({
    ...realAdmin,
    useSetMemberRole: (organizationId: string) => {
        organizations.push(organizationId);
        return { mutateAsync: makeAdmin, isPending: false };
    },
}));
afterAll(() => {
    mock.module('@workspace/lib/admin', () => realAdmin);
});

const { act, createElement, useState } = await import('react');
const { onMutationError } = await import('@workspace/lib/api-error');
const { MakeAdminDialog } = await import('../../../components/admin/make-admin-dialog');

let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    makeAdmin.mockClear();
    organizations.length = 0;
});

// The dialog under a parent that owns `open`, as the user's detail does.
function Detail() {
    const [open, setOpen] = useState(true);
    return createElement(MakeAdminDialog, {
        open,
        onOpenChange: setOpen,
        organizationId: 'org-1',
        userId: 'u1',
        userName: 'Ada',
    });
}

const makeAdminButton = () =>
    act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Make admin')?.click());

test('Make admin keeps the dialog contract', async () => {
    await expectFormContract({
        kind: 'dialog',
        render: () => createElement(Detail),
        submitLabel: 'Make admin',
        firstField: 'Password',
        onSubmit: makeAdmin,
        makeChanged: () => type('Password', 'correct horse'),
        makeInvalid: () => type('Password', 'short'),
        invalidField: 'Password',
    });
});

test('it says what the password ends, sends it with the admin role, and the dialog closes', async () => {
    ({ unmount } = await renderInDocument(createElement(Detail)));
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe('Make Ada an admin');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
        'Ada gets this password, and every other way in is signed out: their sessions, app passwords and single sign-on. Share the password with them securely.',
    );
    expect(field('Password')).toHaveProperty('value', expect.stringMatching(/^[a-zA-Z2-9]{12}$/));
    await type('Password', 'correct horse');
    await makeAdminButton();
    expect(organizations.at(-1)).toBe('org-1');
    expect(makeAdmin.mock.calls).toEqual([[{ userId: 'u1', role: 'admin', password: 'correct horse' }]]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test('a failure keeps the dialog open with its suggested password, and a retry sends the same one', async () => {
    makeAdmin.mockImplementationOnce(async () => {
        const failure = new Error('This person is no longer a member of the organization');
        onMutationError(failure);
        throw failure;
    });
    ({ unmount } = await renderInDocument(createElement(Detail)));
    await makeAdminButton();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    const suggested = makeAdmin.mock.calls[0]?.[0].password;
    expect(suggested).toMatch(/^[a-zA-Z2-9]{12}$/);
    expect(field('Password')).toHaveProperty('value', suggested);
    await makeAdminButton();
    expect(makeAdmin.mock.calls.map(([input]) => input.password)).toEqual([suggested, suggested]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
});
