// Add member opens on its search, and a click on a user, or the arrow keys and Enter, adds that one to the team and
// clears the search, while the dialog stays open for the next. While an add runs, that user's row is busy and the other rows wait.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import type { OrgMember } from '@workspace/lib/types/admin';
import { type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

type Add = { teamId: string; userIds: string[] };
const addMembers = mock((_add: Add) => {});
// The add that is running, if any.
let running: Add | undefined;
// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realAdmin = { ...(await import('@workspace/lib/admin')) };
mock.module('@workspace/lib/admin', () => ({
    ...realAdmin,
    useAddTeamMembers: () => ({ isPending: running !== undefined, variables: running, mutate: addMembers }),
}));
// Each member as a user id the server makes, and the name a row shows for it: the rows ask the lookup, which this
// test has no server for.
const ADA = 'ada'.padEnd(32, '0');
const GRACE = 'grace'.padEnd(32, '0');
const NAMES: Record<string, string> = { [ADA]: 'Ada', [GRACE]: 'Grace' };
const realUser = { ...(await import('@workspace/ui/components/user')) };
mock.module('@workspace/ui/components/user', () => ({
    ...realUser,
    UserItem: ({ reference }: { reference: string }) => NAMES[reference],
}));
afterAll(() => {
    mock.module('@workspace/lib/admin', () => realAdmin);
    mock.module('@workspace/ui/components/user', () => realUser);
});

const { act, createElement } = await import('react');
const { AddMemberDialog } = await import('../../../components/admin/add-member-dialog');

let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    addMembers.mockClear();
    running = undefined;
});

const member = (userId: string, name: string): OrgMember => ({
    id: `m-${userId}`,
    userId,
    name,
    email: `${userId}@test.eigen.is`,
    role: 'member',
    createdAt: new Date('2026-10-01'),
});

async function open() {
    ({ unmount } = await renderInDocument(
        createElement(AddMemberDialog, {
            open: true,
            onOpenChange: () => {},
            error: null,
            teamId: 'team-1',
            availableMembers: [member(GRACE, 'Grace'), member(ADA, 'Ada')],
        }),
    ));
}

const search = () => {
    const field = document.querySelector('[role="dialog"] input');
    if (!(field instanceof HTMLInputElement)) throw new Error('no search field');
    return field;
};
const row = (name: string) =>
    [...document.querySelectorAll('[role="option"]')].find((b) => b.textContent?.includes(name));

test('the search has the focus as the dialog opens, and the users are listed by name', async () => {
    await open();
    expect(document.activeElement).toBe(search());
    expect([...document.querySelectorAll('[role="option"]')].map((option) => option.textContent)).toEqual([
        'Ada',
        'Grace',
    ]);
});

test('a click adds that user to the team, clears the search and keeps the dialog open', async () => {
    await open();
    await type(search(), 'ád');
    expect(row('Grace')).toBeUndefined();
    await act(async () => row('Ada')?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(addMembers.mock.calls).toEqual([[{ teamId: 'team-1', userIds: [ADA] }]]);
    expect(search().value).toBe('');
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
});

test('the arrow keys move over the users by name, and Enter adds the one they are on', async () => {
    await open();
    const press = (key: string) =>
        act(async () => search().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
    await press('ArrowDown');
    await press('Enter');
    expect(addMembers.mock.calls).toEqual([[{ teamId: 'team-1', userIds: [GRACE] }]]);
});

test('while an add runs its row shows a spinner, and no row adds anything more', async () => {
    running = { teamId: 'team-1', userIds: [ADA] };
    await open();
    expect(row('Ada')?.querySelector('.eigen-late')).not.toBeNull();
    expect(row('Grace')?.querySelector('.eigen-late')).toBeNull();
    for (const name of ['Ada', 'Grace'])
        await act(async () => row(name)?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(addMembers).not.toHaveBeenCalled();
});
