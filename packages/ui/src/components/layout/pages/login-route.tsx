// The /login route every app builds from createLoginRouteOptions: it sends a visitor who already has a session on to
// the page that asked for sign-in, or the start page when that is no page of Eigen's own, and shows everyone else
// LoginPage. A person this server requires to set up 2FA goes to Space's setup first. A guest's address, such as one
// from a share invite, comes along in the search, as its own param or inside the redirect URL, and opens the Guest tab.
// An SSO sign-in started here comes back here, failed or not. An app only admins use, such as Admin, shows only the
// password form, since an admin always signs in with a password.

import { redirect, useSearch } from '@tanstack/react-router';
import { getSpaceSetup2faUrl, safeRedirect } from '@workspace/lib/api';
import { cleanAddress } from '@workspace/lib/validation';
import { z } from 'zod';
import { LoginPage } from './login-page';

function LoginRoute({ adminsOnly }: { adminsOnly: boolean }) {
    const search = useSearch({ strict: false });
    const email =
        search.email ||
        (search.redirect?.includes('email=') ? new URLSearchParams(search.redirect.split('?')[1]).get('email') : null);

    return <LoginPage email={email ? cleanAddress(email) : undefined} adminsOnly={adminsOnly} />;
}

const loginSearchSchema = z.object({
    redirect: z
        .string()
        .optional()
        .catch('')
        .transform((target) => target && safeRedirect(target)),
    email: z.string().optional().catch(''),
});

export function createLoginRouteOptions(fallback = '/', { adminsOnly = false } = {}) {
    return {
        component: () => <LoginRoute adminsOnly={adminsOnly} />,
        validateSearch: loginSearchSchema,
        beforeLoad: async ({
            context,
            search,
        }: {
            context: { auth: { isAuthenticated: boolean; mustSetUpTwoFactor?: boolean } };
            search: { redirect?: string; email?: string };
        }) => {
            if (context.auth.mustSetUpTwoFactor) throw redirect({ href: getSpaceSetup2faUrl(search.redirect) });
            if (!context.auth.isAuthenticated) return;
            const target = search.redirect || fallback;
            // A full URL leaves by a page load; `to` would put this app's basepath in front of it.
            throw URL.canParse(target) ? redirect({ href: target }) : redirect({ to: target });
        },
    };
}
