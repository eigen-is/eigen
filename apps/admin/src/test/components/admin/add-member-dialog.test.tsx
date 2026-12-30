// Add member adds one user after another: a click, or the arrow keys and Enter, adds one and clears the search, and
// the dialog stays open for the next. While an add runs its row is busy, and a pick waits for it. The row that Enter
// would add is always in view.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { present } from '@workspace/lib/test/present';
import type { OrgMember } from '@workspace/lib/types/admin';
import { type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import type { Add } from '../../add-team-members';

installHappyDom();

const addMembers = mock(async (_add: Add) => {});
const { useStubbedAdd } = await import('../../add-team-members');
// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realAdmin = { ...(await import('@workspace/lib/admin')) };
mock.module('@workspace/lib/admin', () => ({
    ...realAdmin,
    useAddTeamMembers: () => useStubbedAdd(addMembers),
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

const { act, createElement, useState } = await import('react');
const { AddMemberDialog } = await import('../../../components/admin/add-member-dialog');

let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => addMembers.mockClear());

const member = (userId: string, name: string): OrgMember => ({
    id: `m-${userId}`,
    userId,
    name,
    email: `${userId}@test.eigen.is`,
    role: 'member',
    createdAt: new Date('2026-10-01'),
});

let setMembers: (members: OrgMember[]) => void;
function Dialog() {
    const [availableMembers, set] = useState([member(GRACE, 'Grace'), member(ADA, 'Ada')]);
    setMembers = set;
    const props = { open: true, onOpenChange: () => {}, error: null, teamId: 'team-1', availableMembers };
    return createElement(AddMemberDialog, props);
}

async function open() {
    ({ unmount } = await renderInDocument(createElement(Dialog)));
}

const search = () => {
    const field = document.querySelector('[role="dialog"] input');
    if (!(field instanceof HTMLInputElement)) throw new Error('no search field');
    return field;
};
const row = (name: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((b) => b.textContent?.includes(name));
const click = (name: string) => act(async () => row(name)?.click());
const press = (key: string) =>
    act(async () => search().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
// Keeps the next add running until the test ends it.
function holdAdd() {
    const { promise, resolve } = Promise.withResolvers<void>();
    addMembers.mockImplementationOnce(() => promise);
    return () => act(async () => resolve());
}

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
    await click('Ada');
    expect(addMembers.mock.calls).toEqual([[{ teamId: 'team-1', userIds: [ADA] }]]);
    expect(search().value).toBe('');
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
});

test('the arrow keys move over the users by name, and Enter adds the one they are on', async () => {
    await open();
    await press('ArrowDown');
    await press('Enter');
    expect(addMembers.mock.calls).toEqual([[{ teamId: 'team-1', userIds: [GRACE] }]]);
});

test('while an add runs its row shows a spinner, and no row adds anything more', async () => {
    const end = holdAdd();
    await open();
    await click('Ada');
    expect(row('Ada')?.querySelectorAll('.eigen-late, .eigen-until-late')).toHaveLength(2);
    expect(row('Grace')?.querySelectorAll('.eigen-late, .eigen-until-late')).toHaveLength(0);
    for (const name of ['Ada', 'Grace']) await click(name);
    await end();
    expect(addMembers.mock.calls).toEqual([[{ teamId: 'team-1', userIds: [ADA] }]]);
});

test('a user searched for while an add runs is added by Enter once it has ended', async () => {
    const end = holdAdd();
    await open();
    await type(search(), 'ada');
    await press('Enter');
    await type(search(), 'gra');
    await press('Enter');
    expect(search().value).toBe('gra');
    await end();
    await press('Enter');
    expect(addMembers.mock.calls.map(([{ userIds }]) => userIds)).toEqual([[ADA], [GRACE]]);
});

test('once the added user leaves the list, the highlight is on the first one, scrolled into view', async () => {
    await open();
    const list = present(document.querySelector('[role="listbox"]'), 'the list');
    await press('ArrowDown');
    await press('Enter');
    list.scrollTop = 40;
    await act(async () => setMembers([member(ADA, 'Ada')]));
    expect(row('Ada')?.getAttribute('aria-selected')).toBe('true');
    expect(list.scrollTop).toBe(0);
});
