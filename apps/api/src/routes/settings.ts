// The routes behind the Admin app's settings, users and security log pages, such as the server settings, the test and
// harden of an S3 bucket, the server status, one day of the security log, the list of users and guests with their roles
// and teams, a new member, a member's role, a user's deletion, password reset or 2FA removal, signing a user out
// everywhere or deactivating them, and the mark that lets a member sign in with SSO. Every route needs an admin or the
// owner, and each change goes into the security log.

import {
    APPEARANCE_SIZES,
    BRAND_NAME_MAX_LENGTH,
    CUSTOM_CSS_MAX_LENGTH,
    LOGO_MAX_KB,
    RADIUS_MAX,
} from '@workspace/lib/constants/appearance';
import { BACKUP_KEEP_MAX } from '@workspace/lib/constants/backup';
import { UPLOAD_CAP_MAX_MB } from '@workspace/lib/constants/mount';
import {
    GUEST_INACTIVITY_DAYS_MAX,
    GUEST_INACTIVITY_DAYS_MIN,
    LANDING_LINK_TITLE_MAX_LENGTH,
    LANDING_LINK_URL_MAX_LENGTH,
    LANDING_LINKS_MAX,
    QUOTA_MIN_MB,
    SECURITY_LOG_DAYS_MAX,
    SECURITY_LOG_DAYS_MIN,
} from '@workspace/lib/constants/settings';
import { isCalendarDay } from '@workspace/lib/date';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import type { S3Config } from '@workspace/lib/types/mount';
import type { SecurityLogDay } from '@workspace/lib/types/security-log';
import { SECURITY_LOG_KINDS } from '@workspace/lib/types/security-log';
import type {
    HomeSizeResponse,
    S3CheckResult,
    S3HardenResult,
    ServerSettingsSaved,
    ServerSettingsView,
} from '@workspace/lib/types/settings';
import { SERVER_STORAGE_TYPES } from '@workspace/lib/types/settings';
import type { Static } from 'elysia';
import { Elysia, t } from 'elysia';
import { requireAdmin, requireOwner } from '../lib/auth/access';
import { deleteSignIns, setUserActive } from '../lib/auth/auth';
import { resolveBackupUpload } from '../lib/backup/upload';
import { getOrgName } from '../lib/config/server-config';
import {
    getS3Config,
    getServerSettings,
    serverSettingsView,
    updateServerSettings,
} from '../lib/config/server-settings';
import type { ControlStatus } from '../lib/config/server-status';
import { getServerStatus } from '../lib/config/server-status';
import { ApiError } from '../lib/core';
import { kickImap } from '../lib/mail/dovecot';
import { sendMailOrThrow, storedSender } from '../lib/mailer/mailer';
import { renameOrganization } from '../lib/org';
import { logAdmin, readSecurityLogDay, settingChanges } from '../lib/security-log/security-log';
import { checkS3Connection, hardenS3Bucket } from '../lib/storage/s3-storage';
import { getOrgRole, getUserById } from '../lib/user';
import { getAdminGuestRows, getAdminUserRows, getAllUsersUsage } from '../lib/user/admin-users';
import { deactivateUser } from '../lib/user/deactivate-user';
import { deleteUserCompletely } from '../lib/user/delete-user';
import { allowSso, createMember, setMemberRole } from '../lib/user/member';
import { referenceOfUser } from '../lib/user/references';
import { removeTwoFactor } from '../lib/user/remove-two-factor';
import { resetUserPassword } from '../lib/user/reset-password';
import { betterAuth } from './auth';
import {
    emailSchema,
    enumOf,
    memberNameSchema,
    optionalEnum,
    orgNameSchema,
    s3ConfigBody,
    s3HardenBody,
    senderAddressSchema,
    senderNameSchema,
    toS3Config,
} from './shared-schemas';

const roleSchema = enumOf(['admin', 'member']);

const savedDefaultBody = t.Optional(t.Literal('default'));

// The backup bucket goes whole, but with uploads off it may be left half filled in.
const backupS3Body = t.Object({
    ...s3ConfigBody.properties,
    endpoint: t.String(),
    bucket: t.String(),
    accessKeyId: t.String(),
});

// t.Integer is a union with a numeric string, whose default 422 dumps both branches; `error` replaces it.
const backupKeepSchema = t.Integer({
    minimum: 1,
    maximum: BACKUP_KEEP_MAX,
    error: `Backups to keep must be a whole number from 1 to ${BACKUP_KEEP_MAX}`,
});

const backupSettingsBody = t.Object({
    schedule: t.Optional(
        t.Object({
            enabled: t.Optional(t.Boolean()),
            hourUtc: t.Optional(
                t.Integer({
                    minimum: 0,
                    maximum: 23,
                    error: 'The backup hour must be a whole number from 0 to 23',
                }),
            ),
            withS3: t.Optional(t.Boolean()),
            keep: t.Optional(backupKeepSchema),
        }),
    ),
    upload: t.Optional(
        t.Object({
            enabled: t.Optional(t.Boolean()),
            s3: t.Optional(backupS3Body),
            keep: t.Optional(backupKeepSchema),
        }),
    ),
});

// Null puts Eigen's own size back.
const sizeSchema = ({ label, min, max }: (typeof APPEARANCE_SIZES)[keyof typeof APPEARANCE_SIZES]) =>
    t.Optional(
        t.Nullable(
            t.Integer({ minimum: min, maximum: max, error: `${label} must be a whole number from ${min} to ${max}` }),
        ),
    );

const appearanceSizesBody = t.Object({
    gutterX: sizeSchema(APPEARANCE_SIZES.gutterX),
    gutterY: sizeSchema(APPEARANCE_SIZES.gutterY),
    topbar: sizeSchema(APPEARANCE_SIZES.topbar),
    toolbar: sizeSchema(APPEARANCE_SIZES.toolbar),
});

const appearanceBody = t.Object({
    name: t.Optional(t.String({ maxLength: BRAND_NAME_MAX_LENGTH })),
    // Base64 writes 3 bytes as 4 characters, after the data URL's own prefix.
    logo: t.Optional(
        t.String({
            maxLength: Math.ceil((LOGO_MAX_KB * 1024) / 3) * 4 + 32,
            pattern: '^(data:image/(svg\\+xml|png|webp);base64,[A-Za-z0-9+/]+={0,2})?$',
        }),
    ),
    accentColor: t.Optional(t.String({ pattern: '^(#[0-9a-fA-F]{6})?$' })),
    accentInApps: t.Optional(t.Boolean()),
    radius: t.Optional(t.Nullable(t.Integer({ minimum: 0, maximum: RADIUS_MAX }))),
    topbarLine: t.Optional(t.Boolean()),
    computer: t.Optional(appearanceSizesBody),
    phone: t.Optional(appearanceSizesBody),
    css: t.Optional(t.String({ maxLength: CUSTOM_CSS_MAX_LENGTH })),
});

export const settingsRouter = new Elysia({ name: 'settings' })
    .use(betterAuth)

    .get(
        '/settings/server',
        async ({ user }): Promise<ServerSettingsView> => {
            await requireAdmin(user.id);
            return serverSettingsView((await getOrgRole(user.id)) === 'owner');
        },
        { auth: true },
    )

    .put(
        '/settings/server',
        async ({ body, user }): Promise<ServerSettingsSaved> => {
            await requireOwner(user.id);
            if (body.security?.requireTwoFactor && !user.twoFactorEnabled) {
                throw new ApiError(400, 'Turn on two-factor authentication for your own account first');
            }
            const before = getServerSettings();
            const mount = body.defaults?.mount;
            const s3Config = mount?.s3Config && toS3Config(mount.s3Config, getS3Config());
            // New drives never default to a bucket the server can't reach, and no config is saved that doesn't connect.
            if (mount?.storageType === 's3' || s3Config) {
                const s3 = s3Config ?? getS3Config();
                if (!s3) throw new ApiError(400, 'Cannot set storage type to S3 without a saved S3 configuration');
                const s3Result = await checkS3Connection(s3);
                if (!s3Result.ok) throw new ApiError(400, `S3 connection failed: ${s3Result.message}`);
            }
            const defaults = s3Config && { mount: { ...mount, s3Config } };
            const mail = body.mail && { ...body.mail, ...storedSender(body.mail, getOrgName()) };
            const upload = body.backups?.upload;
            // Every upload refuses a bucket that holds data, so a new default storage may not be the backup bucket.
            const destination = await resolveBackupUpload(
                upload && { ...upload, s3: upload.s3 && backupS3(upload.s3, upload.enabled) },
                s3Config,
            );
            const backups = destination && { ...body.backups, upload: destination.upload };
            await updateServerSettings({
                ...body,
                ...(defaults && { defaults }),
                ...(mail && { mail }),
                ...(backups && { backups }),
            });
            const changed = settingChanges(before, getServerSettings());
            if (Object.keys(changed).length > 0) {
                logAdmin(user, { action: 'settings.changed', changed });
            }
            return {
                ...serverSettingsView(true),
                ...(destination?.notice && { notice: destination.notice }),
                ...(destination?.warning && { warning: destination.warning }),
            };
        },
        {
            body: t.Object({
                quotas: t.Optional(
                    t.Object({
                        homeDataMaxMB: t.Optional(t.Number({ minimum: QUOTA_MIN_MB })),
                        defaultMountMaxSizeMB: t.Optional(t.Number({ minimum: QUOTA_MIN_MB })),
                        maxUploadSizeMB: t.Optional(t.Number({ minimum: 1, maximum: UPLOAD_CAP_MAX_MB })),
                        trashRetentionDays: t.Optional(t.Number({ minimum: 0 })),
                    }),
                ),
                defaults: t.Optional(
                    t.Object({
                        mount: t.Optional(
                            t.Object({
                                storageType: optionalEnum(SERVER_STORAGE_TYPES),
                                s3Config: t.Optional(s3ConfigBody),
                            }),
                        ),
                    }),
                ),
                onboarding: t.Optional(
                    t.Object({
                        waitlist: t.Optional(
                            t.Object({
                                enabled: t.Optional(t.Boolean()),
                            }),
                        ),
                        autoAddOwnerContact: t.Optional(t.Boolean()),
                        welcomeMail: t.Optional(
                            t.Object({
                                enabled: t.Optional(t.Boolean()),
                                subject: t.Optional(t.String()),
                                body: t.Optional(t.String()),
                            }),
                        ),
                        inviteEmail: t.Optional(
                            t.Object({
                                subject: t.Optional(t.String()),
                                body: t.Optional(t.String()),
                            }),
                        ),
                    }),
                ),
                guests: t.Optional(
                    t.Object({
                        openSignup: t.Optional(t.Boolean()),
                        inactivityDays: t.Optional(
                            t.Number({
                                minimum: GUEST_INACTIVITY_DAYS_MIN,
                                maximum: GUEST_INACTIVITY_DAYS_MAX,
                            }),
                        ),
                    }),
                ),
                landing: t.Optional(
                    t.Object({
                        links: t.Optional(
                            t.Array(
                                t.Object({
                                    title: t.String({ minLength: 1, maxLength: LANDING_LINK_TITLE_MAX_LENGTH }),
                                    url: t.String({
                                        minLength: 1,
                                        maxLength: LANDING_LINK_URL_MAX_LENGTH,
                                        pattern: '^https?://',
                                    }),
                                }),
                                { maxItems: LANDING_LINKS_MAX },
                            ),
                        ),
                        showInstall: t.Optional(t.Boolean()),
                    }),
                ),
                appearance: t.Optional(appearanceBody),
                notifications: t.Optional(
                    t.Object({
                        email: t.Optional(
                            t.Object({
                                guestOnAclAdd: t.Optional(t.Boolean()),
                                userOnAclAdd: t.Optional(t.Boolean()),
                                userOnCalendarInvite: t.Optional(t.Boolean()),
                                ownerOnAccessRequest: t.Optional(t.Boolean()),
                                guestOnAssign: t.Optional(t.Boolean()),
                                userOnAssign: t.Optional(t.Boolean()),
                            }),
                        ),
                    }),
                ),
                mail: t.Optional(
                    t.Object({
                        senderName: t.Optional(senderNameSchema),
                        senderAddress: t.Optional(senderAddressSchema),
                        relaySendsAsUsers: t.Optional(t.Boolean()),
                    }),
                ),
                backups: t.Optional(backupSettingsBody),
                sharing: t.Optional(
                    t.Object({
                        publicLinks: t.Optional(t.Boolean()),
                    }),
                ),
                security: t.Optional(
                    t.Object({
                        logDays: t.Optional(
                            t.Integer({
                                minimum: SECURITY_LOG_DAYS_MIN,
                                maximum: SECURITY_LOG_DAYS_MAX,
                                error: `Days to keep the security log must be a whole number from ${SECURITY_LOG_DAYS_MIN} to ${SECURITY_LOG_DAYS_MAX}`,
                            }),
                        ),
                        requireTwoFactor: t.Optional(t.Boolean()),
                    }),
                ),
            }),
            auth: true,
        },
    )

    .get(
        '/settings/status',
        async ({ user }): Promise<ControlStatus> => {
            await requireOwner(user.id);
            return getServerStatus();
        },
        { auth: true },
    )

    // One UTC day, so a busy day makes no huge answer.
    .get(
        '/settings/security-log/:day',
        async ({ params, query, user }): Promise<SecurityLogDay> => {
            await requireAdmin(user.id);
            if (!isCalendarDay(params.day)) throw new ApiError(422, 'No such day');
            return readSecurityLogDay(params.day, query.kind);
        },
        {
            params: t.Object({ day: t.String() }),
            query: t.Object({ kind: optionalEnum(SECURITY_LOG_KINDS) }),
            auth: true,
        },
    )

    // The web address and the mail domain stay as setup made them: the accounts Eigen makes are on the mail domain, so
    // it can't change.
    .put(
        '/settings/organization',
        async ({ body, user, request }): Promise<{ name: string }> => {
            await requireOwner(user.id);
            const from = getOrgName();
            const name = await renameOrganization(body.name, request.headers);
            logAdmin(user, { action: 'org.renamed', from, to: name });
            return { name };
        },
        { body: t.Object({ name: orgNameSchema }), auth: true },
    )

    // From the owner, as a share notification is, so it tests whether the relay sends as users.
    .post(
        '/settings/mail/test',
        async ({ user }): Promise<{ to: string }> => {
            await requireOwner(user.id);
            const orgName = getOrgName();
            try {
                await sendMailOrThrow({
                    from: { name: user.name, address: user.email },
                    to: [{ name: user.name, address: user.email }],
                    subject: `Test mail from ${orgName}`,
                    text: `This is a test mail from ${orgName}. It arrived, so this server can send mail.`,
                });
            } catch (error) {
                throw new ApiError(
                    502,
                    `The test mail was not sent: ${error instanceof Error ? error.message : error}`,
                );
            }
            return { to: user.email };
        },
        { auth: true },
    )

    .get(
        '/settings/users',
        async ({ user }): Promise<AdminUserRow[]> => {
            await requireAdmin(user.id);
            return getAdminUserRows();
        },
        { auth: true },
    )

    .get(
        '/settings/users/guests',
        async ({ user }): Promise<AdminUserRow[]> => {
            await requireAdmin(user.id);
            return getAdminGuestRows();
        },
        { auth: true },
    )

    .get(
        '/settings/users/usage',
        async ({ user }): Promise<Record<string, HomeSizeResponse>> => {
            await requireAdmin(user.id);
            return getAllUsersUsage();
        },
        { auth: true },
    )

    .post(
        '/settings/users',
        async ({ body, user }): Promise<{ id: string }> => {
            await requireAdmin(user.id);
            const created = await createMember(body);
            logAdmin(user, {
                action: 'user.created',
                target: referenceOfUser(created),
                role: body.role,
                ssoOnly: body.password === undefined,
            });
            return { id: created.id };
        },
        {
            body: t.Object({
                name: memberNameSchema,
                email: emailSchema,
                password: t.Optional(t.String()),
                role: roleSchema,
            }),
            auth: true,
        },
    )

    .put(
        '/settings/users/sso-mark',
        async ({ body, user }): Promise<{ success: boolean }> => {
            await requireAdmin(user.id);
            const marked = await Promise.all(body.userIds.map((id) => getUserById(id)));
            allowSso(body.userIds);
            for (const member of marked) {
                if (!member) continue;
                logAdmin(user, { action: 'user.sso-allowed', target: referenceOfUser(member) });
            }
            return { success: true };
        },
        { body: t.Object({ userIds: t.Array(t.String()) }), auth: true },
    )

    .delete(
        '/settings/user/:userId',
        async ({ params, user }): Promise<{ success: boolean }> => {
            await requireAdmin(user.id);
            if (params.userId === user.id) {
                throw new ApiError(400, 'Cannot delete your own account');
            }
            if ((await getOrgRole(params.userId)) === 'owner') {
                throw new ApiError(400, 'The server owner cannot be deleted');
            }
            const deleted = await deleteUserCompletely(params.userId);
            logAdmin(user, { action: 'user.deleted', target: referenceOfUser(deleted) });
            return { success: true };
        },
        { auth: true },
    )

    .put(
        '/settings/user/:userId/password',
        async ({ params, body, user }): Promise<{ success: boolean }> => {
            await requireAdmin(user.id);
            const target = await getUserById(params.userId);
            if (!target) throw new ApiError(404, 'User not found');
            if (target.id !== user.id && (await getOrgRole(target.id)) === 'owner') {
                throw new ApiError(403, "Only the owner can change the owner's password");
            }
            await resetUserPassword(target, body.password);
            logAdmin(user, { action: 'user.password-reset', target: referenceOfUser(target) });
            return { success: true };
        },
        { body: t.Object({ password: t.String() }), auth: true },
    )

    .delete(
        '/settings/user/:userId/two-factor',
        async ({ params, user }): Promise<{ success: boolean }> => {
            await requireAdmin(user.id);
            const target = await getUserById(params.userId);
            if (!target) throw new ApiError(404, 'User not found');
            if (target.id === user.id) {
                throw new ApiError(400, 'Turn off your own 2FA in Space, which asks for your password');
            }
            if ((await getOrgRole(target.id)) !== 'member') {
                throw new ApiError(
                    400,
                    "An admin's or the owner's 2FA comes off only in Space with their own password, or on the server with ./eigen reset-2fa",
                );
            }
            if (removeTwoFactor(target, user)) {
                logAdmin(user, { action: 'user.two-factor-removed', target: referenceOfUser(target) });
            }
            return { success: true };
        },
        { auth: true },
    )

    .delete(
        '/settings/user/:userId/sign-ins',
        async ({ params, user }): Promise<{ success: boolean }> => {
            await requireAdmin(user.id);
            const target = await getUserById(params.userId);
            if (!target) throw new ApiError(404, 'User not found');
            if (target.id === user.id) {
                throw new ApiError(400, 'Sign out your own browsers in Space, under Signed-in browsers');
            }
            if ((await getOrgRole(target.id)) === 'owner') {
                throw new ApiError(400, 'Only the owner signs out their own browsers, in Space');
            }
            await deleteSignIns(target.id);
            await kickImap(target);
            logAdmin(user, { action: 'user.signed-out', target: referenceOfUser(target) });
            return { success: true };
        },
        { auth: true },
    )

    .put(
        '/settings/user/:userId/active',
        async ({ params, body, user }): Promise<{ success: boolean }> => {
            await requireAdmin(user.id);
            const target = await getUserById(params.userId);
            if (!target) throw new ApiError(404, 'User not found');
            if (target.id === user.id) throw new ApiError(400, "You can't change your own account's access here");
            if ((await getOrgRole(target.id)) === 'owner') {
                throw new ApiError(400, "The owner's account can't be deactivated");
            }
            if (body.active) {
                await setUserActive(target.id, true);
                logAdmin(user, { action: 'user.reactivated', target: referenceOfUser(target) });
            } else {
                await deactivateUser(target, user);
            }
            return { success: true };
        },
        { body: t.Object({ active: t.Boolean() }), auth: true },
    )

    .put(
        '/settings/user/:userId/role',
        async ({ params, body, user }): Promise<{ success: boolean }> => {
            await requireAdmin(user.id);
            const target = await getUserById(params.userId);
            if (!target) throw new ApiError(404, 'User not found');
            const from = await setMemberRole(target, body.role, body.password);
            logAdmin(user, {
                action: 'user.role-changed',
                target: referenceOfUser(target),
                from,
                to: body.role,
                passwordSet: body.password !== undefined,
            });
            return { success: true };
        },
        {
            body: t.Object({ role: roleSchema, password: t.Optional(t.String()) }),
            auth: true,
        },
    )

    .post(
        '/settings/s3check',
        async ({ body, user }): Promise<S3CheckResult> => {
            await requireAdmin(user.id);
            return checkS3Connection(toS3Config(body, await ownersSavedDefault(body.saved, user.id)));
        },
        { body: t.Object({ ...s3ConfigBody.properties, saved: savedDefaultBody }), auth: true },
    )

    .post(
        '/settings/s3harden',
        async ({ body, user }): Promise<S3HardenResult> => {
            await requireAdmin(user.id);
            const s3Config = toS3Config(body, await ownersSavedDefault(body.saved, user.id));
            const result = await hardenS3Bucket(s3Config, body.noncurrentDays);
            if (result.applied.versioning || result.applied.lifecycle) {
                const { bucket, endpoint } = s3Config;
                logAdmin(user, { action: 'storage.s3-hardened', bucket, endpoint });
            }
            return result;
        },
        { body: t.Object({ ...s3HardenBody.properties, saved: savedDefaultBody }), auth: true },
    );

// The default storage's config, whose secret a test or harden of it takes: the owner's alone.
async function ownersSavedDefault(saved: 'default' | undefined, userId: string): Promise<S3Config | undefined> {
    if (!saved) return undefined;
    await requireOwner(userId);
    return getS3Config();
}

// With uploads off and no bucket named, nothing will use the secret, so a blank one is stored as it is.
function backupS3(body: Static<typeof backupS3Body>, enabled: boolean | undefined): S3Config {
    const saved = getServerSettings().backups.upload;
    if (!(enabled ?? saved.enabled) && !body.bucket) return { ...body, prefix: body.prefix ?? '' };
    return toS3Config(body, saved.s3);
}
