// The better-auth instance on the server-wide users database: password and SSO sign-in, sessions, two-factor codes,
// app passwords and the organization with its teams. Its hooks keep Eigen in step, such as joining a new account to
// the default org, refusing a deactivated account's sign-in or tearing down a deleted user's data. They import the
// modules that reach a Home only when they run, because those load most of the server, which imports this file. It
// opens the one connection to that database as it loads, and holds the helpers that reach it directly.

import { Database } from 'bun:sqlite';
import { apiKey } from '@better-auth/api-key';
import { BASE_ERROR_CODES } from '@better-auth/core/error';
import { isAPIError } from '@better-auth/core/utils/is-api-error';
import { sso } from '@better-auth/sso';
import {
    APP_PASSWORD_NAME_MAX_LENGTH,
    CREDENTIAL_PROVIDER_ID,
    MEMBER_NAME_MAX_LENGTH,
} from '@workspace/lib/constants/auth';
import { isRecord } from '@workspace/lib/guards';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { SSO_REFUSALS } from '@workspace/lib/types/sso';
import { addressLocalPart, isSsoAddress, MIN_PASSWORD_LENGTH, truncateText } from '@workspace/lib/validation';
import type { BetterAuthPlugin } from 'better-auth';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthEndpoint, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { organization, twoFactor } from 'better-auth/plugins';
import { and, eq, isNull, like, lt, ne } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { z } from 'zod';
import * as authSchema from '../../../auth-schema';
import { getPublicApiUrl, getPublicAppUrl, getSsoPrivateOrigins, isDemo, isProduction } from '../config/env';
import { getServerDataPath, SERVER_DATABASES } from '../config/paths';
import {
    getAuthSecret,
    getServedOrigin,
    getServerConfig,
    isInternalAddress,
    isMemberDomainAddress,
    isSetupRequired,
} from '../config/server-config';
import { getServerSettings } from '../config/server-settings';
import { ApiError, tuneConnection } from '../core';
import { kickImap, kickTeam } from '../mail/dovecot';
import { getTeamExists } from '../team';
import { GUEST_ROLE, getOrgRole, getUserByEmail, getUserById, isGuest, USER_ROLE } from '../user';
import { accountAddressRefusal } from '../user/address-owner';
import { getLogins, hasPassword, mustSetUpTwoFactor, TWO_FACTOR_REQUIRED } from '../user/member';
import { writeTeamAvatar } from '../user/profile';
import { ensureAuthSchemaColumns } from './auth-schema-columns';
import { endsAppPassword, SSO_CALLBACK, securityLogHooks } from './security-log-hooks';
import { NO_PROVIDER_TOKENS, removePassword, validateSsoLogin } from './sso';

// One connection, shared with better-auth, whose adapter holds no transaction across an await on SQLite. FULL because
// an account exists nowhere else; foreign keys stay off, as authDeleteUserReferences expects.
const authDatabase = new Database(getServerDataPath(SERVER_DATABASES.users));
tuneConnection(authDatabase, 'FULL');
ensureAuthSchemaColumns(authDatabase);
const authDrizzleDb = drizzle(authDatabase, { schema: authSchema });

// Every app password is this many ASCII letters, from the plugin's generator with no prefix. So protocol auth can
// tell one from an account password without a key lookup.
export const APP_PASSWORD_LENGTH = 64;

// How recently an account without a password must have signed in to make an app password, which never expires.
export const APP_PASSWORD_FRESH_MS = 24 * 60 * 60 * 1000;

// The prefix of the TXT record that proves a provider's domain.
export const DNS_RECORD_PREFIX = 'eigen';

// better-auth's routes as a browser reaches them. It builds every address it hands out from this, such as an identity
// provider's redirect address, so the address carries the path the proxy serves the API under, such as `/eigen`.
export const AUTH_BASE_URL = `${getPublicApiUrl()}/auth`;

// A dev checkout serves each app on its own port, from 3000 to 3014.
const DEV_ORIGINS = [
    'http://localhost',
    'https://localhost',
    ...Array.from({ length: 15 }, (_, index) => `http://localhost:${3000 + index}`),
];

// Where an SSO sign-in may send the person back: a page on this server's own origins. The sign-in's state stores it as
// JSON, so it is bounded and canonical, with no backslash, the one character JSON escapes that canonical form keeps.
const SSO_RETURN_MAX_LENGTH = 8192;
const ssoReturn = z
    .string()
    .max(SSO_RETURN_MAX_LENGTH)
    .refine((address) => {
        const page = URL.parse(address);
        return page?.href === address && !address.includes('\\') && getTrustedOrigins().includes(page.origin);
    });
const ssoStartBody = z.object({
    callbackURL: ssoReturn,
    errorCallbackURL: ssoReturn,
    newUserCallbackURL: ssoReturn.optional(),
});

// What a session that must set up 2FA may still call: the setup itself, and signing out or in, as another account too.
const TWO_FACTOR_SETUP_PATHS: ReadonlySet<string> = new Set([
    '/get-session',
    '/two-factor/enable',
    '/two-factor/verify-totp',
    '/sign-out',
    '/sign-in/email',
    '/sign-in/sso',
    SSO_CALLBACK,
]);

// better-auth runs validateUserInfo and its user hooks, and signs a cookie, only inside one of its endpoints.
const eigenMembers = {
    id: 'eigen-members',
    endpoints: {
        createMember: createAuthEndpoint.serverOnly(
            {
                method: 'POST',
                body: z.object({ name: z.string(), email: z.string(), password: z.string().optional() }),
            },
            async (ctx) => {
                const { internalAdapter, password } = ctx.context;
                const { email } = ctx.body;
                if (await internalAdapter.findUserByEmail(email)) {
                    throw new APIError('CONFLICT', { message: 'An account with this address already exists' });
                }
                // Hashed first, so nothing but the link runs between the user row and its password.
                const hash = ctx.body.password === undefined ? undefined : await password.hash(ctx.body.password);
                // The generic names the columns better-auth's schema adds, which it returns but doesn't type.
                const user = await internalAdapter.createUser<
                    Pick<typeof authSchema.user.$inferSelect, 'role' | 'twoFactorEnabled'>
                >({ name: ctx.body.name, email }, { method: 'admin' });
                if (hash !== undefined) {
                    await internalAdapter.linkAccount({
                        providerId: CREDENTIAL_PROVIDER_ID,
                        accountId: user.id,
                        password: hash,
                        userId: user.id,
                    });
                }
                return ctx.json({ user });
            },
        ),
        signInWithoutPassword: createAuthEndpoint.serverOnly(
            { method: 'POST', body: z.object({ userId: z.string() }) },
            async (ctx) => {
                const user = await getUserById(ctx.body.userId);
                if (!user || !(isGuest(user) || isDemo())) {
                    throw new APIError('FORBIDDEN', { message: 'Only a guest signs in without a password' });
                }
                const session = await ctx.context.internalAdapter.createSession(user.id);
                await setSessionCookie(ctx, { session, user });
                return ctx.json({ success: true });
            },
        ),
    },
} satisfies BetterAuthPlugin;

export const auth = betterAuth({
    database: drizzleAdapter(drizzle(authDatabase), {
        provider: 'sqlite',
        schema: authSchema,
    }),
    databaseHooks: {
        session: {
            create: {
                // Every way in makes a session here, such as a password, a 2FA code, SSO or a guest's emailed code.
                // The code sends an SSO sign-in back to the login page, which says it in words.
                before: async (session, ctx) => {
                    if ((await getUserById(session.userId))?.deactivatedAt) {
                        throw new APIError('FORBIDDEN', {
                            message: 'This account is deactivated. Ask your administrator.',
                            code: SSO_REFUSALS.accountDeactivated,
                        });
                    }
                    // The new session does not exist yet, so it is not among those this ends.
                    if (ctx?.path === SSO_CALLBACK) removePassword(session.userId);
                },
                after: async (session) => {
                    // A session is created at sign-in and only updated when it refreshes, so this is the last
                    // sign-in, not the last activity.
                    await getAuthDrizzleDb()
                        .update(authSchema.user)
                        .set({ lastLoginAt: new Date() })
                        .where(eq(authSchema.user.id, session.userId));
                    // Sign-up's join only logs on failure, so sign-in is the repair path for it.
                    try {
                        await ensureDefaultOrgMembership(session.userId);
                    } catch (error) {
                        console.warn(`Failed to auto-join user ${session.userId} to default org on sign-in:`, error);
                    }
                },
            },
        },
        account: {
            create: { before: async () => ({ data: NO_PROVIDER_TOKENS }) },
            update: { before: async () => ({ data: NO_PROVIDER_TOKENS }) },
        },
        user: {
            create: {
                // A guest is made past this hook, so every account here is a member's. A refusal's code sends a first
                // SSO sign-in back to the login page; without a code the plugin answers JSON.
                before: async (user) => {
                    if (!isMemberDomainAddress(user.email)) {
                        throw new APIError('BAD_REQUEST', {
                            message: "A member's address must be on this server's domain",
                            code: SSO_REFUSALS.addressNotAllowed,
                        });
                    }
                    // A mail server reads a quoted, tagged or routed local part as another mailbox, a look-alike.
                    if (isInternalAddress(user.email) && !isSsoAddress(user.email)) {
                        throw new APIError('BAD_REQUEST', {
                            message:
                                "An address on this server's domain can only use letters, digits, dots, hyphens and underscores",
                            code: SSO_REFUSALS.addressNotAllowed,
                        });
                    }
                    // A taken address is better-auth's to refuse, with its own words.
                    const refusal = await accountAddressRefusal(user.email);
                    if (refusal === 'team') {
                        throw new APIError('CONFLICT', {
                            message: 'A team uses this address',
                            code: SSO_REFUSALS.addressReserved,
                        });
                    }
                    if (refusal === 'reserved') {
                        throw new APIError('BAD_REQUEST', {
                            message: 'This address is reserved',
                            code: SSO_REFUSALS.addressReserved,
                        });
                    }
                    // An identity provider may send no name, or one longer than a form takes. A member starts without
                    // the SSO mark, whatever the provider says of the address.
                    const name = truncateText(user.name.trim(), MEMBER_NAME_MAX_LENGTH) || addressLocalPart(user.email);
                    return { data: { name, emailVerified: false } };
                },
                // The row is committed, so a failure here must not turn a created account into a 500. No share waits
                // for a member's account, so only the default team's shares reach it, through the join.
                after: async (user) => {
                    try {
                        await ensureDefaultOrgMembership(user.id);
                    } catch (error) {
                        console.error(`Failed to auto-join new user ${user.id} to default org:`, error);
                    }
                },
            },
            update: {
                // The hook gets the changed fields, not the row, so an address no account holds in that very spelling is
                // a new one. An update of other fields, such as 2FA turned on, has no email.
                before: async (user, ctx) => {
                    if (user.email !== undefined && (await getUserByEmail(user.email))?.email !== user.email) {
                        throw new APIError('BAD_REQUEST', { message: "An account's address can't be changed" });
                    }
                    // A Trust this device row can outlive 2FA being off, and would skip the code of the 2FA set up
                    // now, and a browser someone else signed in with the password alone would stay in. Every turn-on
                    // is the signed-in user's own, so a missing session means better-auth changed.
                    if (user['twoFactorEnabled'] !== true) return;
                    const signedIn = ctx?.context.session;
                    if (!signedIn) throw new Error('2FA turned on outside a signed-in request');
                    forgetTrustedDevices(signedIn.user.id);
                    getAuthDrizzleDb()
                        .delete(authSchema.session)
                        .where(
                            and(
                                eq(authSchema.session.userId, signedIn.user.id),
                                ne(authSchema.session.id, signedIn.session.id),
                            ),
                        )
                        .run();
                },
            },
            delete: {
                // Every better-auth deletion passes here while the user row exists, so the whole teardown runs here.
                before: async (deleted) => {
                    const user = await getUserById(deleted.id);
                    if (!user) return;
                    const { teardownUserData } = await import('../user/delete-user');
                    await busyHomeAsConflict(() => teardownUserData(user));
                },
                // The row is gone, so its home may open again: a restore can bring the user back under the same id.
                // A member keeps a name among the former members; a guest is only an address and keeps none.
                after: async (user) => {
                    const { clearHomeDeleting } = await import('../home/get-home');
                    clearHomeDeleting(user.id);
                    if (user['role'] === GUEST_ROLE) return;
                    getAuthDrizzleDb()
                        .insert(authSchema.formerMember)
                        .values({ id: user.id, name: user.name, email: user.email, deletedAt: new Date() })
                        .run();
                },
            },
        },
    },
    hooks: {
        before: createAuthMiddleware(async (ctx) => {
            if (ctx.path === '/sign-in/sso' && !ssoStartBody.safeParse(ctx.body).success) {
                throw new APIError('BAD_REQUEST', { message: 'Sign-in must return to a page of this server' });
            }
            // Eigen's own calls through auth.api carry no request, and the `auth` macro has checked theirs.
            if (getServerSettings().security.requireTwoFactor && ctx.request && !TWO_FACTOR_SETUP_PATHS.has(ctx.path)) {
                const session = await getSessionFromCtx(ctx);
                const user = session && (await getUserById(session.user.id));
                if (user && mustSetUpTwoFactor(user)) throw new APIError('FORBIDDEN', { message: TWO_FACTOR_REQUIRED });
            }
            if (ctx.path !== '/api-key/create') return;
            const signedIn = await getSessionFromCtx(ctx);
            if (!signedIn) return;
            if (isGuest(await getUserById(signedIn.user.id))) {
                throw new APIError('FORBIDDEN', { message: 'Guests cannot make app passwords' });
            }
            if (hasPassword(getLogins(signedIn.user.id))) return;
            if (Date.now() - signedIn.session.createdAt.getTime() >= APP_PASSWORD_FRESH_MS) {
                throw APIError.from('FORBIDDEN', BASE_ERROR_CODES.SESSION_NOT_FRESH);
            }
        }),
        after: createAuthMiddleware(async (ctx) => {
            const { session: signedIn, returned } = ctx.context;
            // The sign-in read the user before it checked the password. 2FA turned on meanwhile asks for its code too.
            if (ctx.path === '/sign-in/email' && ctx.context.newSession) {
                const user = await getUserById(ctx.context.newSession.user.id);
                if (user) ctx.context.setNewSession({ ...ctx.context.newSession, user });
                return;
            }
            // Tells the page to open the setup, since the session opens nothing else.
            if (ctx.request && ctx.path === '/get-session' && isRecord(returned) && isRecord(returned['user'])) {
                const user = await getUserById(String(returned['user']['id']));
                if (!user || !mustSetUpTwoFactor(user)) return;
                return ctx.json({ ...returned, user: { ...returned['user'], mustSetUpTwoFactor: true } });
            }
            if (!signedIn || isAPIError(returned)) return;
            if (ctx.path === '/api-key/create' && isRecord(returned)) {
                const { apikey, session } = authSchema;
                const db = getAuthDrizzleDb();
                // deleteSignIns ends the sessions before the app passwords, so a key it missed has no session left.
                if (db.select().from(session).where(eq(session.id, signedIn.session.id)).get()) return;
                db.delete(apikey)
                    .where(eq(apikey.id, String(returned['id'])))
                    .run();
                throw APIError.from('UNAUTHORIZED', BASE_ERROR_CODES.SESSION_EXPIRED);
            }
            if (!endsAppPassword(ctx)) return;
            // Dovecot checks a password only at login, so this ends the IMAP sessions the app password opened.
            const user = await getUserById(signedIn.user.id);
            if (user) await kickImap(user);
        }),
    },
    user: {
        validateUserInfo: validateSsoLogin,
        // Eigen's own columns, which only Eigen writes: the guest marker in `role`, and when an admin deactivated the
        // account.
        additionalFields: {
            role: { type: 'string', required: false, defaultValue: USER_ROLE, input: false },
            deactivatedAt: { type: 'date', required: false, input: false },
        },
    },
    session: {
        // Space lists the signed-in browsers from a session of any age.
        freshAge: 0,
    },
    emailAndPassword: {
        enabled: true,
        minPasswordLength: MIN_PASSWORD_LENGTH,
    },
    advanced: {
        // The same order as clientIpKey, X-Real-IP first. better-auth reads the headers itself, so the order is
        // declared here. Caddy overwrites both on proxied routes, so a client cannot fake them.
        ipAddress: { ipAddressHeaders: ['x-real-ip', 'x-forwarded-for'] },
        // A browser takes a __Host- cookie only from this very host over https, so a page on a sibling subdomain cannot
        // plant a login of its own here. `useSecureCookies` would put better-auth's weaker __Secure- in front of it.
        useSecureCookies: false,
        cookiePrefix: AUTH_BASE_URL.startsWith('https://') ? '__Host-better-auth' : 'better-auth',
    },
    rateLimit: {
        // On by hand, since better-auth keys it to NODE_ENV and Eigen sets PRODUCTION. Loose but for the credential
        // endpoints, because a low limit would throttle get-session for an office behind one address.
        enabled: true,
        window: 60,
        max: 1000,
        customRules: {
            '/sign-in/email': { window: 60, max: 10 },
            // better-auth allows every /sign-in path 3 calls in 10 seconds, but an office behind one address signs in
            // at nine. The start of an SSO sign-in carries no password, yet it writes a row, so it stays bounded.
            '/sign-in/sso': { window: 60, max: 100 },
            '/two-factor/*': { window: 60, max: 10 },
        },
    },
    plugins: [
        // No emailed codes: they would turn 2FA on without an authenticator, and Space's 2FA sign-in takes only an
        // authenticator's code or a backup code.
        twoFactor({ issuer: 'eigen' }),
        eigenMembers,
        // For the members, teams and roles only: people arrive through the waitlist or an admin, never its invitations.
        organization({
            // Eigen has one org. A user who could create another would own it and get past requireAdmin.
            // Setup creates the default org as a server call without a session, which this does not block.
            allowUserToCreateOrganization: false,
            // Deleting the one org would wreck the install, and nothing calls it.
            disableOrganizationDeletion: true,
            // Default caps the org at 100 members and fails every later user creation in the create hook.
            // The function form lifts the cap without turning the plugin's list-query limit into Infinity.
            membershipLimit: () => Number.POSITIVE_INFINITY,
            teams: {
                enabled: true,
            },
            organizationHooks: {
                afterAddTeamMember: async ({ teamMember }) => {
                    const user = await getUserById(teamMember.userId);
                    if (!user) return;
                    const { reconcileShares } = await import('../share');
                    await reconcileShares(user, teamMember.teamId);
                },
                afterRemoveTeamMember: async ({ team }) => {
                    await kickTeam(team.id);
                },
                // The team row still exists here, and a throw keeps it, as user.delete.before does for a user.
                // The default team holds the org-wide drive every member joins, and its teardown can't be undone.
                beforeDeleteTeam: async ({ team }) => {
                    if (team.id === getServerConfig()?.defaultTeamId) {
                        throw new APIError('FORBIDDEN', {
                            message: "The organization's default team can't be deleted",
                        });
                    }
                    const { teardownTeamData } = await import('../team/delete-team');
                    await busyHomeAsConflict(() => teardownTeamData(team.id));
                },
                afterDeleteTeam: async ({ team }) => {
                    const { clearHomeDeleting } = await import('../home/get-home');
                    clearHomeDeleting(teamOwnerId(team.id));
                    await writeTeamAvatar(team.id, null);
                },
            },
        }),
        apiKey({
            defaultKeyLength: APP_PASSWORD_LENGTH,
            maximumNameLength: APP_PASSWORD_NAME_MAX_LENGTH,
            rateLimit: { enabled: false },
        }),
        sso({
            // A new account joins the one org in user.create.after, as every other account does.
            organizationProvisioning: { disabled: true },
            // A second lock behind the closed paths: the plugin reads this before anything else, so even a call
            // through auth.api registers a provider for the owner only.
            providersLimit: async (user) => ((await getOrgRole(user.id)) === 'owner' ? 10 : 0),
            // Until the owner proves the domain with a DNS record, the plugin signs nobody in through the provider.
            domainVerification: { enabled: true, tokenPrefix: DNS_RECORD_PREFIX },
        }),
        // Last, so a password sign-in's line knows whether the two-factor plugin let its session stand.
        securityLogHooks,
    ],
    // A sign-in provider on a private network is trusted here: by the plugin's address check, for redirects and by the
    // origin check on better-auth's routes. Not by the API's own checks, or a page on its site could use a login here.
    trustedOrigins: [...getTrustedOrigins(), ...getSsoPrivateOrigins()],
    appName: 'eigen',
    baseURL: AUTH_BASE_URL,
    // Where an SSO failure goes when the sign-in names no page of its own, such as a callback whose state is lost. Its
    // default, the API's own error page, sends a browser to the public site.
    onAPIError: { errorURL: `${getPublicAppUrl('VITE_APP_SPACE_URL', 'http://localhost:3004/space')}/login` },
    // Each route would get around a rule Eigen keeps elsewhere, such as who holds a role, how long a name may be
    // or which ways in a password reset ends, or is one Eigen does not use.
    disabledPaths: [
        '/organization/create',
        '/organization/update',
        '/organization/delete',
        '/organization/get-full-organization',
        '/organization/get-organization',
        '/organization/list',
        '/organization/check-slug',
        '/organization/has-permission',
        '/organization/get-active-member',
        '/organization/update-member-role',
        '/organization/remove-member',
        '/organization/set-active-team',
        '/organization/list-user-teams',
        '/organization/list-team-members',
        '/organization/leave',
        '/organization/invite-member',
        '/organization/accept-invitation',
        '/organization/reject-invitation',
        '/organization/cancel-invitation',
        '/organization/get-invitation',
        '/organization/list-invitations',
        '/organization/list-user-invitations',
        '/unlink-account',
        '/update-user',
    ],
    secret: getAuthSecret(),
});

// The origins whose pages may use the API: the served origin, and the dev origins only outside production.
export function getTrustedOrigins(): string[] {
    const served = getServedOrigin();
    return isProduction() ? [served] : [served, ...DEV_ORIGINS];
}

export function getAuthDrizzleDb(): typeof authDrizzleDb {
    return authDrizzleDb;
}

// The auth rows a deleted user leaves behind, such as memberships, 2FA, app passwords and mail addresses.
export function authDeleteUserReferences(userId: string): void {
    const db = getAuthDrizzleDb();
    db.delete(authSchema.member).where(eq(authSchema.member.userId, userId)).run();
    db.delete(authSchema.teamMember).where(eq(authSchema.teamMember.userId, userId)).run();
    db.delete(authSchema.twoFactor).where(eq(authSchema.twoFactor.userId, userId)).run();
    db.delete(authSchema.apikey).where(eq(authSchema.apikey.referenceId, userId)).run();
    db.delete(authSchema.mailAddress).where(eq(authSchema.mailAddress.userId, userId)).run();
}

// Every browser the user ticked Trust this device in asks for the 2FA code again.
export function forgetTrustedDevices(userId: string): void {
    getAuthDrizzleDb()
        .delete(authSchema.verification)
        .where(
            and(like(authSchema.verification.identifier, 'trust-device-%'), eq(authSchema.verification.value, userId)),
        )
        .run();
}

// better-auth never deletes an expired session, and its revoke-other-sessions reads only the account's first 100
// rows, expired included, so a live session past them would stay signed in. The daily job sweeps them.
export function deleteExpiredSessions(): void {
    // The auth tables only exist once setup has run.
    if (isSetupRequired()) return;
    const deleted = getAuthDrizzleDb()
        .delete(authSchema.session)
        .where(lt(authSchema.session.expiresAt, new Date()))
        .returning({ id: authSchema.session.id })
        .all();
    if (deleted.length > 0) console.log(`[session-cleanup] deleted=${deleted.length}`);
}

// Signs the user out of every browser and app: the sessions, the app passwords and the trusted browsers go. The
// sessions go first, which hooks.after relies on. An open IMAP session outlives them, so each caller kicks it once its
// own steps are done.
export async function deleteSignIns(userId: string): Promise<void> {
    await (await auth.$context).internalAdapter.deleteUserSessions(userId);
    getAuthDrizzleDb().delete(authSchema.apikey).where(eq(authSchema.apikey.referenceId, userId)).run();
    forgetTrustedDevices(userId);
}

// Deactivate keeps the app passwords and trusted browsers for a Reactivate. The column goes first, so a sign-in between
// the steps is refused. Reactivate stamps updatedAt, so the guest sweep counts it as activity.
export async function setUserActive(userId: string, active: boolean): Promise<void> {
    const db = getAuthDrizzleDb();
    if (active) {
        db.update(authSchema.user)
            .set({ deactivatedAt: null, updatedAt: new Date() })
            .where(eq(authSchema.user.id, userId))
            .run();
        return;
    }
    db.update(authSchema.user)
        .set({ deactivatedAt: new Date() })
        .where(and(eq(authSchema.user.id, userId), isNull(authSchema.user.deactivatedAt)))
        .run();
    await (await auth.$context).internalAdapter.deleteUserSessions(userId);
}

// The server backup's copy, through the handle the server writes with.
export function stageAuthDbCopy(destPath: string): void {
    getAuthDrizzleDb().$client.run('VACUUM INTO ?', [destPath]);
}

// better-auth answers any error but its own APIError with a 500. A busy home's 409 is rethrown as its CONFLICT.
async function busyHomeAsConflict(run: () => unknown): Promise<void> {
    try {
        await run();
    } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
            throw new APIError('CONFLICT', { message: error.message });
        }
        throw error;
    }
}

// Joins the default org that setup pinned in the config, and its default team. The sign-up hook and every sign-in
// call it, so an account whose join failed at sign-up gets in at its next sign-in instead of staying outside the org.
async function ensureDefaultOrgMembership(userId: string): Promise<void> {
    const config = getServerConfig();
    if (!config) return;
    const { orgId, defaultTeamId } = config;

    const db = getAuthDrizzleDb();
    const membership = await db
        .select({ id: authSchema.member.id })
        .from(authSchema.member)
        .where(and(eq(authSchema.member.userId, userId), eq(authSchema.member.organizationId, orgId)))
        .get();
    if (membership) return;

    // Guests hold accounts and sign in, but never join the org.
    const user = await getUserById(userId);
    if (!user || isGuest(user)) return;

    // addMember refuses a team that is gone, org join included, so a deleted default team must not reach it.
    const teamId = defaultTeamId && (await getTeamExists(defaultTeamId)) ? defaultTeamId : undefined;
    await auth.api.addMember({
        body: {
            userId,
            organizationId: orgId,
            role: 'member',
            teamId,
        },
    });
    if (!teamId) return;
    // addMember skips afterAddTeamMember.
    try {
        const { reconcileShares } = await import('../share');
        await reconcileShares(user, teamId);
    } catch (error) {
        console.error(`Failed to reconcile default team shares for user ${userId}:`, error);
    }
}
