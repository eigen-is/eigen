// A forward's parts ride in history state until a saved draft holds them all. The first save can run while one
// still uploads, so its URL rewrite keeps them, and a reload before the next save attaches them again. An action on
// any number of emails is one request, and its undo one per mailbox they came from. A permanent delete closes its
// dialog once the server answered, even when it could not delete some of the emails, and stays open when the request
// failed as a whole. Report spam moves to Spam and Not spam to the inbox, and their undo moves the message back; our
// own Sent and Drafts are never reported. Deleting the open or cursored message can be undone at once, and a move the
// server fails leaves nothing to undo, while one it does in part leaves the undo of what moved. An undo pressed while
// its action is still on its way waits for that action's answer.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { QueryClient } from '@tanstack/react-query';
import type { NavigateOptions } from '@tanstack/react-router';
import type { MailAccount } from '@workspace/lib/mail';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { FileSubject } from '@workspace/lib/types/file-subject';
import type { EmailSummary } from '@workspace/lib/types/mail';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const realRouter = await import('@tanstack/react-router');
const realRoute = await import('../../../../routes/_auth.$ownerId.$mailbox');

const navigations: NavigateOptions[] = [];
const navigate = async (options: NavigateOptions) => {
    navigations.push(options);
};
// No entry here is a detail's own push, so a close replaces.
const router = { history: { location: { state: {} } } };
const params = { ownerId: 'u1', mailbox: 'INBOX' };
// The open message, which a test sets.
const search: { mailId?: string } = {};
mock.module('@tanstack/react-router', () => ({
    ...realRouter,
    useNavigate: () => navigate,
    useRouter: () => router,
    useLocation: () => ({ state: {} }),
    useMatch: () => ({ params, search: {} }),
}));
mock.module('../../../../routes/_auth.$ownerId.$mailbox', () => ({
    ...realRoute,
    Route: { fullPath: realRoute.Route.fullPath, useParams: () => params, useSearch: () => search },
}));

// A signed-in user, whose mail the actions change. Their account keeps the xn-- form of its mail domain.
const user = { id: 'u1', email: 'me@xn--mnchen-3ya.de' };
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => ({ user }) }));

// The rows the page shows: a message in the inbox, in Spam, in Trash, in Sent and in Drafts, one whose every move the
// server fails, one whose file it can't move, one whose archive the server holds until a test releases it, and three
// in Trash to delete for good.
const SHOWN: EmailSummary[] = [
    message('inbox1', 'INBOX'),
    message('junk1', 'Junk'),
    message('trash1', 'Trash'),
    message('sent1', 'Sent'),
    message('drafts1', 'Drafts'),
    message('broken1', 'INBOX'),
    message('stuck1', 'INBOX'),
    message('slow1', 'INBOX'),
    message('m1', 'Trash'),
    message('m2', 'Trash'),
    message('m3', 'Trash'),
];

// A letter to the user and two others, with each domain in the letters a mail's headers are read in.
const LETTER = {
    ...message('letter1', 'INBOX'),
    attachments: [],
    html: null,
    from: { value: [{ name: 'Zoe', address: 'zoe@münchen.de' }], text: '' },
    to: { value: [{ name: 'Me', address: 'Me@münchen.de' }], text: '' },
    cc: { value: [{ name: 'Bob', address: 'bob@example.org' }], text: '' },
};

// A letter to an alias of the team mailbox on screen, with the team's main address and a colleague on Cc.
const TO_PRESS = {
    ...message('press1', 'INBOX'),
    attachments: [],
    html: null,
    from: { value: [{ name: 'Carl', address: 'carl@example.org' }], text: '' },
    to: { value: [{ name: '', address: 'Press@test.eigen.is' }], text: '' },
    cc: {
        value: [
            { name: 'Desk', address: 'desk@test.eigen.is' },
            { name: 'Bob', address: 'bob@test.eigen.is' },
        ],
        text: '',
    },
};
const DESK = {
    ownerId: `team_${'de5c'.repeat(8)}`,
    name: 'Desk',
    address: 'desk@test.eigen.is',
    aliases: ['press@test.eigen.is', 'privacy@test.eigen.is'],
};
// A letter to one alias alone, and one to two of them.
const TO_PRESS_ALONE = {
    ...TO_PRESS,
    id: 'press2',
    cc: { value: [{ name: 'Bob', address: 'bob@test.eigen.is' }], text: '' },
};
const TO_TWO_ALIASES = {
    ...TO_PRESS,
    id: 'press3',
    cc: { value: [{ name: '', address: 'privacy@test.eigen.is' }], text: '' },
};

const TO_PRESS_IN_MUNICH = {
    ...TO_PRESS,
    id: 'press4',
    to: { value: [{ name: '', address: 'press@münchen.de' }], text: '' },
    cc: undefined,
};

// The server records each change's body. It fails a whole request that names broken1, answers stuck1 and m2 as
// failed, and has no other route: an action asks for no message first.
const changes: unknown[] = [];
let releaseSlow = () => {};
const realFetch = globalThis.fetch;
globalThis.fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/message/letter1')) return Response.json(LETTER);
        if (url.endsWith('/message/press1')) return Response.json(TO_PRESS);
        if (url.endsWith('/message/press2')) return Response.json(TO_PRESS_ALONE);
        if (url.endsWith('/message/press3')) return Response.json(TO_TWO_ALIASES);
        if (url.endsWith('/message/press4')) return Response.json(TO_PRESS_IN_MUNICH);
        const route = ['/message/move', '/message/delete', '/message/flags'].find((r) => url.endsWith(r));
        if (!route || init?.method === 'GET') throw new TypeError('A hook test has no network');
        const body: { ids: string[]; mailbox?: string } = JSON.parse(String(init?.body));
        changes.push(body);
        if (body.ids.includes('slow1') && body.mailbox === 'Archive') {
            await new Promise<void>((resolve) => {
                releaseSlow = resolve;
            });
        }
        if (body.ids.includes('broken1')) return new Response('Boom', { status: 500 });
        const failed = body.ids.filter((id) => id === 'stuck1' || id === 'm2').map((id) => ({ id, message: 'Stuck' }));
        return Response.json({ failed });
    },
    { preconnect: () => {} },
);

afterAll(() => {
    globalThis.fetch = realFetch;
    mock.module('@tanstack/react-router', () => realRouter);
    mock.module('../../../../routes/_auth.$ownerId.$mailbox', () => realRoute);
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { AuthProvider } = await import('@workspace/lib/auth');
const { MailAccountProvider } = await import('@workspace/lib/mail');
const { useQueryClient } = await import('@tanstack/react-query');
const { useMailActions } = await import('../../../../components/mail/hooks/use-mail-actions');
const { ConfirmDialog } = await import('@workspace/ui/components/confirm-dialog');

let unmount = async () => {};
afterEach(async () => {
    search.mailId = undefined;
    await unmount();
});

const part: FileSubject = {
    mail: { ownerId: 'u1', messageId: 'm1', index: 0 },
    part: { filename: 'menu.pdf', contentType: 'application/pdf', size: 10 },
    attachment: true,
};

// The query client the last render used, so a test can wait until its mutations have settled.
let client: QueryClient | undefined;

async function renderActions(account?: MailAccount) {
    navigations.length = 0;
    const seen: { actions?: ReturnType<typeof useMailActions> } = {};
    function Probe() {
        seen.actions = useMailActions(SHOWN);
        client = useQueryClient();
        return null;
    }
    const probe = account
        ? createElement(MailAccountProvider, { account, children: createElement(Probe) })
        : createElement(Probe);
    ({ unmount } = await renderInDocument(createElement(AuthProvider, null, probe)));
    if (!seen.actions) throw new Error('the actions never rendered');
    return seen.actions;
}

test("the first save's URL rewrite keeps the forwarded parts and the compose session", async () => {
    (await renderActions()).handleDraftIdAssigned('draft-1');

    const { state, search } = navigations[0] ?? {};
    expect(typeof search === 'function' ? search({}) : search).toEqual({ mailId: 'draft-1', mode: 'compose' });
    expect(state).toBe(true);
});

test('a saved draft that holds the forwarded parts drops them and keeps the compose session', async () => {
    (await renderActions()).handleForwardedPartsSaved();

    const { state, search } = navigations[0] ?? {};
    expect(search).toBe(true);
    if (typeof state !== 'function') throw new Error('the rewrite must update the history state, not replace it');
    const after = state({ __TSR_index: 0, forwardedParts: [part], composeSessionKey: 'session-1' });
    expect(after.forwardedParts).toBeUndefined();
    expect(after.composeSessionKey).toBe('session-1');
});

test('Reply all leaves you out in either spelling of your domain', async () => {
    const actions = await renderActions();
    await act(() => actions.handleReplyAllEmail('letter1'));

    const { state } = navigations[0] ?? {};
    if (typeof state !== 'function') throw new Error('the reply opened no composer');
    expect(state({ __TSR_index: 0 }).prefillDraft?.to?.value).toEqual([
        { name: 'Zoe', address: 'zoe@münchen.de' },
        { name: 'Bob', address: 'bob@example.org' },
    ]);
});

test("Reply all in a team mailbox leaves out the team's address and its aliases", async () => {
    const actions = await renderActions(DESK);
    await act(() => actions.handleReplyAllEmail('press1'));

    const { state } = navigations[0] ?? {};
    if (typeof state !== 'function') throw new Error('the reply opened no composer');
    expect(state({ __TSR_index: 0 }).prefillDraft?.to?.value).toEqual([
        { name: 'Carl', address: 'carl@example.org' },
        { name: 'Bob', address: 'bob@test.eigen.is' },
    ]);
});

test('Reply in a team mailbox answers the sender alone', async () => {
    const actions = await renderActions(DESK);
    await act(() => actions.handleReplyEmail('press1'));

    const { state } = navigations[0] ?? {};
    if (typeof state !== 'function') throw new Error('the reply opened no composer');
    expect(state({ __TSR_index: 0 }).prefillDraft?.to?.value).toEqual([{ name: 'Carl', address: 'carl@example.org' }]);
});

// The address the composer an action opened starts from.
function openedFrom(): string | undefined {
    const { state } = navigations[0] ?? {};
    if (typeof state !== 'function') throw new Error('the action opened no composer');
    return state({ __TSR_index: 0 }).prefillDraft?.from?.value[0]?.address;
}

test('Reply in a team mailbox starts from the alias the mail was sent to, in its stored spelling', async () => {
    const actions = await renderActions(DESK);
    await act(() => actions.handleReplyEmail('press2'));
    expect(openedFrom()).toBe('press@test.eigen.is');
});

// The alias is stored in its `xn--` form, and a message's addresses arrive in the letters people read.
test('Reply starts from an alias on a mail domain with letters beyond ASCII', async () => {
    const actions = await renderActions({ ...DESK, aliases: ['press@xn--mnchen-3ya.de'] });
    await act(() => actions.handleReplyEmail('press4'));
    expect(openedFrom()).toBe('press@xn--mnchen-3ya.de');
});

test.each([
    ['it', 'press1'],
    ['two aliases', 'press3'],
])('Reply all starts from the main address when the mail was also sent to %s', async (_also, id) => {
    const actions = await renderActions(DESK);
    await act(() => actions.handleReplyAllEmail(id));
    expect(openedFrom()).toBe('desk@test.eigen.is');
});

test('Forward names no From, so the composer starts on the main address, though the mail was sent to an alias', async () => {
    const actions = await renderActions(DESK);
    await act(() => actions.handleForwardEmail('press2'));
    expect(openedFrom()).toBeUndefined();
});

function message(id: string, mailbox: string): EmailSummary {
    return {
        id,
        subject: id,
        fromShort: 'Alice',
        fromAddress: 'alice@test.eigen.is',
        toShort: 'Bob',
        toAddress: 'bob@test.eigen.is',
        recipientsAll: 'bob@test.eigen.is',
        textShort: '',
        date: new Date('2026-09-15T10:00:00Z'),
        receivedAt: new Date('2026-09-15T10:00:00Z'),
        isRead: true,
        isFlagged: false,
        isDraft: false,
        isReplied: false,
        hasAttachments: false,
        mailbox,
        size: 100,
    };
}

// Confirms a permanent delete of the passed emails in the dialog, and answers how the dialog was asked to close.
async function confirmDelete(ids: string[]) {
    const onOpenChange = mock((_open: boolean) => {});
    function Route() {
        const actions = useMailActions(SHOWN);
        client = useQueryClient();
        return createElement(ConfirmDialog, {
            open: true,
            onOpenChange,
            title: 'Delete emails',
            description: 'Are you sure?',
            onConfirm: () => actions.confirmDeleteEmails(SHOWN.filter((e) => ids.includes(e.id))),
            confirmText: 'Delete',
        });
    }
    ({ unmount } = await renderInDocument(createElement(AuthProvider, null, createElement(Route))));
    const del = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === 'Delete');
    if (!del) throw new Error('no Delete button');
    changes.length = 0;

    // bun fails a test on an unhandled rejection, which is what a click leaves when the dialog rethrows its error.
    await act(async () => {
        del.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await waitUntil(() => client?.isMutating() === 0, 'the delete to settle');
    return onOpenChange.mock.calls;
}

test('a permanent delete is one request, and closes the dialog though the server could not delete one email', async () => {
    expect(await confirmDelete(['m1', 'm2', 'm3'])).toEqual([[false]]);
    expect(changes).toEqual([{ ids: ['m1', 'm2', 'm3'] }]);
});

test('a permanent delete closes the open message it deleted, and leaves open one it could not delete', async () => {
    search.mailId = 'm1';
    navigations.length = 0;
    await confirmDelete(['m1', 'm3']);
    expect(navigations).toHaveLength(1);

    await unmount();
    search.mailId = 'm2';
    navigations.length = 0;
    await confirmDelete(['m2', 'm3']);
    expect(navigations).toEqual([]);
});

test('a permanent delete the server fails as a whole keeps the dialog open for another try', async () => {
    expect(await confirmDelete(['broken1'])).toEqual([]);
});

// Runs an action and its undo, and returns the changes the server was sent.
async function changesOf(act1: (actions: ReturnType<typeof useMailActions>) => unknown) {
    const actions = await renderActions();
    changes.length = 0;
    const settle = async (run: () => unknown) => {
        await act(async () => {
            run();
        });
        await waitUntil(() => client?.isMutating() === 0, 'the changes to settle');
    };
    await settle(() => act1(actions));
    await settle(() => actions.undoLast());
    return changes;
}

test('Report spam on a selection moves to Junk, and its undo moves it back', async () => {
    expect(await changesOf((actions) => actions.handleReportSpamByIds(['inbox1']))).toEqual([
        { ids: ['inbox1'], mailbox: 'Junk' },
        { ids: ['inbox1'], mailbox: 'INBOX' },
    ]);
});

test('Report spam on the open message moves to Junk, and its undo moves it back', async () => {
    expect(await changesOf((actions) => actions.moveEmailByIdOnly('inbox1', 'spam'))).toEqual([
        { ids: ['inbox1'], mailbox: 'Junk' },
        { ids: ['inbox1'], mailbox: 'INBOX' },
    ]);
});

test('Not spam on a selection moves to the inbox, and its undo moves it back', async () => {
    expect(await changesOf((actions) => actions.handleNotSpamByIds(['junk1']))).toEqual([
        { ids: ['junk1'], mailbox: 'INBOX' },
        { ids: ['junk1'], mailbox: 'Junk' },
    ]);
});

test('Not spam on the open message moves to the inbox, and its undo moves it back', async () => {
    expect(await changesOf((actions) => actions.moveEmailByIdOnly('junk1', 'notSpam'))).toEqual([
        { ids: ['junk1'], mailbox: 'INBOX' },
        { ids: ['junk1'], mailbox: 'Junk' },
    ]);
});

test('Report spam on a selection leaves out a message already in Spam', async () => {
    expect(await changesOf((actions) => actions.handleReportSpamByIds(['junk1']))).toEqual([]);
});

test('Report spam on a selection leaves out our own mail in Sent and Drafts', async () => {
    expect(await changesOf((actions) => actions.handleReportSpamByIds(['sent1', 'drafts1']))).toEqual([]);
});

test('Report spam from Trash moves to Junk, and its undo moves it back to Trash', async () => {
    expect(await changesOf((actions) => actions.moveEmailByIdOnly('trash1', 'spam'))).toEqual([
        { ids: ['trash1'], mailbox: 'Junk' },
        { ids: ['trash1'], mailbox: 'Trash' },
    ]);
});

test('a Report spam the server fails leaves no undo, so undo sends nothing', async () => {
    expect(await changesOf((actions) => actions.moveEmailByIdOnly('broken1', 'spam'))).toEqual([
        { ids: ['broken1'], mailbox: 'Junk' },
    ]);
});

test('an archive of a selection from three mailboxes is one move, and its undo one move back to each', async () => {
    expect(await changesOf((actions) => actions.handleArchiveEmailsByIds(['inbox1', 'junk1', 'trash1']))).toEqual([
        { ids: ['inbox1', 'junk1', 'trash1'], mailbox: 'Archive' },
        { ids: ['inbox1'], mailbox: 'INBOX' },
        { ids: ['junk1'], mailbox: 'Junk' },
        { ids: ['trash1'], mailbox: 'Trash' },
    ]);
});

test('the undo of an archive the server did in part moves back only what moved', async () => {
    expect(await changesOf((actions) => actions.handleArchiveEmailsByIds(['inbox1', 'stuck1']))).toEqual([
        { ids: ['inbox1', 'stuck1'], mailbox: 'Archive' },
        { ids: ['inbox1'], mailbox: 'INBOX' },
    ]);
});

test('a delete moves to Trash, and its undo moves the message back', async () => {
    expect(await changesOf((actions) => actions.deleteEmailByIdOnly('inbox1'))).toEqual([
        { ids: ['inbox1'], mailbox: 'Trash' },
        { ids: ['inbox1'], mailbox: 'INBOX' },
    ]);
});

test('a delete the server fails leaves no undo, so undo sends nothing', async () => {
    expect(await changesOf((actions) => actions.deleteEmailByIdOnly('broken1'))).toEqual([
        { ids: ['broken1'], mailbox: 'Trash' },
    ]);
});

test('marking a selection unread is one request for the rows that change, and its undo marks them read', async () => {
    const rows = SHOWN.filter((e) => e.id === 'inbox1' || e.id === 'junk1');
    expect(await changesOf((actions) => actions.setReadByIds(rows, false))).toEqual([
        { ids: ['inbox1', 'junk1'], read: false },
        { ids: ['inbox1', 'junk1'], read: true },
    ]);
});

test('the folder picker sends a plain move, into Spam or out of it', async () => {
    expect(await changesOf((actions) => actions.handleMoveEmailsToFolderByIds(['inbox1'], 'Junk'))).toEqual([
        { ids: ['inbox1'], mailbox: 'Junk' },
    ]);
    expect(await changesOf((actions) => actions.handleMoveEmailsToFolderByIds(['junk1'], 'Trash'))).toEqual([
        { ids: ['junk1'], mailbox: 'Trash' },
    ]);
});

test('an undo pressed while its action is on its way reaches the server after it', async () => {
    const actions = await renderActions();
    changes.length = 0;
    await act(async () => {
        actions.handleArchiveEmailsByIds(['slow1']);
    });
    await waitUntil(() => changes.length > 0, 'the archive to be sent');
    await act(async () => {
        actions.undoLast();
        await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(changes).toEqual([{ ids: ['slow1'], mailbox: 'Archive' }]);

    releaseSlow();
    await waitUntil(() => changes.length === 2 && client?.isMutating() === 0, 'the undo to settle');
    expect(changes).toEqual([
        { ids: ['slow1'], mailbox: 'Archive' },
        { ids: ['slow1'], mailbox: 'INBOX' },
    ]);
});
