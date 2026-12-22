// A message's menu in the one menu order: the replies first, Delete last, alone and red. Download reads the message
// from the account on screen. Move to folder ends with New folder, which hands on the messages to move.
import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import type { MaildirMailbox } from '@workspace/lib/types/mail';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { clickRow, menuRows, openSubmenu } from '@workspace/ui/test/menu-rows';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { AuthProvider } = await import('@workspace/lib/auth');
const { MailAccountProvider } = await import('@workspace/lib/mail');
const { ContextMenuAnchor } = await import('@workspace/ui/components/context-menu');
const { EmailContextMenu } = await import('../../../components/mail/email-context-menu');

let unmount = async () => {};
afterEach(() => unmount());

const noop = () => {};

const onNewFolder = mock((_ids: string[]) => {});
const MAILBOXES: MaildirMailbox[] = [
    { path: 'INBOX', flags: ['\\HasNoChildren', '\\Inbox'], total: 0, unread: 0 },
    { path: 'Projects', flags: ['\\HasNoChildren'], total: 0, unread: 0 },
];

async function openMenu(messageIds: string[], hasUnread = false) {
    ({ unmount } = await renderInDocument(
        createElement(
            AuthProvider,
            null,
            createElement(MailAccountProvider, {
                account: { ownerId: 'team_sales', name: 'Sales', address: 'sales@example.com', aliases: [] },
                children: createElement(ContextMenuAnchor, {
                    contextMenu: { isOpen: true, position: { x: 0, y: 0 }, close: noop, restoreFocus: noop },
                    children: createElement(EmailContextMenu, {
                        messageIds,
                        isSingleSelect: messageIds.length === 1,
                        hasUnread,
                        mailboxes: MAILBOXES,
                        currentMailboxId: 'INBOX',
                        onReply: noop,
                        onReplyAll: noop,
                        onForward: noop,
                        onSetRead: noop,
                        onArchive: noop,
                        onReportSpam: noop,
                        onNotSpam: noop,
                        onDelete: noop,
                        onMoveToFolder: noop,
                        onNewFolder,
                        onClose: noop,
                        onPrint: noop,
                    }),
                }),
            }),
        ),
    ));
    return menuRows();
}

test('a message reads Reply | Mark as unread, Archive, Report spam, Move to folder | Download, Print | Delete', async () => {
    expect(await openMenu(['m1'])).toEqual([
        'Reply',
        'Reply all',
        'Forward',
        '—',
        'Mark as unread',
        'Archive',
        'Report spam',
        'Move to folder',
        '—',
        'Download',
        'Print',
        '—',
        'Delete',
    ]);
    expect(document.querySelector('[data-variant="destructive"]')?.textContent).toBe('Delete');
});

test('a selection drops the single-message rows', async () => {
    expect(await openMenu(['m1', 'm2'])).toEqual([
        'Mark as unread',
        'Archive 2 emails',
        'Report spam',
        'Move to folder',
        '—',
        'Delete 2 emails',
    ]);
});

test('a message or selection with unread mail offers Mark as read instead', async () => {
    const rows = await openMenu(['m1', 'm2'], true);
    expect(rows).toContain('Mark as read');
    expect(rows).not.toContain('Mark as unread');
});

test("Download reads the message from the account's mailbox", async () => {
    await openMenu(['m1']);
    const opened = spyOn(window, 'open').mockReturnValue(null);
    const download = [...document.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent === 'Download');
    await act(async () => void download?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(opened.mock.calls[0]?.[0]).toContain('/mail/team_sales/message/m1/');
});

test('Move to folder ends with New folder, which hands on the messages to move', async () => {
    await openMenu(['m1', 'm2']);
    await openSubmenu('Move to folder');
    const submenu = [...document.querySelectorAll('[role="menu"]')].at(-1);
    const rows = [...(submenu?.querySelectorAll('[role="menuitem"]') ?? [])].map((row) => row.textContent);
    expect(rows).toEqual(['Projects', 'New folder']);
    await clickRow('New folder');
    expect(onNewFolder.mock.calls).toEqual([[['m1', 'm2']]]);
});
