// The routes to manage one team: its members, its settings, the drives it mounts with the test and harden of a
// mount's bucket, its avatar and its mail addresses. Members can read the members and settings. Only an admin or the
// owner of the server can change them or read the mounts, and each change goes into the security log. The team data
// lives in the Home of the team, its address in users3.db.

import { QUOTA_MIN_MB } from '@workspace/lib/constants/settings';
import { MOUNT_STORAGE_TYPES, s3ConfigView } from '@workspace/lib/types/mount';
import type { Reference } from '@workspace/lib/types/owner';
import { parseOwnerId, teamOwnerId } from '@workspace/lib/types/owner';
import type {
    MountSettings,
    MountSettingsView,
    S3CheckResult,
    S3HardenResult,
    TeamMail,
    TeamSettings,
    TeamSettingsRead,
    TeamSettingsView,
} from '@workspace/lib/types/settings';
import { Elysia, t } from 'elysia';
import { requireMailEnabled, requireTeamAccess, requireTeamAdmin } from '../lib/auth/access';
import { enforceMaxUploadSize } from '../lib/config/enforcement';
import { ApiError } from '../lib/core/errors';
import { getTeamHome } from '../lib/home';
import { logAdmin, settingChanges } from '../lib/security-log/security-log';
import { generateImagePreview } from '../lib/shared/thumbnails';
import { checkS3Connection, hardenS3Bucket } from '../lib/storage/s3-storage';
import { getTeamExists, getTeamMembers } from '../lib/team';
import { addTeamAlias, removeTeamAlias, setTeamAddress } from '../lib/team/set-team-address';
import { getTeamMail, teamMembersWithMailbox } from '../lib/team/team-address';
import { writeTeamAvatar } from '../lib/user/profile';
import { referenceOfUser } from '../lib/user/references';
import { betterAuth } from './auth';
import { emailSchema, optionalEnum, s3ConfigBody, s3HardenBody, toS3Config } from './shared-schemas';

function teamId(ownerId: string): string {
    const parsed = parseOwnerId(ownerId);
    if (parsed.type !== 'team') throw new ApiError(400, 'Invalid teamId format');
    return parsed.id;
}

// The settings a member may read, named one by one: the file also holds the mounts and their storage secret.
function membersView({ calendar, memberOverrides, notifyMembers }: TeamSettings): TeamSettingsView {
    return { calendar, memberOverrides, notifyMembers };
}

function mountView({ storageType, maxSizeMB, enabled, name, s3Config }: MountSettings): MountSettingsView {
    return { storageType, maxSizeMB, enabled, name, s3Config: s3Config && s3ConfigView(s3Config) };
}

export const teamRouter = new Elysia({ name: 'team' })
    .use(betterAuth)

    .get(
        '/team/:ownerId/members',
        async ({ params, user }): Promise<{ userId: string; ref: Reference; email: string; name: string }[]> => {
            const id = teamId(params.ownerId);
            await requireTeamAccess(user.id, id);
            const members = await getTeamMembers(id);
            return members.map((m) => ({
                userId: m.user.id,
                ref: referenceOfUser(m.user),
                email: m.user.email,
                name: m.user.name,
            }));
        },
        { auth: true },
    )

    .get(
        '/team/:ownerId/settings',
        async ({ params, user }): Promise<TeamSettingsRead> => {
            const id = teamId(params.ownerId);
            await requireTeamAccess(user.id, id);
            const home = await getTeamHome(params.ownerId);
            const noMemberMailbox = (await teamMembersWithMailbox(id)).every((member) => member.deactivatedAt);
            return { ...membersView(home.settings.get()), ...getTeamMail(id), noMemberMailbox };
        },
        { auth: true },
    )

    .put(
        '/team/:ownerId/settings',
        async ({ params, body, user }): Promise<TeamSettingsView> => {
            const id = teamId(params.ownerId);
            await requireTeamAdmin(user.id, id);
            const home = await getTeamHome(params.ownerId);
            const before = home.settings.get();
            const { memberOverrides, ...rest } = body;
            // Only a body that names memberOverrides replaces them: the merge copies an undefined through.
            const saved = await home.settings.set({
                ...rest,
                ...(memberOverrides && {
                    memberOverrides: {
                        homeDataMaxMB: memberOverrides.homeDataMaxMB ?? undefined,
                        defaultMountMaxSizeMB: memberOverrides.defaultMountMaxSizeMB ?? undefined,
                    },
                }),
            });
            const changed = settingChanges(before, saved);
            if (Object.keys(changed).length > 0) {
                const target = teamOwnerId(id);
                logAdmin(user, { action: 'team.settings-changed', target, changed });
            }
            return membersView(saved);
        },
        {
            body: t.Object({
                calendar: t.Optional(t.Object({ enabled: t.Optional(t.Boolean()) })),
                memberOverrides: t.Optional(
                    t.Object({
                        homeDataMaxMB: t.Optional(t.Nullable(t.Number({ minimum: QUOTA_MIN_MB }))),
                        defaultMountMaxSizeMB: t.Optional(t.Nullable(t.Number({ minimum: QUOTA_MIN_MB }))),
                    }),
                ),
                notifyMembers: t.Optional(t.Boolean()),
            }),
            auth: true,
        },
    )

    .put(
        '/team/:ownerId/address',
        async ({ params, body, user }): Promise<TeamMail> => {
            const id = teamId(params.ownerId);
            await requireTeamAdmin(user.id, id);
            if (!(await getTeamExists(id))) throw new ApiError(404, 'Team not found');
            const target = teamOwnerId(id);
            if ('add' in body) {
                requireMailEnabled();
                const address = await addTeamAlias(id, body.add);
                if (address) logAdmin(user, { action: 'team.address-added', target, address });
                return getTeamMail(id);
            }
            if ('remove' in body) {
                const address = removeTeamAlias(id, body.remove);
                if (address) logAdmin(user, { action: 'team.address-removed', target, address });
                return getTeamMail(id);
            }
            if (body.address !== null) requireMailEnabled();
            const before = getTeamMail(id);
            const saved = await setTeamAddress(id, body);
            if (
                saved.address !== before.address ||
                saved.mailbox !== before.mailbox ||
                saved.internalOnly !== before.internalOnly
            ) {
                logAdmin(user, {
                    action: 'team.address-changed',
                    target,
                    from: before.address,
                    to: saved.address,
                    mailbox: saved.mailbox,
                    internalOnly: saved.internalOnly,
                    ...(saved.address === null && before.aliases.length > 0 && { removed: before.aliases }),
                });
            }
            return getTeamMail(id);
        },
        {
            body: t.Union([
                t.Object({ add: emailSchema }),
                t.Object({ remove: emailSchema }),
                t.Object({ address: t.Nullable(emailSchema), mailbox: t.Boolean(), internalOnly: t.Boolean() }),
            ]),
            auth: true,
        },
    )

    .get(
        '/team/:ownerId/mounts',
        async ({ params, user }): Promise<Record<string, MountSettingsView>> => {
            await requireTeamAdmin(user.id, teamId(params.ownerId));
            const home = await getTeamHome(params.ownerId);
            const mounts = Object.entries(home.settings.get().mounts ?? {});
            return Object.fromEntries(mounts.map(([id, mount]) => [id, mountView(mount)]));
        },
        { auth: true },
    )

    .post(
        '/team/:ownerId/mount',
        async ({ params, body, user }): Promise<{ id: string } & MountSettingsView> => {
            const team = teamId(params.ownerId);
            await requireTeamAdmin(user.id, team);
            const home = await getTeamHome(params.ownerId);
            const { id, ...mount } = await home.addMount({
                ...body,
                s3Config: body.s3Config && toS3Config(body.s3Config, undefined),
            });
            logAdmin(user, {
                action: 'team.mount-added',
                target: teamOwnerId(team),
                mountId: id,
                name: body.name,
                storageType: mount.storageType,
            });
            return { id, ...mountView(mount) };
        },
        {
            body: t.Object({
                name: t.String({ minLength: 1 }),
                storageType: optionalEnum(MOUNT_STORAGE_TYPES),
                maxSizeMB: t.Optional(t.Number({ minimum: QUOTA_MIN_MB })),
                s3Config: t.Optional(s3ConfigBody),
            }),
            auth: true,
        },
    )

    .put(
        '/team/:ownerId/mount/:mountId',
        async ({ params, body, user }): Promise<MountSettingsView> => {
            const id = teamId(params.ownerId);
            await requireTeamAdmin(user.id, id);
            const home = await getTeamHome(params.ownerId);
            const before = home.savedMount(params.mountId);
            // A key set to undefined would replace the saved config.
            const { s3Config, ...update } = body;
            const updated = await home.updateMount(
                params.mountId,
                s3Config ? { ...update, s3Config: toS3Config(s3Config, before.s3Config) } : update,
            );
            const changed = settingChanges(before, updated);
            if (Object.keys(changed).length > 0) {
                logAdmin(user, {
                    action: 'team.mount-changed',
                    target: teamOwnerId(id),
                    mountId: params.mountId,
                    changed,
                });
            }
            // New storage or an on switch closed the home, and a drive that fails to open is only left out of the next one.
            if (updated.enabled) {
                const { drive } = await getTeamHome(params.ownerId);
                if (!drive.getMounts().some((mount) => mount.id === params.mountId)) {
                    throw new ApiError(500, "The settings are saved, but the drive can't open");
                }
            }
            return mountView(updated);
        },
        {
            body: t.Object({
                enabled: t.Optional(t.Boolean()),
                maxSizeMB: t.Optional(t.Number({ minimum: QUOTA_MIN_MB })),
                name: t.Optional(t.String({ minLength: 1 })),
                s3Config: t.Optional(s3ConfigBody),
            }),
            auth: true,
        },
    )

    // An admin tests or hardens the bucket of the mount they edit, whose secret their browser never had.
    .post(
        '/team/:ownerId/mount/:mountId/s3check',
        async ({ params, body, user }): Promise<S3CheckResult> => {
            await requireTeamAdmin(user.id, teamId(params.ownerId));
            const home = await getTeamHome(params.ownerId);
            return checkS3Connection(toS3Config(body, home.savedMount(params.mountId).s3Config));
        },
        { body: s3ConfigBody, auth: true },
    )

    .post(
        '/team/:ownerId/mount/:mountId/s3harden',
        async ({ params, body, user }): Promise<S3HardenResult> => {
            const id = teamId(params.ownerId);
            await requireTeamAdmin(user.id, id);
            const home = await getTeamHome(params.ownerId);
            const s3Config = toS3Config(body, home.savedMount(params.mountId).s3Config);
            const result = await hardenS3Bucket(s3Config, body.noncurrentDays);
            if (result.applied.versioning || result.applied.lifecycle) {
                logAdmin(user, {
                    action: 'storage.s3-hardened',
                    bucket: s3Config.bucket,
                    endpoint: s3Config.endpoint,
                    target: teamOwnerId(id),
                    mountId: params.mountId,
                });
            }
            return result;
        },
        { body: s3HardenBody, auth: true },
    )

    .post(
        '/team/:ownerId/avatar',
        async ({ params, body, user }): Promise<void> => {
            const id = teamId(params.ownerId);
            await requireTeamAdmin(user.id, id);
            if (!(await getTeamExists(id))) throw new ApiError(404, 'Team not found');
            // The per-file cap alone, so a team avatar never counts against the uploading admin's home data.
            enforceMaxUploadSize(body.file.size);
            const buffer = Buffer.from(await body.file.arrayBuffer());
            const result = await generateImagePreview(buffer, body.file.type, body.file.name, '', 'avatar', {
                maxSize: 512,
                quality: 80,
                fit: 'cover',
            });
            if (!result) throw new ApiError(400, 'Failed to generate avatar thumbnail');
            await writeTeamAvatar(id, result.data);
            const target = teamOwnerId(id);
            logAdmin(user, { action: 'team.avatar-changed', target, removed: false });
        },
        {
            body: t.Object({ file: t.File({ format: 'image/*' }) }),
            auth: true,
        },
    )

    .delete(
        '/team/:ownerId/avatar',
        async ({ params, user }): Promise<void> => {
            const id = teamId(params.ownerId);
            await requireTeamAdmin(user.id, id);
            if (!(await getTeamExists(id))) throw new ApiError(404, 'Team not found');
            await writeTeamAvatar(id, null);
            const target = teamOwnerId(id);
            logAdmin(user, { action: 'team.avatar-changed', target, removed: true });
        },
        { auth: true },
    );
