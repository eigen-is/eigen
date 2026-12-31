// The message list has no ⋮ button, so Shift+F10 and the ContextMenu key are the keyboard's way to a message's menu.
// The key opens the menu of the message under the cursor, at its row, and the contextmenu event the browser may send
// after it opens nothing more. A list a change emptied that the server says goes on loads its next page.
import { afterAll, afterEach, expect, test } from 'bun:test';
import { present } from '@workspace/lib/test/present';
import type { EmailSummary } from '@workspace/lib/types/mail';
import { contextMenuEvent } from '@workspace/ui/test/context-menu-event';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { menuRows } from '@workspace/ui/test/menu-rows';
import { readAloud } from '@workspace/ui/test/read-aloud';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

// happy-dom lays nothing out, and the virtualizer draws no row in a scroller 0 px tall.
// The prototype is held here, as the window's globals are gone by the time afterAll runs. Every window shares
// one HTMLElement class, which owns clientHeight itself, so afterAll puts its getter back rather than deleting the stub.
const elementPrototype = HTMLElement.prototype;
const clientHeight = Object.getOwnPropertyDescriptor(elementPrototype, 'clientHeight');
Object.defineProperty(elementPrototype, 'clientHeight', { configurable: true, get: () => 600 });
afterAll(() => {
    if (clientHeight) Object.defineProperty(elementPrototype, 'clientHeight', clientHeight);
});

const { act, createElement } = await import('react');
const { AuthProvider } = await import('@workspace/lib/auth');
const { useListSelection } = await import('@workspace/ui/hooks/use-list-selection');
const { EmailList } = await import('../../../components/mail/email-list');

let unmount = async () => {};
afterEach(() => unmount());

const email = (id: string, subject: string): EmailSummary => ({
    id,
    subject,
    fromShort: 'Ada',
    fromAddress: 'ada@example.com',
    toShort: 'Grace',
    toAddress: 'grace@example.com',
    recipientsAll: 'grace@example.com',
    textShort: '',
    date: new Date('2026-01-05T14:30:00Z'),
    receivedAt: new Date('2026-01-05T14:30:00Z'),
    isRead: true,
    isFlagged: false,
    isDraft: false,
    isReplied: false,
    hasAttachments: false,
    mailbox: 'INBOX',
    size: 1,
});
const EMAILS = [email('m1', 'Plans'), email('m2', 'Budget')];

type ListProps = {
    activeRowId?: string;
    emails?: EmailSummary[];
    hasMore?: boolean;
    onLoadMore?: () => void;
    error?: Error;
};

function List({ activeRowId, emails = EMAILS, hasMore, onLoadMore, error }: ListProps) {
    const selection = useListSelection({ items: emails, getId: (e) => e.id });
    return createElement(EmailList, {
        orderedEmails: emails,
        selection,
        activeRowId,
        onRowClick: () => {},
        onReply: () => {},
        onReplyAll: () => {},
        onForward: () => {},
        onSetRead: () => {},
        onArchive: () => {},
        onReportSpam: () => {},
        onNotSpam: () => {},
        onDelete: () => {},
        onMoveToFolder: () => {},
        onNewFolder: () => {},
        hasMore,
        onLoadMore,
        error,
    });
}

async function renderList(activeRowId: string) {
    ({ unmount } = await renderInDocument(createElement(AuthProvider, null, createElement(List, { activeRowId }))));
    const list = document.querySelector('[tabindex="0"]');
    if (!(list instanceof HTMLElement)) throw new Error('no message list');
    return list;
}

async function press(target: Element, key: string, init: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    await act(async () => {
        target.dispatchEvent(event);
    });
    return event;
}

test('Shift+F10 and the ContextMenu key open the menu of the message under the cursor', async () => {
    for (const [key, init] of [
        ['ContextMenu', {}],
        ['F10', { shiftKey: true }],
    ] as const) {
        const list = await renderList('m2');
        expect((await press(list, key, init)).defaultPrevented).toBe(true);
        expect(menuRows()).toContain('Reply');
        await unmount();
    }
});

test('the menu opens at the message’s row', async () => {
    const list = await renderList('m2');
    const row = list.querySelector('[data-index="1"]');
    if (!(row instanceof HTMLElement)) throw new Error('the list drew no second row');
    row.getBoundingClientRect = () => new DOMRect(10, 100, 300, 80);
    await press(list, 'ContextMenu');
    // The menu's trigger, a zero-size point the menu opens below.
    const anchor = document.querySelector('[data-slot="dropdown-menu-trigger"]');
    expect(anchor instanceof HTMLElement && [anchor.style.left, anchor.style.top]).toEqual(['310px', '180px']);
});

test('the browser’s contextmenu after the key opens no second menu', async () => {
    const list = await renderList('m1');
    await press(list, 'ContextMenu');
    const follow = contextMenuEvent('chrome-key');
    await act(async () => {
        (document.activeElement ?? list).dispatchEvent(follow);
    });
    expect(follow.defaultPrevented).toBe(true);
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
});

test('an unread message shows the unread dot in the app color and says so, and a read one does neither', async () => {
    const emails = [{ ...email('m1', 'Plans'), isRead: false }, email('m2', 'Budget')];
    ({ unmount } = await renderInDocument(createElement(AuthProvider, null, createElement(List, { emails }))));
    const dotIn = (index: number) =>
        document.querySelector(`[data-index="${index}"] [class*="bg-(--app-current-color)"]`);
    expect(dotIn(0)?.className).toContain('rounded-full');
    expect(dotIn(0)?.className).not.toContain('bg-destructive');
    expect(dotIn(1)).toBeNull();
    const read = (index: number) => readAloud(present(document.querySelector(`[data-index="${index}"]`), 'the row'));
    expect(read(0)[0]).toBe('Unread');
    expect(read(1)).not.toContain('Unread');
});

test('a list with no rows that goes on loads its next page and shows no empty state', async () => {
    let loads = 0;
    const onLoadMore = () => loads++;
    ({ unmount } = await renderInDocument(
        createElement(AuthProvider, null, createElement(List, { emails: [], hasMore: true, onLoadMore })),
    ));
    expect(loads).toBe(1);
    expect(document.body.textContent).not.toContain('No emails found');
});

// A load that failed for good, such as a folder deleted elsewhere, would otherwise be asked for again forever.
test('a list with no rows whose load failed asks for no more', async () => {
    let loads = 0;
    const onLoadMore = () => loads++;
    const error = new Error('Mailbox not found');
    ({ unmount } = await renderInDocument(
        createElement(AuthProvider, null, createElement(List, { emails: [], hasMore: true, onLoadMore, error })),
    ));
    expect(loads).toBe(0);
    expect(document.body.textContent).toContain('Could not load emails. Mailbox not found');
});

test('a list whose refetch failed keeps the rows it has', async () => {
    const error = new Error('Too many requests');
    ({ unmount } = await renderInDocument(createElement(AuthProvider, null, createElement(List, { error }))));
    expect(document.body.textContent).not.toContain('Could not load emails.');
    expect(document.body.textContent).toContain(EMAILS[0].subject);
});
