// The sidebar's unread counts come from the last mailbox list the server sent, so a refetch that fails, such as on a
// burst of 429s, keeps them, and only a list that never arrived shows the mailboxes without counts.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { MaildirMailbox } from '@workspace/lib/types/mail';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

// An item is a router link, and the compose button and storage bar read queries, which all need the app around them.
const realSidebar = { ...(await import('@workspace/ui/components/layout/sidebar')) };
const realHome = { ...(await import('@workspace/ui/components/home')) };
const realCompose = { ...(await import('../../../components/mail/email-compose-button')) };
const { createElement } = await import('react');
mock.module('@workspace/ui/components/layout/sidebar', () => ({
    ...realSidebar,
    SidebarItem: ({ label }: { label: string }) => createElement('a', null, label),
}));
mock.module('@workspace/ui/components/home', () => ({ ...realHome, StorageUsage: () => null }));
mock.module('../../../components/mail/email-compose-button', () => ({ EmailComposeButton: () => null }));
afterAll(() => {
    mock.module('@workspace/ui/components/layout/sidebar', () => realSidebar);
    mock.module('@workspace/ui/components/home', () => realHome);
    mock.module('../../../components/mail/email-compose-button', () => realCompose);
});

const { EmailSidebar } = await import('../../../components/mail/email-sidebar');

let unmount = async () => {};
afterEach(() => unmount());

const MAILBOXES: MaildirMailbox[] = [
    { path: 'INBOX', flags: ['\\HasNoChildren', '\\Inbox'], total: 5, unread: 3 },
    { path: 'Projects', flags: ['\\HasNoChildren'], total: 2, unread: 1 },
];

async function labels(props: Parameters<typeof EmailSidebar>[0]): Promise<(string | null)[]> {
    let container: HTMLElement;
    ({ container, unmount } = await renderInDocument(createElement(EmailSidebar, props)));
    return [...container.querySelectorAll('a')].map((a) => a.textContent);
}

test('a refetch that fails keeps the counts of the last list', async () => {
    expect(await labels({ mailboxes: MAILBOXES })).toEqual(expect.arrayContaining(['Inbox (3)', 'Projects (1)']));
});

test('a list that never arrived shows the mailboxes without counts', async () => {
    expect(await labels({ mailboxes: undefined })).toContain('Inbox');
});
