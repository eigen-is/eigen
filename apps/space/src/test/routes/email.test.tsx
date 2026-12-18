// Space's Mail page offers an away reply only to someone with a mailbox of their own, since the server answers no mail
// to a team. Someone who only reads a team's mailbox gets the page's other sections.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const session = { user: { id: 'u1'.padEnd(32, '0'), email: 'me@test.eigen.is', name: 'Me' } };
const settings = { data: {}, isError: false };
const accounts = { accounts: [], isPending: false, error: null, refetch: () => {} };
const save = { mutate: () => {}, mutateAsync: async () => ({}) };
let ownMailbox = true;
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realMail = { ...(await import('@workspace/lib/mail')) };
const realPublic = { ...(await import('@workspace/lib/public')) };
const realSpace = { ...(await import('@workspace/lib/space')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session }));
mock.module('@workspace/lib/mail', () => ({ ...realMail, useMailAccounts: () => accounts }));
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    useDemoMode: () => false,
    useHasMailAccount: () => true,
    useHasMailbox: () => ownMailbox,
}));
mock.module('@workspace/lib/space', () => ({
    ...realSpace,
    useSpaceSettings: () => settings,
    useUpdateSpaceSettings: () => save,
    useSaveAwayReply: () => save,
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/mail', () => realMail);
    mock.module('@workspace/lib/public', () => realPublic);
    mock.module('@workspace/lib/space', () => realSpace);
});

const { createElement } = await import('react');
const { createMemoryHistory, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { routeTree } = await import('../../routeTree.gen');

const auth = {
    isAuthenticated: true,
    isLoading: false,
    user: { ...session.user, emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
    login: async () => ({ success: true }),
    logout: async () => {},
};

let unmount = async () => {};
afterEach(() => unmount());

async function sections(): Promise<(string | null)[]> {
    const router = createRouter({
        routeTree,
        history: createMemoryHistory({ initialEntries: ['/email'] }),
        context: { auth },
    });
    await router.load();
    const rendered = await renderInDocument(createElement(RouterProvider, { router }));
    unmount = rendered.unmount;
    return [...rendered.container.querySelectorAll('h3')].map((heading) => heading.textContent);
}

test('the away reply shows only with a mailbox of your own', async () => {
    ownMailbox = true;
    const own = await sections();
    expect(own).toContain('Away reply');
    await unmount();

    ownMailbox = false;
    expect(await sections()).toEqual(own.filter((title) => title !== 'Away reply'));
});
