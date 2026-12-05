// Make admin keeps the dialog contract. It says why a member who signs in with SSO needs a password and what setting it
// ends, suggests one the admin may edit, and sends it with the member. A failure keeps the dialog open, and a retry
// sends the same password.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

type MakeAdminInput = { memberId: string; userId: string; password: string };
const makeAdmin = mock(async (_input: MakeAdminInput) => {});
const organizations: (string | undefined)[] = [];
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAdmin = { ...(await import('@workspace/lib/admin')) };
mock.module('@workspace/lib/admin', () => ({
    ...realAdmin,
    useMakeAdminWithPassword: (organizationId?: string) => {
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
        memberId: 'm1',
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

test('it says why a password is needed and what it ends, sends it with the member, and the dialog closes', async () => {
    ({ unmount } = await renderInDocument(createElement(Detail)));
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe('Make Ada an admin');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
        'This person signs in with SSO, and an admin signs in with a password. They are signed out everywhere and their app passwords stop working. Share the new password with them securely.',
    );
    expect(field('Password')).toHaveProperty('value', expect.stringMatching(/^[a-zA-Z2-9]{12}$/));
    await type('Password', 'correct horse');
    await makeAdminButton();
    expect(organizations.at(-1)).toBe('org-1');
    expect(makeAdmin.mock.calls).toEqual([[{ memberId: 'm1', userId: 'u1', password: 'correct horse' }]]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test('a failure keeps the dialog open, and a retry sends the same password', async () => {
    makeAdmin.mockImplementationOnce(async () => {
        const failure = new Error('You are not allowed to change users role');
        onMutationError(failure);
        throw failure;
    });
    ({ unmount } = await renderInDocument(createElement(Detail)));
    await type('Password', 'correct horse');
    await makeAdminButton();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await makeAdminButton();
    expect(makeAdmin.mock.calls.map(([input]) => input.password)).toEqual(['correct horse', 'correct horse']);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
});
