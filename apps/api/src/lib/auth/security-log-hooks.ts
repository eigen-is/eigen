// Turns better-auth's own routes into security log lines, such as a password sign-in, a 2FA code or an SSO callback.
// It is a plugin, last in auth's list, so it runs after the two-factor plugin has decided whether a password sign-in
// stood or waits for a code. Only a browser's request is logged: Eigen's own calls through auth.api, such as a guest's
// sign-in, are logged by the code that makes them or are no person's action.

import { isAPIError } from '@better-auth/core/utils/is-api-error';
import type { SecurityLogClient, SecurityLogEvent, SignInMethod } from '@workspace/lib/types/security-log';
import { SSO_REFUSALS } from '@workspace/lib/types/sso';
import type { BetterAuthPlugin } from 'better-auth';
import { createAuthMiddleware } from 'better-auth/api';
import { writeSecurityLog } from '../security-log/security-log';
import { getUserByEmail, getUserById } from '../user';
import { referenceOfUser } from '../user/references';
import { clientOf } from './access';

type HookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

// The second step of a password sign-in, by the kind of code it takes.
const SECOND_STEPS = new Map<string, SignInMethod>([
    ['/two-factor/verify-totp', 'totp'],
    ['/two-factor/verify-backup-code', 'backup-code'],
]);
const SSO_CALLBACK = '/sso/callback/:providerId';
const LOGGED_PATHS = new Set(['/sign-in/email', ...SECOND_STEPS.keys(), SSO_CALLBACK]);

// The cookie of a sign-in that waits for its code; better-auth does not export the name.
const TWO_FACTOR_COOKIE = 'two_factor';

// An SSO callback refused before its provider and state were accepted checked no secret, so it is not logged.
const UNCHECKED_CALLBACKS = new Set([
    'invalid_state',
    'invalid_provider',
    'invalid_request',
    'state_not_found',
    'state_invalid',
    'state_mismatch',
]);

// The codes a login system sends a refusal back with, by OAuth and OpenID Connect. The browser brings that code back
// itself, so any other it brings is written as other.
const LOGIN_SYSTEM_ERRORS: ReadonlySet<string> = new Set([
    'access_denied',
    'unauthorized_client',
    'unsupported_response_type',
    'invalid_scope',
    'server_error',
    'temporarily_unavailable',
    'interaction_required',
    'login_required',
    'account_selection_required',
    'consent_required',
    'invalid_request_uri',
    'invalid_request_object',
    'request_not_supported',
    'request_uri_not_supported',
    'registration_not_supported',
]);

// The codes better-auth and Eigen refuse a checked callback with.
const OWN_SSO_REFUSALS: ReadonlySet<string> = new Set([
    'discovery_failed',
    'SSO_PROVIDER_CHANGED',
    'account not linked',
    'unable to link account',
    'unable to update account',
    'signup disabled',
    'unable to create user',
    'unable to create session',
    ...Object.values(SSO_REFUSALS),
]);

// A reason is a code, never free text a caller could choose.
const REASON = /^[A-Za-z0-9_-]{1,64}$/;

export const securityLogHooks = {
    id: 'eigen-security-log',
    hooks: {
        after: [
            {
                matcher: (ctx) => LOGGED_PATHS.has(ctx.path ?? ''),
                // Awaited before the answer leaves; a lookup that fails costs a console line, not the sign-in.
                handler: createAuthMiddleware(async (ctx) => {
                    if (!ctx.request) return;
                    try {
                        const line = await lineOf(ctx, clientOf(ctx.request, null));
                        if (line) writeSecurityLog(line);
                    } catch (error) {
                        console.error(`[security-log] ${ctx.path} was not logged:`, error);
                    }
                }),
            },
        ],
    },
} satisfies BetterAuthPlugin;

function lineOf(ctx: HookContext, client: SecurityLogClient): Promise<SecurityLogEvent | null> {
    if (ctx.path === '/sign-in/email') return passwordSignIn(ctx, client);
    const method = SECOND_STEPS.get(ctx.path);
    if (method) return secondStep(ctx, method, client);
    return ssoCallback(ctx, client);
}

// Every attempt does the one lookup, so the time to answer does not tell an account's address from another.
async function passwordSignIn(ctx: HookContext, client: SecurityLogClient): Promise<SecurityLogEvent> {
    const email = ctx.body?.email;
    const account = typeof email === 'string' ? await getUserByEmail(email) : null;
    const who = account ? referenceOfUser(account) : undefined;
    const line = { kind: 'sign-in', via: 'web', method: 'password', ...client } as const;
    const { returned, newSession } = ctx.context;
    if (isAPIError(returned) || !who) return { ...line, outcome: 'failed', reason: reasonOf(returned), who };
    // The two-factor plugin swapped the session for a code challenge.
    if (!newSession) return { ...line, outcome: 'code-needed', who };
    return { ...line, outcome: 'ok', who, ...(account?.twoFactorEnabled === true && { trustedDevice: true }) };
}

// A code sent with a session is no sign-in: better-auth reads the session into the context while it checks the code.
async function secondStep(
    ctx: HookContext,
    method: SignInMethod,
    client: SecurityLogClient,
): Promise<SecurityLogEvent | null> {
    if (ctx.context.session) return null;
    const line = { kind: 'sign-in', via: 'web', method, ...client } as const;
    const { returned, newSession } = ctx.context;
    const signedIn = newSession && !isAPIError(returned) ? await getUserById(newSession.user.id) : null;
    if (signedIn) return { ...line, outcome: 'ok', who: referenceOfUser(signedIn) };
    // The waiting sign-in's row names the account, until too many wrong codes have used it up.
    const cookie = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE);
    const challenge = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
    const row = challenge ? await ctx.context.internalAdapter.findVerificationValue(challenge) : null;
    const account = row ? await getUserById(row.value) : null;
    return {
        ...line,
        outcome: 'failed',
        reason: reasonOf(returned),
        who: account ? referenceOfUser(account) : undefined,
    };
}

// The callback ends in a redirect either way, and a refusal names its code in the address it sends the browser to.
async function ssoCallback(ctx: HookContext, client: SecurityLogClient): Promise<SecurityLogEvent | null> {
    const { returned, newSession } = ctx.context;
    const signedIn = newSession ? await getUserById(newSession.user.id) : null;
    const location = isAPIError(returned) ? new Headers(returned.headers).get('location') : null;
    const code = location && URL.parse(location)?.searchParams.get('error');
    if (!signedIn && (!code || UNCHECKED_CALLBACKS.has(code))) return null;
    // better-auth sends a code the browser brought on before it checks the provider, so that line names none.
    const brought = Boolean(ctx.query?.['error']);
    const configured = brought
        ? null
        : await ctx.context.adapter.findOne<{ providerId: string }>({
              model: 'ssoProvider',
              where: [{ field: 'providerId', value: String(ctx.params?.['providerId']) }],
          });
    const line = {
        kind: 'sign-in',
        via: 'web',
        method: 'sso',
        ...(configured && { provider: configured.providerId }),
        ...client,
    } as const;
    if (signedIn) return { ...line, outcome: 'ok', who: referenceOfUser(signedIn) };
    const known = brought ? LOGIN_SYSTEM_ERRORS : OWN_SSO_REFUSALS;
    return { ...line, outcome: 'failed', reason: code && known.has(code) ? code : 'other' };
}

// better-auth's error code, such as INVALID_EMAIL_OR_PASSWORD.
function reasonOf(refusal: unknown): string {
    const code = isAPIError(refusal) ? refusal.body?.code : undefined;
    return code && REASON.test(code) ? code : 'other';
}
