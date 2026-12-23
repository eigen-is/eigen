// Who gets which page of Meet: a guest account opens a call page and never the start page, which sends it to Drive, and
// on a server without calls both pages say that calls are off.

import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import type { AuthContextType, AuthUser } from '@workspace/lib/types/auth';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import { installCallDoubles, questions } from '../call-doubles';

const previousUrl = process.env.VITE_APP_DRIVE_URL;
process.env.VITE_APP_DRIVE_URL = 'http://localhost:3000/drive';
installHappyDom();
await installCallDoubles();

const since = new Date('2026-10-01T00:00:00Z');
const auth: AuthContextType & { user: AuthUser } = {
    user: {
        id: 'anna',
        name: 'Anna',
        email: 'anna@test.eigen.is',
        emailVerified: true,
        createdAt: since,
        updatedAt: since,
    },
    isAuthenticated: true,
    isLoading: false,
    login: async () => ({ success: true }),
    logout: async () => {},
};
let callsEnabled: boolean | undefined;
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => auth,
    useIsGuest: () => auth.user.role === 'guest',
    useMyReference: () => undefined,
}));
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePublicConfig: () => ({ data: callsEnabled === undefined ? undefined : { callsEnabled } }),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/public', () => realPublic);
    if (previousUrl === undefined) delete process.env.VITE_APP_DRIVE_URL;
    else process.env.VITE_APP_DRIVE_URL = previousUrl;
});

const { createMemoryHistory, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { routeTree } = await import('../../routeTree.gen');

async function open(url: string, calls: boolean | undefined, role?: 'guest') {
    callsEnabled = calls;
    auth.user = { ...auth.user, role };
    const router = createRouter({
        routeTree,
        history: createMemoryHistory({ initialEntries: [url] }),
        context: { auth },
    });
    await router.load();
    await renderInDocument(<RouterProvider router={router} />);
}
const text = () => document.body.textContent ?? '';
const OFF = 'Calls are turned off on this server';
const CALL = '/anna/weekly';
const sentTo: string[] = [];
beforeEach(() => {
    sentTo.length = 0;
    Object.defineProperty(window.location, 'href', {
        configurable: true,
        get: () => 'http://localhost:3000/meet',
        set: (url: string) => void sentTo.push(url),
    });
});
afterEach(() => {
    Reflect.deleteProperty(window.location, 'href');
});

test('a guest account opens a call page, and the start page sends it to Drive', async () => {
    await open(CALL, true, 'guest');
    expect(text()).toContain('Ready to join?');
    expect(sentTo).toEqual([]);
    await open('/', true, 'guest');
    expect(sentTo).toEqual(['http://localhost:3000/drive']);
});

test.each([['/'], [CALL]])('without calls %s says that they are off, and asks for no call', async (url) => {
    await open(url, false);
    expect(text()).toContain(OFF);
    expect(questions).toEqual([]);
});

test('until the config is in, nothing says that calls are off', async () => {
    await open(CALL, undefined);
    expect(text()).not.toContain(OFF);
    expect(text()).toContain('Ready to join?');
});
