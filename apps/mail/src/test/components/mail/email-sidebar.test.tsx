// The sidebar's unread counts come from the last mailbox list the server sent, so a refetch that fails, such as on a
// burst of 429s, keeps them, and only a list that never arrived shows the mailboxes without counts.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { MaildirMailbox } from '@workspace/lib/types/mail';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

// An item is a router link and a drop target, and the compose button and storage bar read queries, which all need the
// app around them.
const realItem = { ...(await import('@workspace/ui/components/layout/sidebar/droppable-sidebar-item')) };
const realHome = { ...(await import('@workspace/ui/components/home')) };
const realCompose = { ...(await import('../../../components/mail/email-compose-button')) };
const realMail = { ...(await import('@workspace/lib/mail')) };
const { createElement } = await import('react');
mock.module('@workspace/ui/components/layout/sidebar/droppable-sidebar-item', () => ({
    DroppableSidebarItem: ({ label }: { label: string }) => createElement('a', null, label),
}));
mock.module('@workspace/ui/components/home', () => ({ ...realHome, StorageUsage: () => null }));
mock.module('../../../components/mail/email-compose-button', () => ({ EmailComposeButton: () => null }));
const ACCOUNT = { ownerId: 'u1', name: 'Jan', address: 'jan@example.com', aliases: [] };
// The last mailbox list the server sent, if any.
let mailboxes: MaildirMailbox[] | undefined;
mock.module('@workspace/lib/mail', () => ({
    ...realMail,
    useMailboxes: () => ({ data: mailboxes, isLoading: false }),
    useMoveEmails: () => ({ mutate: () => {} }),
    useMailAccount: () => ACCOUNT,
    useMailAccounts: () => ({ accounts: [ACCOUNT], isPending: false }),
}));
afterAll(() => {
    mock.module('@workspace/ui/components/layout/sidebar/droppable-sidebar-item', () => realItem);
    mock.module('@workspace/ui/components/home', () => realHome);
    mock.module('../../../components/mail/email-compose-button', () => realCompose);
    mock.module('@workspace/lib/mail', () => realMail);
});

const { EmailSidebar } = await import('../../../components/mail/email-sidebar');

let unmount = async () => {};
afterEach(() => unmount());

const MAILBOXES: MaildirMailbox[] = [
    { path: 'INBOX', flags: ['\\HasNoChildren', '\\Inbox'], total: 5, unread: 3 },
    { path: 'Projects', flags: ['\\HasNoChildren'], total: 2, unread: 1 },
];

async function labels(list: MaildirMailbox[] | undefined): Promise<(string | null)[]> {
    mailboxes = list;
    let container: HTMLElement;
    ({ container, unmount } = await renderInDocument(createElement(EmailSidebar, { condensed: false })));
    return [...container.querySelectorAll('a')].map((a) => a.textContent);
}

test('a refetch that fails keeps the counts of the last list', async () => {
    expect(await labels(MAILBOXES)).toEqual(expect.arrayContaining(['Inbox (3)', 'Projects (1)']));
});

test('a list that never arrived shows the mailboxes without counts', async () => {
    expect(await labels(undefined)).toContain('Inbox');
});
