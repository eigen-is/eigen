// The Admin app is for admins, and an admin always signs in with a password, so its login page offers no SSO even on a
// server that has it. Every other app's does.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { DEFAULT_APPEARANCE } from '@workspace/lib/constants/appearance';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realAdmin = { ...(await import('@workspace/lib/admin')) };
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => ({ user: null, isAuthenticated: false }) }));
mock.module('@workspace/lib/admin', () => ({
    ...realAdmin,
    useSetupStatus: () => ({ data: { setupRequired: false }, isLoading: false, error: null }),
}));
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePublicConfig: () => ({
        data: {
            mailDomain: 'tuimel.example',
            demoMode: false,
            ssoDomains: ['acme.example'],
            appearance: DEFAULT_APPEARANCE,
        },
        isPending: false,
    }),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/admin', () => realAdmin);
    mock.module('@workspace/lib/public', () => realPublic);
});

const { createElement } = await import('react');
const { createMemoryHistory, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { routeTree } = await import('../../routeTree.gen');

const auth = {
    isAuthenticated: false,
    isLoading: false,
    user: null,
    login: async () => ({ success: true }),
    logout: async () => {},
};

let unmount = async () => {};
afterEach(() => unmount());

test('the login page has the password form and no SSO button', async () => {
    const router = createRouter({
        routeTree,
        history: createMemoryHistory({ initialEntries: ['/login'] }),
        context: { auth },
    });
    await router.load();
    const rendered = await renderInDocument(createElement(RouterProvider, { router }));
    unmount = rendered.unmount;
    const buttons = [...document.querySelectorAll('button')].map((button) => button.textContent);
    expect(buttons).toContain('Sign in');
    expect(buttons).not.toContain('Sign in with SSO');
});
