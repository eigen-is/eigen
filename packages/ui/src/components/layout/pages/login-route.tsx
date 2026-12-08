// The /login route every app builds from createLoginRouteOptions: it sends a visitor who already has a session on to
// the page that asked for sign-in, and shows everyone else LoginPage. A guest's address, such as one from a share
// invite, comes along in the search, either as its own param or inside the redirect URL, and opens the Guest tab. A
// redirect that is no page of Eigen's own becomes the start page. An SSO sign-in started here comes back here, and when
// it failed with the code of its failure, which the page keeps and the URL drops. An app only admins use, such as
// Admin, leaves SSO out, since an admin always signs in with a password.

import { redirect, useNavigate, useSearch } from '@tanstack/react-router';
import { safeRedirect } from '@workspace/lib/api';
import { useEffect } from 'react';
import { z } from 'zod';
import { LoginPage } from './login-page';

function LoginRoute({ sso }: { sso: boolean }) {
    const search = useSearch({ strict: false });
    const navigate = useNavigate();
    const email =
        search.email ||
        (search.redirect?.includes('email=') ? new URLSearchParams(search.redirect.split('?')[1]).get('email') : null);

    // Dropped once the page holds it, so a reload doesn't show it again.
    useEffect(() => {
        if (search.error !== undefined) {
            navigate({ to: '.', search: { ...search, error: undefined }, replace: true });
        }
    }, [search, navigate]);

    return <LoginPage email={email || undefined} error={search.error || undefined} sso={sso} />;
}

const loginSearchSchema = z.object({
    redirect: z
        .string()
        .optional()
        .catch('')
        .transform((target) => target && safeRedirect(target)),
    email: z.string().optional().catch(''),
    // The code a failed SSO sign-in came back with. Its description is free text anyone can put in a link, so it is
    // dropped.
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
