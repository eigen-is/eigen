// Two-factor setup ends on the recovery codes, shown once. The account's two-factor state turns on at the step before,
// and anything may read it again meanwhile, such as a reconnect that refreshes every query, so the page keeps the
// setup's steps until the user leaves it, which the saved button does without the question that guards them. The steps
// themselves are stand-ins: fa2.test.tsx pins each one. A state that fails to load says so, and offers no setup.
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
let enabled: boolean | undefined = false;
const listeners = new Set<() => void>();
function serverSays(value: boolean | undefined): void {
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
    useTwoFactorEnabled: () => {
        const data = useSyncExternalStore(subscribe, () => enabled);
        return { data, isPending: false, error: data === undefined ? new Error('Server error (500)') : null };
    },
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
    TwoFactorCodesStep: ({ backupCodes, onSaved }: { backupCodes: readonly string[]; onSaved: () => void }) =>
        createElement(
            'p',
            null,
            backupCodes.join(' '),
            step('Saved', onSaved),
            createElement(LeaveGuard, { active: true }),
        ),
    TwoFactorDisable: () => createElement('p', null, 'Turn off'),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('@workspace/lib/calendar', () => realCalendar);
    mock.module('@workspace/lib/home', () => realHome);
    mock.module('../../components/space/fa2', () => realSteps);
});

const { createMemoryHistory, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { LeaveGuard } = await import('@workspace/ui/components/layout/app');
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

async function open() {
    const router = createRouter({
        routeTree,
        history: createMemoryHistory({ initialEntries: ['/security/2fa'] }),
        context: { auth },
    });
    await router.load();
    const rendered = await renderInDocument(createElement(RouterProvider, { router }));
    unmount = rendered.unmount;
    return router;
}

test('the recovery codes stay when the two-factor state reads on during setup', async () => {
    serverSays(false);
    const router = await open();
    await waitUntil(() => document.body.textContent?.includes('Enable') ?? false, 'the setup to show');

    await press('Enable');
    await press('Continue');
    await press('Verify');
    await act(async () => serverSays(true));

    expect(document.body.textContent).toContain('code-1 code-2');
    expect(document.body.textContent).not.toContain('Turn off');

    await press('Saved');
    expect(router.state.location.pathname).toBe('/');
});

test('a visit once two-factor is on shows the way to turn it off', async () => {
    serverSays(true);
    await open();
    await waitUntil(() => document.body.textContent?.includes('Turn off') ?? false, 'the enabled state to show');
});

test('a two-factor state that fails to load says so, and does not offer to turn it on', async () => {
    serverSays(undefined);
    await open();
    expect(document.body.textContent).toContain('Could not load your two-factor authentication. Server error (500)');
    expect(document.body.textContent).not.toContain('Enable');
});
