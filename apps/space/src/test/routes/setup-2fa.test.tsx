// The page every app loads for an account that must set up 2FA first: the setup steps under the reason, and a way to
// sign out. Its codes step guards against leaving, so the way back loads only once that step is gone, and a way back
// that is no page of Eigen's own is the start page. The steps are stand-ins: fa2.test.tsx pins each one.
import { afterAll, afterEach, expect, mock, spyOn, test } from 'bun:test';
import { getSpaceAppUrl } from '@workspace/lib/api';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import type { TwoFactorSecret } from '../../components/space/fa2';

installHappyDom();

const { act, createElement } = await import('react');
const { createMemoryHistory, createRouter, isRedirect, RouterProvider } = await import('@tanstack/react-router');

const logout = mock(async () => {});
// Where the page went, and whether the codes were still on it by then.
const loads: { href: string; codesShown: boolean }[] = [];

const realAuth = { ...(await import('@workspace/lib/auth')) };
const realSteps = { ...(await import('../../components/space/fa2')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ user: null, isAuthenticated: false, logout }),
}));
const replace = spyOn(window.location, 'replace').mockImplementation((href) => {
    loads.push({ href: String(href), codesShown: document.body.textContent?.includes('code-1') ?? false });
});
const step = (label: string, onClick: () => void) => createElement('button', { type: 'button', onClick }, label);
mock.module('../../components/space/fa2', () => ({
    ...realSteps,
    TwoFactorPasswordStep: ({
        onEnabled,
        onSignOut,
    }: {
        onEnabled: (secret: TwoFactorSecret) => void;
        onSignOut: () => void;
    }) =>
        createElement(
            'div',
            null,
            step('Enable', () => onEnabled({ totpURI: 'otpauth://totp/x', backupCodes: ['code-1'] })),
            step('Sign out', onSignOut),
        ),
    TwoFactorQrStep: ({ onContinue }: { onContinue: () => void }) => step('Continue', onContinue),
    TwoFactorVerifyStep: ({ onVerified }: { onVerified: () => void }) => step('Verify', onVerified),
    TwoFactorCodesStep: ({ backupCodes, onSaved }: { backupCodes: readonly string[]; onSaved: () => void }) =>
        step(`Saved ${backupCodes.join(' ')}`, onSaved),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('../../components/space/fa2', () => realSteps);
    replace.mockRestore();
});

const { routeTree } = await import('../../routeTree.gen');
const { Route } = await import('../../routes/setup-2fa');

const INBOX = 'http://localhost:3000/mail/box/inbox';

let unmount = async () => {};
afterEach(async () => {
    await unmount();
    loads.length = 0;
    logout.mockClear();
});

async function openSetup(url: string) {
    const auth = {
        isAuthenticated: false,
        mustSetUpTwoFactor: true,
        isLoading: false,
        user: null,
        login: async () => ({ success: true }),
        logout,
    };
    const router = createRouter({
        routeTree,
        history: createMemoryHistory({ initialEntries: [url] }),
        context: { auth },
    });
    await router.load();
    unmount = (await renderInDocument(createElement(RouterProvider, { router }))).unmount;
    await waitUntil(() => document.body.textContent?.includes('Enable') ?? false, 'the setup to show');
    return router;
}

function press(label: string): Promise<void> {
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent === label);
    if (!button) throw new Error(`no ${label} button`);
    return act(async () => button.click());
}

async function walkThrough(): Promise<void> {
    for (const label of ['Enable', 'Continue', 'Verify', 'Saved code-1']) await press(label);
}

test('the setup says why, and saved codes load the way back once the codes are gone', async () => {
    await openSetup(`/setup-2fa?redirect=${encodeURIComponent(INBOX)}`);
    expect(document.body.textContent).toContain('Your organization requires two-factor authentication.');
    await press('Enable');
    // Later on it would end the session under the recovery codes.
    expect(document.body.textContent).not.toContain('Sign out');
    for (const label of ['Continue', 'Verify', 'Saved code-1']) await press(label);
    expect(loads).toEqual([{ href: INBOX, codesShown: false }]);
});

test.each([
    ['no way back', '/setup-2fa', getSpaceAppUrl()],
    ['a way back to another site', '/setup-2fa?redirect=https%3A%2F%2Fevil.example', '/'],
])('with %s it loads a start page', async (_name, url, href) => {
    await openSetup(url);
    await walkThrough();
    expect(loads).toEqual([{ href, codesShown: false }]);
});

test('signing out ends the session, and keeps the way back for the next sign-in', async () => {
    const router = await openSetup(`/setup-2fa?redirect=${encodeURIComponent(INBOX)}`);
    await press('Sign out');
    expect(logout).toHaveBeenCalledTimes(1);
    expect(router.state.location).toMatchObject({ pathname: '/login', search: { redirect: INBOX } });
});

test('the login route takes over for a visitor, and for who is signed in already', async () => {
    const { beforeLoad } = Route.options;
    if (!beforeLoad) throw new Error('no beforeLoad');
    // Only the fields this beforeLoad reads, which its full context type would not let a test pass alone.
    const opened = async (mustSetUpTwoFactor: boolean) =>
        Reflect.apply(beforeLoad, undefined, [
            { context: { auth: { mustSetUpTwoFactor } }, search: { redirect: INBOX } },
        ]);
    const sent = await opened(false).catch((error: unknown) => error);
    expect(isRedirect(sent) && sent.options).toMatchObject({ to: '/login', search: { redirect: INBOX } });
    expect(await opened(true)).toBeUndefined();
});
