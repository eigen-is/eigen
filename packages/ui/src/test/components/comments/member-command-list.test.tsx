// The search over a document's members finds a person as every people list does: by a part of the name or the address,
// without the accents. The rows pinned above the list stay whatever is typed.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import { type } from '../../form-contract';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const NAMES = ['Émile', 'Olivia', 'Noor', 'Sam', 'Ada', 'Grace', 'Linus', 'Joan', 'Edsger'];
const members = NAMES.map((_, i) => ({ ref: testRef(`u${i}`.padEnd(32, '0')), email: '', read: true, write: true }));
const people = Object.fromEntries(
    members.map(({ ref }, i) => [ref, { displayName: NAMES[i], resolvedEmail: `user${i}@example.com` }]),
);
// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/public', () => ({ ...realPublic, usePeople: () => people }));
// The avatar's initial would read into the row's name.
const realAvatar = { ...(await import('../../../components/comments/member-avatar')) };
mock.module('../../../components/comments/member-avatar', () => ({ MemberAvatar: () => null }));
afterAll(() => {
    mock.module('@workspace/lib/public', () => realPublic);
    mock.module('../../../components/comments/member-avatar', () => realAvatar);
});

const { createElement } = await import('react');
const { AuthProvider } = await import('@workspace/lib/auth');
const { MemberCommandList, PinnedAssigneeRows } = await import('../../../components/comments/member-command-list');

let unmount = async () => {};
afterEach(() => unmount());

test.each([
    ['emile', ['Émile']],
    ['USER1@', ['Olivia']],
    ['  sam ', ['Sam']],
    ['oia', []],
])('%p finds %p, below the pinned rows', async (typed, found) => {
    let container: HTMLElement;
    ({ container, unmount } = await renderInDocument(
        createElement(
            AuthProvider,
            null,
            createElement(MemberCommandList, {
                members,
                selected: null,
                onSelect: () => {},
                header: createElement(PinnedAssigneeRows, { selected: null, onSelect: () => {}, meLabel: 'Me' }),
            }),
        ),
    ));
    const search = container.querySelector('input');
    if (!search) throw new Error('no search field');
    await type(search, typed);
    expect([...container.querySelectorAll('[role="option"]')].map((row) => row.textContent)).toEqual(found);
    expect([...container.querySelectorAll('button')].map((row) => row.textContent)).toEqual(['Unassigned']);
    expect(container.textContent?.includes('No people found.')).toBe(found.length === 0);
});
