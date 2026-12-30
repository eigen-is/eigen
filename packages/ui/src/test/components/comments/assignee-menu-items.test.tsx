// Assign to is a choice: a submenu of Me, Unassigned and the members, the assignee checked.
import { afterEach, expect, mock, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import type { Reference } from '@workspace/lib/types/owner';
import { installHappyDom } from '../../happy-dom';
import { checkRows, clickRow, menuRows, openSubmenu, renderOpenMenu } from '../../menu-rows';

installHappyDom();

const ME = testRef('me'.padEnd(32, '0'));
const OLIVIA = testRef('olivia'.padEnd(32, '0'));
const realPublic = await import('@workspace/lib/public');
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePeople: () => ({ [OLIVIA]: { displayName: 'Olivia', resolvedEmail: 'olivia@example.com' } }),
}));
// The avatar's initial would read into the row's name.
mock.module('../../../components/comments/member-avatar', () => ({ MemberAvatar: () => null }));

const { createElement } = await import('react');
const { AssigneeMenuItems } = await import('../../../components/comments/assignee-menu-items');

let unmount = async () => {};
afterEach(() => unmount());

const members = [
    { ref: ME, email: 'me@example.com', read: true, write: true },
    { ref: OLIVIA, email: 'olivia@example.com', read: true, write: true },
];

async function render(assignee: Reference | null, onAssign = (_ref: Reference | null) => {}) {
    ({ unmount } = await renderOpenMenu(createElement(AssigneeMenuItems, { members, me: ME, assignee, onAssign })));
    expect(menuRows()).toEqual(['Assign to']);
    await openSubmenu('Assign to');
}

test('the assignee is checked, the current user pinned as Me', async () => {
    await render(OLIVIA);
    expect(checkRows()).toEqual([
        ['Me', 'false'],
        ['Unassigned', 'false'],
        ['Olivia', 'true'],
    ]);
});

test('an unassigned card checks Unassigned, and Me assigns the current user', async () => {
    const onAssign = mock((_ref: Reference | null) => {});
    await render(null, onAssign);
    expect(checkRows().filter(([, checked]) => checked === 'true')).toEqual([['Unassigned', 'true']]);
    await clickRow('Me');
    expect(onAssign.mock.calls).toEqual([[ME]]);
});
