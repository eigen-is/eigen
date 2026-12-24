// The sidebar's unread counts come from the last mailbox list the server sent, so a refetch that fails, such as on a
// burst of 429s, keeps them, and a list that has yet to arrive, or never did, shows the mailboxes without counts. The
// Folders section always shows, with a + to make one, and says so when the list failed to arrive; a custom folder has a
// pencil to edit it and takes dropped mail, and a folder whose delete runs is hidden.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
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
// Each row's drop, by its label, so a test can drop mail on it.
const drops = new Map<string, (data: { type: string; ids: string[] }) => void>();
mock.module('@workspace/ui/components/layout/sidebar/droppable-sidebar-item', () => ({
    DroppableSidebarItem: ({
        label,
        onDrop,
    }: {
        label: string;
        onDrop: (data: { type: string; ids: string[] }) => void;
    }) => {
        drops.set(label, onDrop);
        return createElement('a', null, label);
    },
}));
mock.module('@workspace/ui/components/home', () => ({ ...realHome, StorageUsage: () => null }));
mock.module('../../../components/mail/email-compose-button', () => ({ EmailComposeButton: () => null }));
const ACCOUNT = { ownerId: 'u1', name: 'Jan', address: 'jan@example.com', aliases: [] };
// The last mailbox list the server sent, if any.
let mailboxes: MaildirMailbox[] | undefined;
let listError: Error | null = null;
let listLoads = false;
let beingDeleted: ReadonlySet<string> = new Set();
const moves: { ids: string[]; mailbox: string }[] = [];
const idle = { mutate: () => {}, mutateAsync: async () => {}, error: null, reset: () => {} };
mock.module('@workspace/lib/mail', () => ({
    ...realMail,
    useMailboxes: () => ({ data: mailboxes, isLoading: listLoads, error: listError }),
    useMailboxesBeingDeleted: () => beingDeleted,
    useCreateMailbox: () => idle,
    useRenameMailbox: () => idle,
    useDeleteMailbox: () => idle,
    useMoveEmails: () => ({ mutate: (move: { ids: string[]; mailbox: string }) => moves.push(move) }),
    useMailAccount: () => ACCOUNT,
    useMailAccounts: () => ({ accounts: [ACCOUNT], isPending: false }),
}));
afterAll(() => {
    mock.module('@workspace/ui/components/layout/sidebar/droppable-sidebar-item', () => realItem);
    mock.module('@workspace/ui/components/home', () => realHome);
    mock.module('../../../components/mail/email-compose-button', () => realCompose);
    mock.module('@workspace/lib/mail', () => realMail);
});

const { act } = await import('react');
const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { EmailSidebar } = await import('../../../components/mail/email-sidebar');

let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    beingDeleted = new Set();
    listError = null;
    listLoads = false;
    moves.length = 0;
});

const MAILBOXES: MaildirMailbox[] = [
    { path: 'INBOX', flags: ['\\HasNoChildren', '\\Inbox'], total: 5, unread: 3 },
    { path: 'Projects', flags: ['\\HasNoChildren'], total: 2, unread: 1 },
];

async function labels(list: MaildirMailbox[] | undefined): Promise<(string | null)[]> {
    mailboxes = list;
    let container: HTMLElement;
    // In a router, which the folder dialog asks for the folder on screen.
    const router = createRouter({
        routeTree: createRootRoute({ component: () => createElement(EmailSidebar, { condensed: false }) }),
        history: createMemoryHistory(),
    });
    await router.load();
    ({ container, unmount } = await renderInDocument(createElement(RouterProvider, { router })));
    return [...container.querySelectorAll('a')].map((a) => a.textContent);
}

test('a refetch that fails keeps the counts of the last list', async () => {
    expect(await labels(MAILBOXES)).toEqual(expect.arrayContaining(['Inbox (3)', 'Projects (1)']));
});

test('a list that never arrived shows the mailboxes without counts', async () => {
    expect(await labels(undefined)).toContain('Inbox');
});

test('the standard folders stand while the list loads, and only the folders wait', async () => {
    listLoads = true;
    expect(await labels(undefined)).toEqual(['Inbox', 'Drafts', 'Sent', 'Spam', 'Trash', 'Archive']);
    expect(document.querySelectorAll('[aria-label="Loading"]').length).toBe(1);
});

test('a list that failed to arrive says so under Folders, and a failed refetch keeps the folders', async () => {
    listError = new Error('Too many requests');
    await labels(undefined);
    expect(document.body.textContent).toContain('An error occurred while loading folders.');
    await unmount();
    expect(await labels(MAILBOXES)).toContain('Projects (1)');
    expect(document.body.textContent).not.toContain('An error occurred while loading folders.');
});

const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const dialogTitle = () => document.querySelector('[role="dialog"] h2')?.textContent;

test('the Folders heading shows with its + when there are no folders yet, and the + opens New folder', async () => {
    await labels([MAILBOXES[0]]);
    expect(document.body.textContent).toContain('Folders');
    await act(async () => button('Add new folder')?.click());
    expect(dialogTitle()).toBe('New folder');
});

test('a custom folder has a pencil that names and edits it, and the standard folders have none', async () => {
    await labels(MAILBOXES);
    const pencils = document.querySelectorAll('button[aria-label^="Edit folder"]');
    expect(pencils.length).toBe(1);
    await act(async () => button('Edit folder Projects')?.click());
    expect(dialogTitle()).toBe('Edit folder');
});

test('a custom folder takes dropped mail as a move into it', async () => {
    await labels(MAILBOXES);
    drops.get('Projects (1)')?.({ type: 'email', ids: ['m1'] });
    expect(moves).toEqual([{ ids: ['m1'], mailbox: 'Projects' }]);
});

test('a folder whose delete runs is hidden, with its subfolders', async () => {
    beingDeleted = new Set(['Projects']);
    const shown = await labels([
        ...MAILBOXES,
        { path: 'Projects.Acme', flags: ['\\HasNoChildren'], total: 0, unread: 0 },
        { path: 'ProjectsOld', flags: ['\\HasNoChildren'], total: 0, unread: 0 },
    ]);
    expect(shown).toEqual(expect.arrayContaining(['Inbox (3)', 'ProjectsOld']));
    expect(shown).not.toContain('Projects (1)');
    expect(shown).not.toContain('Projects/Acme');
});
