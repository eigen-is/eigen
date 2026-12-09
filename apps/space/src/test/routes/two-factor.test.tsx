// Two-factor setup ends on the backup codes, shown once. The account's two-factor state turns on at the step before,
// and anything may read it again meanwhile, such as a reconnect that refreshes every query, so the page keeps the
// setup's steps until the user leaves it. Turning it off points to Signed-in devices, since browsers signed in before
// stay signed in. The steps themselves are stand-ins: fa2.test.tsx pins each one.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import type { TwoFactorSecret } from '../../components/space/fa2';

installHappyDom();

const { act, createElement, useSyncExternalStore } = await import('react');

const session = { user: { id: 'u1'.padEnd(32, '0'), email: 'me@test.eigen.is', name: 'Me' } };
const none = { data: undefined };
// The two-factor state as the server answers it, which a test flips the way a fresh read would.
let enabled = false;
const listeners = new Set<() => void>();
function serverSays(value: boolean): void {
    enabled = value;
    for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

const realAuth = { ...(await import('@workspace/lib/auth')) };
const realDrive = { ...(await import('@workspace/lib/drive')) };
const realCalendar = { ...(await import('@workspace/lib/calendar')) };
const realHome = { ...(await import('@workspace/lib/home')) };
const realSteps = { ...(await import('../../components/space/fa2')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => session,
    useAppPasswords: () => none,
    useHasPassword: () => ({ data: true }),
    useTwoFactorEnabled: () => ({ data: useSyncExternalStore(subscribe, () => enabled), isPending: false }),
}));
mock.module('@workspace/lib/drive', () => ({ ...realDrive, useMounts: () => none }));
mock.module('@workspace/lib/calendar', () => ({ ...realCalendar, useCalendars: () => none }));
mock.module('@workspace/lib/home', () => ({ ...realHome, useMyTeams: () => none }));
const step = (label: string, onClick: () => void) => createElement('button', { type: 'button', onClick }, label);
mock.module('../../components/space/fa2', () => ({
    ...realSteps,
    TwoFactorPasswordStep: ({ onEnabled }: { onEnabled: (secret: TwoFactorSecret) => void }) =>
        step('Enable', () => onEnabled({ totpURI: 'otpauth://totp/x', backupCodes: ['code-1', 'code-2'] })),
    TwoFactorQrStep: ({ onContinue }: { onContinue: () => void }) => step('Continue', onContinue),
    TwoFactorVerifyStep: ({ onVerified }: { onVerified: () => void }) => step('Verify', onVerified),
    TwoFactorCodesStep: ({ backupCodes }: { backupCodes: readonly string[] }) =>
        createElement('p', null, backupCodes.join(' ')),
    TwoFactorDisable: ({ onDisabled }: { onDisabled: () => void }) => step('Turn off', onDisabled),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('@workspace/lib/calendar', () => realCalendar);
    mock.module('@workspace/lib/home', () => realHome);
    mock.module('../../components/space/fa2', () => realSteps);
});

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

function press(label: string): Promise<void> {
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent === label);
    if (!button) throw new Error(`no ${label} button`);
    return act(async () => button.click());
}

test('the backup codes stay when the two-factor state reads on during setup', async () => {
    serverSays(false);
    const router = createRouter({
        routeTree,
        history: createMemoryHistory({ initialEntries: ['/security/2fa'] }),
        context: { auth },
    });
    await router.load();
    const rendered = await renderInDocument(createElement(RouterProvider, { router }));
    unmount = rendered.unmount;
    await waitUntil(() => document.body.textContent?.includes('Enable') ?? false, 'the setup to show');

    await press('Enable');
    await press('Continue');
    await press('Verify');
    await act(async () => serverSays(true));

    expect(document.body.textContent).toContain('code-1 code-2');
    expect(document.body.textContent).not.toContain('Turn off');
});

test('a visit once two-factor is on shows the way to turn it off', async () => {
    serverSays(true);
    const router = createRouter({
        routeTree,
        history: createMemoryHistory({ initialEntries: ['/security/2fa'] }),
        context: { auth },
    });
    await router.load();
    const rendered = await renderInDocument(createElement(RouterProvider, { router }));
    unmount = rendered.unmount;
    await waitUntil(() => document.body.textContent?.includes('Turn off') ?? false, 'the enabled state to show');
});

test('turning it off points to Signed-in devices', async () => {
    serverSays(true);
    const router = createRouter({
        routeTree,
        history: createMemoryHistory({ initialEntries: ['/security/2fa'] }),
        context: { auth },
    });
    await router.load();
    const rendered = await renderInDocument(createElement(RouterProvider, { router }));
    unmount = rendered.unmount;
    await waitUntil(() => document.body.textContent?.includes('Turn off') ?? false, 'the enabled state to show');
    expect(document.body.textContent).not.toContain('sign out your other devices');

    await press('Turn off');
    await act(async () => serverSays(false));

    expect(document.body.textContent).toContain(
        'To end sessions that may already be signed in, sign out your other devices.',
    );
});
