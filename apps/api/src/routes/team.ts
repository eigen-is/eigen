// The routes to manage one team: its members, its settings, the drives it mounts, and its avatar. Members can read
// the members and settings. Only an admin or the owner of the server can change them or read the mounts, which carry
// the storage secret. The team data lives in the Home of the team.

import { QUOTA_MIN_MB } from '@workspace/lib/constants/settings';
import { MOUNT_STORAGE_TYPES } from '@workspace/lib/types/mount';
import type { Reference } from '@workspace/lib/types/owner';
import { parseOwnerId } from '@workspace/lib/types/owner';
import type { MountSettings, TeamSettings } from '@workspace/lib/types/settings';
import { Elysia, t } from 'elysia';
import { requireTeamAccess, requireTeamAdmin } from '../lib/auth/access';
import { enforceMaxUploadSize } from '../lib/config/enforcement';
import { ApiError } from '../lib/core/errors';
import { getTeamHome } from '../lib/home';
import { generateImagePreview } from '../lib/shared/thumbnails';
import { getTeamExists, getTeamMembers } from '../lib/team';
import { writeTeamAvatar } from '../lib/user/profile';
import { referenceOfUser } from '../lib/user/references';
import { betterAuth } from './auth';
import { optionalEnum, s3ConfigBody, toS3Config } from './shared-schemas';

function teamId(ownerId: string): string {
    const parsed = parseOwnerId(ownerId);
    if (parsed.type !== 'team') throw new ApiError(400, 'Invalid teamId format');
    return parsed.id;
}

// The settings a member may read, named one by one: the file also holds the mounts and their storage secret.
function membersView({ calendar, memberOverrides, notifyMembers }: TeamSettings): TeamSettings {
    return { calendar, memberOverrides, notifyMembers };
}

export const teamRouter = new Elysia({ name: 'team' })
    .use(betterAuth)

    .get(
        '/team/:ownerId/members',
        async ({ params, user }): Promise<{ userId: string; ref: Reference; email: string; name: string }[]> => {
            await requireTeamAccess(user.id, teamId(params.ownerId));
            const members = await getTeamMembers(teamId(params.ownerId));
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
        async ({ params, user }): Promise<TeamSettings> => {
            await requireTeamAccess(user.id, teamId(params.ownerId));
            const home = await getTeamHome(params.ownerId);
            return membersView(home.settings.get());
        },
        { auth: true },
    )

    .put(
        '/team/:ownerId/settings',
        async ({ params, body, user }): Promise<TeamSettings> => {
            await requireTeamAdmin(user.id, teamId(params.ownerId));
            const home = await getTeamHome(params.ownerId);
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

    .get(
        '/team/:ownerId/mounts',
        async ({ params, user }): Promise<Record<string, MountSettings>> => {
            await requireTeamAdmin(user.id, teamId(params.ownerId));
            const home = await getTeamHome(params.ownerId);
            return home.settings.get().mounts ?? {};
        },
        { auth: true },
    )

    .post(
        '/team/:ownerId/mount',
        async ({ params, body, user }): Promise<{ id: string } & MountSettings> => {
            await requireTeamAdmin(user.id, teamId(params.ownerId));
            const home = await getTeamHome(params.ownerId);
            return home.addMount({ ...body, s3Config: body.s3Config && toS3Config(body.s3Config) });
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
        async ({ params, body, user }): Promise<MountSettings> => {
            await requireTeamAdmin(user.id, teamId(params.ownerId));
            const home = await getTeamHome(params.ownerId);
            // A key set to undefined would replace the saved config.
            const { s3Config, ...update } = body;
            return home.updateMount(params.mountId, s3Config ? { ...update, s3Config: toS3Config(s3Config) } : update);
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
        },
        { auth: true },
    );
