// The better-auth instance: password sign-in and sessions, two-factor codes, app passwords, admin actions, sign-in
// through an identity provider and the organization with its teams, on the server-wide users database. Its hooks keep
// Eigen in step, for example joining a new account to the default org or tearing down a deleted user's data. The file
// also holds the helpers that reach that database directly, such as Eigen's own Drizzle handle on it and the copy a
// backup takes.

import { Database } from 'bun:sqlite';
import { apiKey } from '@better-auth/api-key';
import { sso } from '@better-auth/sso';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { MIN_PASSWORD_LENGTH } from '@workspace/lib/validation';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { admin, organization, twoFactor } from 'better-auth/plugins';
import { defaultAc, userAc } from 'better-auth/plugins/admin/access';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import * as authSchema from '../../../auth-schema';
import { getPublicApiUrl, getSsoPrivateOrigins, isProduction } from '../config/env';
import { getServerDataPath, SERVER_DATABASES } from '../config/paths';
import {
    getAuthSecret,
    getDomain,
    getOrgName,
    getServedOrigin,
    getServerConfig,
    isMemberDomainAddress,
    isRoleAddress,
} from '../config/server-config';
import { ApiError } from '../core';
import { composeOtpEmail } from '../mailer/mail-composers';
import { sendMail } from '../mailer/mailer';
import { reconcileShares } from '../share';
import { getTeamExists } from '../team';
import { GUEST_ROLE, getOrgRole, getUserByEmail, getUserById, isGuest } from '../user';
import { writeTeamAvatar } from '../user/profile';
import { ensureAuthSchemaColumns } from './auth-schema-columns';
import { dropSsoOfAdmin, NO_PROVIDER_TOKENS, validateSsoLogin } from './sso';

// The columns better-auth needs are added before it first reads the database.
{
    const db = new Database(getServerDataPath(SERVER_DATABASES.users));
    ensureAuthSchemaColumns(db);
    db.close();
}

// Every app password is this many ASCII letters, from the plugin's generator with no prefix. So protocol auth can
// tell one from an account password without a key lookup.
export const APP_PASSWORD_LENGTH = 64;

// The prefix of the TXT record that proves a provider's domain.
export const DNS_RECORD_PREFIX = 'eigen';

// The plugin's shared callback, which finds the provider in the sign-in's state, and the address every login system
// sends people back to. better-auth would build that address from baseURL, which lacks the proxy's path, such as
// `/eigen`.
export const SSO_CALLBACK_PATH = '/auth/sso/callback';
export const SSO_REDIRECT_URI = `${getPublicApiUrl()}${SSO_CALLBACK_PATH}`;

// A dev checkout serves each app on its own port, from 3000 to 3014.
const DEV_ORIGINS = [
    'http://localhost',
    'https://localhost',
    ...Array.from({ length: 15 }, (_, index) => `http://localhost:${3000 + index}`),
];

// better-auth's admin role without the ban, which leaves app passwords working, and the address change, which would
// not carry an account's sign-ins over. disabledPaths closes the impersonation and the password set.
const eigenAdminRole = defaultAc.newRole({
    user: ['create', 'list', 'set-role', 'delete', 'get', 'update'],
    session: ['list', 'revoke', 'delete'],
});

export const auth = betterAuth({
    database: drizzleAdapter(drizzle(getServerDataPath(SERVER_DATABASES.users)), {
        provider: 'sqlite',
        schema: authSchema,
    }),
    databaseHooks: {
        session: {
            create: {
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
                // A guest is made past this hook, so every account it sees is a member. A role address, such as
                // postmaster, is for mail alone.
                before: async (user) => {
                    if (!isMemberDomainAddress(user.email)) {
                        throw new APIError('BAD_REQUEST', {
                            message: "A member's address must be on this server's domain",
                        });
                    }
                    if (isRoleAddress(user.email)) {
                        throw new APIError('BAD_REQUEST', { message: 'This address is reserved' });
                    }
                    // A member starts without the SSO mark, which create-user's body could otherwise set.
                    return { data: { emailVerified: false } };
                },
                after: async (created) => {
                    // better-auth's hook hands over the user without the plugin fields, such as the role.
                    const user = await getUserById(created.id);
                    if (!user || isGuest(user)) return;
                    // The row is committed, so a failure here must not turn a created account into a 500. No share
                    // waits for a member's account, so only the default team's shares reach it, through the join.
                    try {
                        await ensureDefaultOrgMembership(user.id);
                    } catch (error) {
                        console.error(`Failed to auto-join new user ${user.id} to default org:`, error);
                    }
                },
            },
            update: {
                // The hook is not told whose row changes, so an address no account holds is a new one. An update that
                // only changes the name or the image has no email.
                before: async (user) => {
                    if (user.email !== undefined && !(await getUserByEmail(user.email))) {
                        throw new APIError('BAD_REQUEST', { message: "An account's address can't be changed" });
                    }
                },
                // The hook's user lacks the org role the check needs, so it reads both roles by id.
                after: async (user) => {
                    await dropSsoOfAdmin(user.id);
                },
            },
            delete: {
                // Every better-auth deletion passes here while the user row exists, so the whole teardown runs here.
                // The import is lazy because delete-user imports this file.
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
        // Every org admin also holds user.role 'admin', which lets the admin plugin act on the owner past requireOwner.
        before: createAuthMiddleware(async (ctx) => {
            const targetId = ctx.body?.userId;
            if (!ctx.path.startsWith('/admin/') || typeof targetId !== 'string') return;
            // No session is the plugin's 401, before any lookup that would tell the owner's id apart.
            const session = await getSessionFromCtx(ctx);
            if (!session) return;
            if ((await getOrgRole(targetId)) === 'owner' && session.user.id !== targetId) {
                throw new APIError('FORBIDDEN', { message: "Only the owner can change the owner's account" });
            }
            // A guest's account belongs to the emailed-code sign-in, and nothing turns a guest into a user.
            if (
                (ctx.path === '/admin/set-role' || ctx.path === '/admin/update-user') &&
                isGuest(await getUserById(targetId))
            ) {
                throw new APIError('FORBIDDEN', { message: "A guest's account can't be changed" });
            }
            // remove-user drops the sessions and the password before user.delete.before can refuse, with no rollback.
            // Admins only: anyone else gets the plugin's 403, not word of a running job.
            if (ctx.path === '/admin/remove-user' && session.user['role'] === 'admin') {
                const { requireHomeSlotFree } = await import('../backup/jobs');
                await busyHomeAsConflict(() => requireHomeSlotFree(targetId));
            }
        }),
    },
    user: {
        validateUserInfo: validateSsoLogin,
    },
    emailAndPassword: {
        enabled: true,
        minPasswordLength: MIN_PASSWORD_LENGTH,
    },
    advanced: {
        // The same order as clientIpKey, X-Real-IP first. better-auth reads the headers itself, so the order is
        // declared here. Caddy overwrites both on proxied routes, so a client cannot fake them.
        ipAddress: { ipAddressHeaders: ['x-real-ip', 'x-forwarded-for'] },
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
        twoFactor({
            issuer: 'eigen',
            otpOptions: {
                async sendOTP({ user, otp }) {
                    const ok = await sendMail(
                        composeOtpEmail({ name: user.name, email: user.email }, otp, '2fa', getOrgName(), getDomain()),
                    );
                    if (!ok) throw new ApiError(500, 'Failed to send verification code');
                },
            },
        }),
        // Only these two roles may be set. A guest's role is written by the guest sign-in alone.
        admin({ roles: { admin: eigenAdminRole, user: userAc } }),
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
                // The plugin lets an owner give the owner role, to another member or in a list on their own row.
                // requireOwner and getOrgOwner read a plain 'owner' on one row, so either way leaves no clear owner.
                beforeUpdateMemberRole: async ({ newRole }) => {
                    if (newRole.split(',').includes('owner')) {
                        throw new APIError('FORBIDDEN', {
                            message: 'This server has one owner, so nobody can be made owner',
                        });
                    }
                },
                afterUpdateMemberRole: async ({ member }) => {
                    await dropSsoOfAdmin(member.userId);
                },
                afterAddTeamMember: async ({ teamMember }) => {
                    const user = await getUserById(teamMember.userId);
                    if (user) await reconcileShares(user, teamMember.teamId);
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
                    // Lazy import to avoid the static cycle (get-home → team → auth).
                    const { clearHomeDeleting } = await import('../home/get-home');
                    clearHomeDeleting(teamOwnerId(team.id));
                    await writeTeamAvatar(team.id, null);
                },
            },
        }),
        apiKey({
            defaultKeyLength: APP_PASSWORD_LENGTH,
            rateLimit: { enabled: false },
        }),
        sso({
            redirectURI: SSO_REDIRECT_URI,
            // A new account joins the one org in user.create.after, as every other account does.
            organizationProvisioning: { disabled: true },
            // A second lock behind the closed paths: the plugin reads this before anything else, so even a call
            // through auth.api registers a provider for the owner only.
            providersLimit: async (user) => ((await getOrgRole(user.id)) === 'owner' ? 10 : 0),
            // Until the owner proves the domain with a DNS record, the plugin signs nobody in through the provider.
            domainVerification: { enabled: true, tokenPrefix: DNS_RECORD_PREFIX },
        }),
    ],
    // A sign-in provider on a private network is trusted here: by the plugin's address check, for redirects and by the
    // origin check on better-auth's routes. Not for CORS, or a page on its site could read signed-in API answers.
    trustedOrigins: [...getTrustedOrigins(), ...getSsoPrivateOrigins()],
    appName: 'eigen',
    baseURL: process.env['API_URL'],
    basePath: '/auth',
    // Each route would get around a rule Eigen keeps elsewhere, such as who holds a role or which ways in a password
    // reset ends.
    disabledPaths: [
        '/admin/set-user-password',
        '/admin/impersonate-user',
        '/admin/ban-user',
        '/admin/unban-user',
        '/organization/leave',
        '/organization/invite-member',
        '/organization/accept-invitation',
        '/organization/reject-invitation',
        '/organization/cancel-invitation',
        '/organization/get-invitation',
        '/organization/list-invitations',
        '/organization/list-user-invitations',
        '/unlink-account',
    ],
    secret: getAuthSecret(),
});

// The origins better-auth and CORS accept: the served origin, and the dev origins only outside production.
export function getTrustedOrigins(): string[] {
    const served = getServedOrigin();
    return isProduction() ? [served] : [served, ...DEV_ORIGINS];
}

// A Drizzle handle of our own beside better-auth's. better-auth runs the lifecycle of the one it gets through
// drizzleAdapter, so that one is not shared.
let authDrizzleDb: ReturnType<typeof drizzle> | undefined;

export function getAuthDrizzleDb(): ReturnType<typeof drizzle> {
    authDrizzleDb ??= drizzle(getServerDataPath(SERVER_DATABASES.users), { schema: authSchema });
    return authDrizzleDb;
}

// The auth rows better-auth leaves behind, such as memberships, 2FA and app passwords.
export function authDeleteUserReferences(userId: string): void {
    const db = getAuthDrizzleDb();
    db.delete(authSchema.member).where(eq(authSchema.member.userId, userId)).run();
    db.delete(authSchema.teamMember).where(eq(authSchema.teamMember.userId, userId)).run();
    db.delete(authSchema.twoFactor).where(eq(authSchema.twoFactor.userId, userId)).run();
    db.delete(authSchema.apikey).where(eq(authSchema.apikey.referenceId, userId)).run();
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
        await reconcileShares(user, teamId);
    } catch (error) {
        console.error(`Failed to reconcile default team shares for user ${userId}:`, error);
    }
}
