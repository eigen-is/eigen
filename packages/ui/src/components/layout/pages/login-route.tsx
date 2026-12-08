// The /login route every app builds from createLoginRouteOptions: it sends a visitor who already has a session on to
// the page that asked for sign-in, and shows everyone else LoginPage. A guest's address, such as one from a share
// invite, comes along in the search, either as its own param or inside the redirect URL, and opens the Guest tab. A
// redirect that is no page of Eigen's own becomes the start page. A sign-in through a login system started here comes
// back here, and when it failed with the code of its failure, for the page to show. An app only admins use, such as
// Admin, leaves that way in out, since an admin always signs in with a password.

import { redirect, useSearch } from '@tanstack/react-router';
import { safeRedirect } from '@workspace/lib/api';
import { z } from 'zod';
import { LoginPage } from './login-page';

function LoginRoute({ sso }: { sso: boolean }) {
    const search = useSearch({ strict: false });
    const email =
        search.email ||
        (search.redirect?.includes('email=') ? new URLSearchParams(search.redirect.split('?')[1]).get('email') : null);
    return <LoginPage email={email || undefined} error={search.error || undefined} sso={sso} />;
}

const loginSearchSchema = z.object({
    redirect: z
        .string()
        .optional()
        .catch('')
        .transform((target) => target && safeRedirect(target)),
    email: z.string().optional().catch(''),
    // The code a sign-in through a login system came back with. Its description is free text anyone can put in a link,
    // so it is dropped.
    error: z.string().optional().catch(''),
});

export function createLoginRouteOptions(fallback = '/', { sso = true } = {}) {
    return {
        component: () => <LoginRoute sso={sso} />,
        validateSearch: loginSearchSchema,
        beforeLoad: async ({
            context,
            search,
        }: {
            context: { auth: { isAuthenticated: boolean } };
            search: { redirect?: string; email?: string };
        }) => {
            if (!context.auth.isAuthenticated) return;
            const target = search.redirect || fallback;
            // A full URL leaves by a page load; `to` would put this app's basepath in front of it.
            throw URL.canParse(target) ? redirect({ href: target }) : redirect({ to: target });
        },
    };
}
