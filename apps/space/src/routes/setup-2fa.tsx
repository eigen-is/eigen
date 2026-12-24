// Where every app sends an account that must set up 2FA before this server lets it in: the setup steps, or signing
// out. Once the recovery codes are saved, the page that sent the person here loads again. Anyone else has nothing
// to set up: the login route signs a visitor in, and sends on who is signed in already.

import { createFileRoute, redirect } from '@tanstack/react-router';
import { getSpaceAppUrl, readRedirect } from '@workspace/lib/api';
import { useAuth } from '@workspace/lib/auth';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@workspace/ui/components/card';
import { useEffect, useState } from 'react';
import { TwoFactorPasswordStep } from '../components/space/fa2';
import { TwoFactorSetup } from '../components/space/two-factor-setup';

export const Route = createFileRoute('/setup-2fa')({
    component: SetupFa2Route,
    // The param gets a value even when it is none, as the router keeps the raw one of a param this leaves out.
    validateSearch: ({ redirect: target }: Record<string, unknown>): { redirect?: string } => ({
        redirect: readRedirect(target),
    }),
    beforeLoad: ({ context, search }) => {
        if (!context.auth.mustSetUpTwoFactor) throw redirect({ to: '/login', search });
    },
});

function SetupFa2Route() {
    const { redirect: back } = Route.useSearch();
    const navigate = Route.useNavigate();
    const { logout } = useAuth();
    const [saved, setSaved] = useState(false);

    // After the codes step is gone, so its guard doesn't ask about a page load the person chose. It replaces the page,
    // since Back would find nothing left to set up.
    useEffect(() => {
        if (saved) window.location.replace(back || getSpaceAppUrl());
    }, [saved, back]);

    const signOut = async () => {
        await logout();
        await navigate({ to: '/login', search: { redirect: back } });
    };

    if (saved) return null;
    return (
        <div className="flex w-full min-h-[calc(100vh-64px)] items-center justify-center overflow-y-auto py-8">
            <Card className="w-full max-w-md">
                <CardHeader className="text-center">
                    <CardTitle className="eigen-heading">Set up two-factor authentication</CardTitle>
                    <CardDescription>
                        Your organization requires two-factor authentication. Set it up to continue.
                    </CardDescription>
                </CardHeader>
                {/* The steps are a settings page's sections, whose thick lines have no place in a card. */}
                <CardContent className="[&_section]:border-t-0 [&_section]:pt-0">
                    <TwoFactorSetup
                        start={(onEnabled) => <TwoFactorPasswordStep onEnabled={onEnabled} onSignOut={signOut} />}
                        onSaved={() => setSaved(true)}
                    />
                </CardContent>
            </Card>
        </div>
    );
}
