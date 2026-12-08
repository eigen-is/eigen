// The one read of the server's hosted-mail flag, and the one answer to whether the signed-in user has a mailbox
// here. Every Mail entry point hangs off them, so what they report before the config lands — on — is pinned here.
import { afterAll, describe, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';

installHappyDom();

const session: { user: { id: string; email: string } | null } = { user: null };
const realAuthContextModule = { ...(await import('../../../../core/auth/auth-context')) };
mock.module('../../../../core/auth/auth-context', () => ({ ...realAuthContextModule, useAuth: () => session }));
afterAll(() => {
    mock.module('../../../../core/auth/auth-context', () => realAuthContextModule);
});

const { publicKeys } = await import('../../../../core/public/hooks/keys');
const { useEnabledApps, useHasMailbox, useHomeDataLabel, useMailEnabled } = await import(
    '../../../../core/public/hooks/use-public'
);

const MAIL_DOMAIN = 'example.org';
const member = { id: 'member-1', email: `jan@${MAIL_DOMAIN}` };
const ssoMember = { id: 'sso-1', email: 'jan@acme.com' };

function configured(mailEnabled: boolean): QueryClient {
    const queryClient = new QueryClient();
    queryClient.setQueryData(publicKeys.config, { mailEnabled, mailDomain: MAIL_DOMAIN });
    return queryClient;
}

describe('useMailEnabled', () => {
    test('reports mail on until the server config lands', async () => {
        const { latest, unmount } = await renderHook(() => useMailEnabled(), new QueryClient());
        expect(latest).toBe(true);
        await unmount();
    });

    test('follows the mailEnabled flag the server reports', async () => {
        for (const mailEnabled of [true, false]) {
            const { latest, unmount } = await renderHook(() => useMailEnabled(), configured(mailEnabled));
            expect(latest).toBe(mailEnabled);
            await unmount();
        }
    });
});

describe('useHasMailbox', () => {
    test('reports a mailbox until the server config lands', async () => {
        session.user = ssoMember;
        const { latest, unmount } = await renderHook(() => useHasMailbox(), new QueryClient());
        expect(latest).toBe(true);
        await unmount();
    });

    test('is true only for an address on the mail domain of a server that hosts mail', async () => {
        for (const [user, mailEnabled, hasMailbox] of [
            [member, true, true],
            [{ ...member, email: `Jan@${MAIL_DOMAIN.toUpperCase()}` }, true, true],
            [ssoMember, true, false],
            [member, false, false],
        ] as const) {
            session.user = user;
            const { latest, unmount } = await renderHook(() => useHasMailbox(), configured(mailEnabled));
            expect(latest).toBe(hasMailbox);
            await unmount();
        }
    });

    test('with nobody signed in, follows the server', async () => {
        session.user = null;
        for (const mailEnabled of [true, false]) {
            const { latest, unmount } = await renderHook(() => useHasMailbox(), configured(mailEnabled));
            expect(latest).toBe(mailEnabled);
            await unmount();
        }
    });
});

describe('useHomeDataLabel', () => {
    test('names Mail only on a server that hosts it', async () => {
        session.user = member;
        for (const [mailEnabled, label] of [
            [true, 'Mail, Contacts & Calendar'],
            [false, 'Contacts & Calendar'],
        ] as const) {
            const { latest, unmount } = await renderHook(() => useHomeDataLabel(), configured(mailEnabled));
            expect(latest).toBe(label);
            await unmount();
        }
    });
});

describe('useEnabledApps', () => {
    test('offers Mail only to a user with a mailbox here', async () => {
        for (const [user, mailEnabled, offered] of [
            [member, true, true],
            [member, false, false],
            [ssoMember, true, false],
        ] as const) {
            session.user = user;
            const { latest, unmount } = await renderHook(() => useEnabledApps(), configured(mailEnabled));
            const names = latest.map((app) => app.name);
            expect(names.includes('Mail')).toBe(offered);
            expect(names).toContain('Drive');
            await unmount();
        }
    });
});
