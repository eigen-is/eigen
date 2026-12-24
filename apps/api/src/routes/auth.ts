// Mounts better-auth's own HTTP routes under /auth and gives every other router the `auth` macro, which turns the
// session cookie into the signed-in user or answers 401. The few routes a public link opens use `linkAuth`, which
// goes on without a user. A session that must set up the 2FA this server requires gets 403 from the first and counts as
// no user in the second. A guard in front of the mount refuses self sign-up, every SSO route under /auth/sso/ but a
// provider's callback, and in demo mode the auth calls a visitor must not make.

import { Elysia } from 'elysia';
import { AUTH_BASE_URL, auth } from '../lib/auth/auth';
import { isDemo } from '../lib/config/env';
import { ApiError } from '../lib/core';
import { mustSetUpTwoFactor, TWO_FACTOR_REQUIRED } from '../lib/user/member';

// The auth calls a demo visitor must not make. An app password is a live mail and DAV credential, turning on 2FA
// takes a persona out of the pool, and the other visitors on that persona share its sessions: listing them shows
// their IP addresses, and revoking them signs those visitors out.
const DEMO_BLOCKED_AUTH_PATHS = new Set([
    '/auth/api-key/create',
    '/auth/api-key/update',
    '/auth/api-key/delete',
    '/auth/two-factor/enable',
    '/auth/list-sessions',
    '/auth/revoke-session',
    '/auth/revoke-sessions',
    '/auth/revoke-other-sessions',
]);

// Of the SSO plugin's routes under /auth/sso/ only a provider's callback stays open over HTTP, so a route a later
// version adds stays closed too.
const SSO_CALLBACK = /^\/auth\/sso\/callback\/[a-z0-9-]+$/;

// better-auth routes under its base address's path, which carries the proxy's path, such as `/eigen`. The proxy strips
// that path from the request, so it goes back on before better-auth reads the request.
const PROXY_PATH = new URL(AUTH_BASE_URL).pathname.replace(/\/auth$/, '');

// What an answer without a login carries: a public link is no page for a search engine, and a shared computer's cache
// must not keep what the link showed after it is closed.
const VISITOR_HEADERS = { 'X-Robots-Tag': 'noindex', 'Cache-Control': 'no-store' };

// The guard is chained before the mount: Elysia snapshots an instance's lifecycle hooks at route registration, so a
// hook added after the mount never runs for the mounted handler.
export const betterAuth = new Elysia({ name: 'better-auth' })
    .onBeforeHandle(({ request }) => {
        const path = new URL(request.url).pathname;
        if (path.startsWith('/auth/sso/') && !(request.method === 'GET' && SSO_CALLBACK.test(path))) {
            throw new ApiError(404, 'Not found');
        }
        // Self-registration is off: accounts come from invites, the waitlist, admin user creation and an SSO provider.
        // Server-side auth.api.signUpEmail doesn't pass through this hook and keeps working.
        if (path === '/auth/sign-up/email') throw new ApiError(403, 'Sign-up is disabled');
        if (isDemo() && DEMO_BLOCKED_AUTH_PATHS.has(path)) throw new ApiError(403, 'Disabled in demo mode');
    })
    .mount((request) => {
        if (!PROXY_PATH) return auth.handler(request);
        const url = new URL(request.url);
        url.pathname = `${PROXY_PATH}${url.pathname}`;
        return auth.handler(new Request(url, request));
    })
    .macro({
        auth: {
            async resolve({ request: { headers } }) {
                const session = await auth.api.getSession({ headers });

                if (!session) {
                    throw new ApiError(401, 'Unauthorized');
                }
                if (mustSetUpTwoFactor(session.user)) throw new ApiError(403, TWO_FACTOR_REQUIRED);

                return { user: session.user, session: session.session };
            },
        },
        optionalAuth: {
            async resolve({ request: { headers } }) {
                const session = await auth.api.getSession({ headers });

                const signedIn = session && !mustSetUpTwoFactor(session.user) ? session : null;

                return { user: signedIn?.user ?? null, session: signedIn?.session ?? null };
            },
        },
    })
    // Its own macro call, because a macro's hook reads only what a macro it builds on resolved.
    .macro('linkAuth', {
        optionalAuth: true,
        // A returned Response carries its own headers, which those on `set` don't replace.
        afterHandle({ user, set, responseValue }) {
            if (user) return;
            Object.assign(set.headers, VISITOR_HEADERS);
            if (responseValue instanceof Response) {
                for (const [name, value] of Object.entries(VISITOR_HEADERS)) responseValue.headers.set(name, value);
            }
        },
    });
