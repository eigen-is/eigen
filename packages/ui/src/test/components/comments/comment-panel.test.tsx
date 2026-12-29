// A list row reads the card's title, whatever the card is anchored to, and "Comment" when it has none. Only a host
// whose cards can sit somewhere the reader isn't looking, such as a sheet's other tabs, puts a prefix before it. With
// no row to show it says so in text alone, and how many comments the filter hides.
import { afterAll, expect, mock, test } from 'bun:test';
import type { CommentCard } from '@workspace/lib/types/comments';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const realAuth = await import('@workspace/lib/auth');
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => ({ user: null }), useIsGuest: () => false }));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { act, createElement } = await import('react');
const { CommentPanel } = await import('../../../components/comments/comment-panel');

const titled: CommentCard = { id: 'titled', title: 'Check this', description: '', chatName: 'titled.eigenchat' };
const untitled: CommentCard = { id: 'untitled', title: '', description: '', chatName: 'untitled.eigenchat' };

function renderPanel(card: CommentCard, titlePrefixes?: ReadonlyMap<string, string>) {
    return renderInDocument(
        createElement(CommentPanel, {
            comments: [{ card, entry: undefined }],
            hidden: 0,
            titlePrefixes,
            isCardDeleted: () => false,
            pathId: 'doc-1',
            onClearFilters: () => {},
        }),
    );
}

const rowTitle = () => document.querySelector('.line-clamp-2')?.textContent;

test.each([
    { hidden: 0, says: 'No comments' },
    { hidden: 2, says: 'No comments2 hidden · Clear filters' },
])('an empty list with $hidden comments hidden says so in text alone', async ({ hidden, says }) => {
    const onClearFilters = mock(() => {});
    const { container, unmount } = await renderInDocument(
        createElement(CommentPanel, {
            comments: [],
            hidden,
            isCardDeleted: () => false,
            pathId: 'doc-1',
            onClearFilters,
        }),
    );
    expect(container.textContent).toBe(says);
    expect(container.querySelectorAll('svg').length).toBe(0);
    await act(async () => container.querySelector('button')?.click());
    expect(onClearFilters).toHaveBeenCalledTimes(hidden > 0 ? 1 : 0);
    await unmount();
});

test('a row reads the title of its card', async () => {
    const { unmount } = await renderPanel(titled);
    expect(rowTitle()).toBe('Check this');
    await unmount();
});

test('a row without a title reads Comment', async () => {
    const { unmount } = await renderPanel(untitled);
    expect(rowTitle()).toBe('Comment');
    await unmount();
});

test('a prefix goes before the title, and only on the card it names', async () => {
    const prefixes = new Map([['titled', 'Sheet2']]);
    const named = await renderPanel(titled, prefixes);
    expect(rowTitle()).toBe('Sheet2 · Check this');
    await named.unmount();

    const other = await renderPanel(untitled, prefixes);
    expect(rowTitle()).toBe('Comment');
    await other.unmount();
});

test('a prefix goes before the Comment of a card without a title', async () => {
    const { unmount } = await renderPanel(untitled, new Map([['untitled', 'Sheet2']]));
    expect(rowTitle()).toBe('Sheet2 · Comment');
    await unmount();
});
