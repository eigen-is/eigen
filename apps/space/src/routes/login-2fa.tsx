// The two-factor sign-in step, where better-auth sends a user whose password was right. A signed-in visitor goes
// straight on to the page that sent them to sign in, and a redirect that is no page of Eigen's own becomes the start
// page.

import { createFileRoute, redirect } from '@tanstack/react-router';
import { readRedirect } from '@workspace/lib/api';
import { LoginFa2Page } from '../components/space/login-fa2';

const fallback = '/';

export const Route = createFileRoute('/login-2fa')({
    component: LoginFa2Route,
    // The param gets a value even when it is none, as the router keeps the raw one of a param this leaves out.
    validateSearch: ({ redirect: target }: Record<string, unknown>): { redirect?: string } => ({
        redirect: readRedirect(target),
    }),
    beforeLoad: async ({ context, search }) => {
        if (!context.auth.isAuthenticated) return;
        const target = search.redirect || fallback;
        // A full URL, such as Mail's page that sent the user here, leaves by a page load: this router has no such page.
        throw URL.canParse(target) ? redirect({ href: target, reloadDocument: true }) : redirect({ to: target });
    },
});

function LoginFa2Route() {
    return <LoginFa2Page redirect={Route.useSearch().redirect} />;
}
