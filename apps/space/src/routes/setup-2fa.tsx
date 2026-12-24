// Where a password sign-in lands when this server requires 2FA and the account has none: the setup steps, or signing
// out. Once the recovery codes are saved the person goes on to the page that sent them to sign in. Anyone signed in
// goes there at once, and a visitor signs in first.

import { createFileRoute, redirect, useNavigate, useRouter } from '@tanstack/react-router';
import { getSpaceAppUrl, readRedirect } from '@workspace/lib/api';
import { loadIntoSession, useAuth } from '@workspace/lib/auth';
import { Button } from '@workspace/ui/components/button';
import { SettingsPage } from '@workspace/ui/components/layout/app';
import { useEffect, useState } from 'react';
import { TwoFactorSetup } from '../components/space/two-factor-setup';

export const Route = createFileRoute('/setup-2fa')({
    component: SetupFa2Route,
    // The param gets a value even when it is none, as the router keeps the raw one of a param this leaves out.
    validateSearch: ({ redirect: target }: Record<string, unknown>): { redirect?: string } => ({
        redirect: readRedirect(target),
    }),
    beforeLoad: ({ context, search }) => {
        if (context.auth.mustSetUpTwoFactor) return;
        if (!context.auth.isAuthenticated) throw redirect({ to: '/login', search: { redirect: search.redirect } });
        const target = search.redirect || '/';
        throw URL.canParse(target) ? redirect({ href: target }) : redirect({ to: target });
    },
});

function SetupFa2Route() {
    const { redirect: back } = Route.useSearch();
    const { logout } = useAuth();
    const navigate = useNavigate();
    const router = useRouter();
    const [started, setStarted] = useState(false);
    const [saved, setSaved] = useState(false);

    // After the codes step is gone, so its guard doesn't ask about a page load the person chose.
    useEffect(() => {
        if (saved) void loadIntoSession(back || getSpaceAppUrl());
    }, [saved, back]);

    const signOut = async () => {
        await logout();
        await router.invalidate();
        await navigate({ to: '/login', search: { redirect: back } });
    };

    if (saved) return null;
    return (
        <SettingsPage title="Set up two-factor authentication">
            {!started && (
                <p className="mb-6">
                    Your organization requires two-factor authentication. Set it up to continue, or{' '}
                    <Button variant="link" className="h-auto p-0 text-base text-link" onClick={signOut}>
                        sign out
                    </Button>
                    .
                </p>
            )}
            <TwoFactorSetup onStart={() => setStarted(true)} onSaved={() => setSaved(true)} />
        </SettingsPage>
    );
}
