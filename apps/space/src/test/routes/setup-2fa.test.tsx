// The page a password sign-in lands on when this server requires 2FA: the setup steps under the reason, and a way to
// sign out. Its codes step guards against leaving, so the way back loads only once that step is gone. The steps
// themselves are stand-ins: fa2.test.tsx pins each one.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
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
    useAuth: () => ({ user: null, isAuthenticated: false, mustSetUpTwoFactor: true, logout }),
    loadIntoSession: async (href: string) => {
        loads.push({ href, codesShown: document.body.textContent?.includes('code-1') ?? false });
    },
}));
const step = (label: string, onClick: () => void) => createElement('button', { type: 'button', onClick }, label);
mock.module('../../components/space/fa2', () => ({
    ...realSteps,
    TwoFactorPasswordStep: ({ onEnabled }: { onEnabled: (secret: TwoFactorSecret) => void }) =>
        step('Enable', () => onEnabled({ totpURI: 'otpauth://totp/x', backupCodes: ['code-1'] })),
    TwoFactorQrStep: ({ onContinue }: { onContinue: () => void }) => step('Continue', onContinue),
    TwoFactorVerifyStep: ({ onVerified }: { onVerified: () => void }) => step('Verify', onVerified),
    TwoFactorCodesStep: ({ backupCodes, onSaved }: { backupCodes: readonly string[]; onSaved: () => void }) =>
        step(`Saved ${backupCodes.join(' ')}`, onSaved),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('../../components/space/fa2', () => realSteps);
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
    // From here on "sign out" would end the session under the recovery codes.
    expect(document.body.textContent).not.toContain('sign out');
    for (const label of ['Continue', 'Verify', 'Saved code-1']) await press(label);
    expect(loads).toEqual([{ href: INBOX, codesShown: false }]);
});

test("with no way back it loads Space's start page", async () => {
    await openSetup('/setup-2fa');
    await walkThrough();
    expect(loads).toEqual([{ href: getSpaceAppUrl(), codesShown: false }]);
});

test('signing out ends the session', async () => {
    await openSetup('/setup-2fa');
    await press('sign out');
    expect(logout).toHaveBeenCalledTimes(1);
});

const guard = async (auth: { isAuthenticated: boolean; mustSetUpTwoFactor?: boolean }, redirect?: string) => {
    const { beforeLoad } = Route.options;
    if (!beforeLoad) throw new Error('no beforeLoad');
    // Only the two fields this beforeLoad reads, which its full context type would not let a test pass alone.
    const opened = async () => Reflect.apply(beforeLoad, undefined, [{ context: { auth }, search: { redirect } }]);
    const caught = await opened().catch((error: unknown) => error);
    return isRedirect(caught) ? caught.options : caught;
};

test('a visitor signs in first, and an account with nothing to set up goes back', async () => {
    expect(await guard({ isAuthenticated: false }, INBOX)).toMatchObject({ to: '/login', search: { redirect: INBOX } });
    expect(await guard({ isAuthenticated: true }, INBOX)).toMatchObject({ href: INBOX });
    expect(await guard({ isAuthenticated: true })).toMatchObject({ to: '/' });
    expect(await guard({ isAuthenticated: false, mustSetUpTwoFactor: true })).toBeUndefined();
});
