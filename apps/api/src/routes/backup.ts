// The admin routes for the backups of single homes: list the backup files and the safety copies that restores leave,
// start a backup or a restore as a background job, and follow its progress. Every route is for admins only, and
// every route on the owner's home is for the owner alone, as is any upload: an uploaded archive is trusted as data/ is.
// So are a team's backup and download, since its archive holds its mounts' S3 secrets. The jobs are kept in memory,
// and the backups folder on disk is the lasting record. Every start, upload, download and delete goes into the
// security log.

import * as fs from 'node:fs';
import { BACKUP_UPLOAD_MAX_BYTES, BACKUP_UPLOAD_MAX_LABEL } from '@workspace/lib/constants/backup';
import type { BackupArtifact, BackupJob, BackupProgress, BackupSafetyCopy } from '@workspace/lib/types/backup';
import type { Reference } from '@workspace/lib/types/owner';
import { parseOwnerId, parseReference } from '@workspace/lib/types/owner';
import { BACKUP_OWNER_ID, parseBackupArtifactName } from '@workspace/lib/validation';
import { Elysia, t } from 'elysia';
import { requireAdmin, requireOwner } from '../lib/auth/access';
import { deleteArtifact, landUpload, listArtifacts, requireArtifact, resolveArtifact } from '../lib/backup/artifacts';
import { requireBackableHome } from '../lib/backup/home-dir';
import {
    getBackupJob,
    isServerJob,
    listBackupJobs,
    requireHomeSlotFree,
    runArtifactVerify,
    runHomeBackup,
    startBackupJob,
    withHomeSlot,
} from '../lib/backup/jobs';
import type { BackableOwner } from '../lib/backup/paths';
import { restoreHome, restoreSafetyCopy } from '../lib/backup/restore';
import { deleteSafetyCopy, listSafetyCopies, resolveSafetyCopy } from '../lib/backup/safety-copy';
import { ApiError } from '../lib/core';
import { contentDisposition } from '../lib/core/http';
import { getHome } from '../lib/home';
import { logAdmin } from '../lib/security-log/security-log';
import { getTeam } from '../lib/team/team';
import { getOrgOwner, getOrgRole, getUserById } from '../lib/user';
import { referenceOfUser } from '../lib/user/references';
import { betterAuth } from './auth';

// The ownerId ends up naming a home folder, so its shape is checked before anything is resolved.
async function requireRestorableHome(ownerId: string): Promise<BackableOwner> {
    if (!BACKUP_OWNER_ID.test(ownerId)) throw new ApiError(400, 'Invalid ownerId');
    return requireBackableHome(ownerId);
}

// A backup also needs the home to be there. A restore does not: restoring a user who was deleted is
// what the auth rows inside the archive are for.
async function requireExistingHome(ownerId: string): Promise<void> {
    const owner = await requireRestorableHome(ownerId);
    if (owner.type === 'team') {
        if (!(await getTeam(owner.id))) throw new ApiError(404, 'Team not found');
        return;
    }
    if (!(await getUserById(owner.id))) throw new ApiError(404, 'User not found');
}

// A home's owner as the security log names them: a member by id, a team as team_<id>. A route reads it before its
// action, so a name no home can have is refused before anything happens, never after.
function homeOwner(ownerId: string): Reference {
    const parsed = parseReference(ownerId);
    if (!parsed) throw new ApiError(400, 'Invalid ownerId');
    return parsed.ref;
}

// The owner's home is the owner's alone, as their password is. Its archive holds their password hash and mount keys,
// and a restore or a delete replaces or removes their data. A team's id has no role in the org, so it passes.
async function requireOwnerForOwnersHome(userId: string, ownerId: string): Promise<void> {
    if (ownerId !== userId && (await getOrgRole(ownerId)) === 'owner') {
        throw new ApiError(403, "Only the owner can back up or restore the owner's home");
    }
}

// An archive holds its home's mount secrets, which no route hands an admin. A team's settings keep its mounts' S3 keys,
// so making or downloading its archive is the owner's, as everything of the owner's home is.
async function requireOwnerForArchive(userId: string, ownerId: string): Promise<void> {
    if (parseOwnerId(ownerId).type === 'team') await requireOwner(userId);
    else await requireOwnerForOwnersHome(userId, ownerId);
}

// A server backup's job is the owner's alone, as its routes are, because it names the archive and the
// homes that failed. So is a job on the owner's home.
async function jobsVisibleTo(userId: string): Promise<(job: BackupJob) => boolean> {
    const ownerId = (await getOrgOwner())?.id;
    return (job) => userId === ownerId || (!isServerJob(job.kind) && job.ownerId !== ownerId);
}

// A restored home is opened at once, so a remote mount's upload queue drains its staged files even when nobody
// visits it.
function startRestoreJob(
    ownerId: string,
    adminId: string,
    artifact: string,
    restore: (jobId: string, onProgress: BackupProgress) => Promise<void>,
): { jobId: string } {
    const job = startBackupJob('restore', ownerId, adminId, async (started, onProgress) => {
        await restore(started.id, onProgress);
        // The restore itself is done. A home that fails to open now is the next request's problem,
        // not a failed restore.
        await getHome(ownerId).catch((error: unknown) => {
            console.error(`[backup] could not warm the restored home ${ownerId}:`, error);
        });
        return artifact;
    });
    return { jobId: job.id };
}

// A server-wide admin surface, so its paths carry no `:ownerId` second segment, and every handler is
// behind requireAdmin.
export const backupRouter = new Elysia({ name: 'backup' })
    .use(betterAuth)

    .post(
        '/admin/backup/home/:ownerId',
        async ({ params, user }): Promise<{ jobId: string }> => {
            await requireAdmin(user.id);
            await requireExistingHome(params.ownerId);
            await requireOwnerForArchive(user.id, params.ownerId);
            const target = homeOwner(params.ownerId);
            const job = startBackupJob('backup', params.ownerId, user.id, (started, onProgress) =>
                runHomeBackup(params.ownerId, started, onProgress),
            );
            logAdmin(referenceOfUser(user), { action: 'home.backup-started', target, jobId: job.id });
            return { jobId: job.id };
        },
        { auth: true },
    )

    .get(
        '/admin/backup/jobs',
        async ({ query, user }): Promise<BackupJob[]> => {
            await requireAdmin(user.id);
            if (query.ownerId) await requireOwnerForOwnersHome(user.id, query.ownerId);
            return listBackupJobs(query.ownerId).filter(await jobsVisibleTo(user.id));
        },
        { auth: true, query: t.Object({ ownerId: t.Optional(t.String()) }) },
    )

    .get(
        '/admin/backup/jobs/:id',
        async ({ params, user }): Promise<BackupJob> => {
            await requireAdmin(user.id);
            const job = getBackupJob(params.id);
            if (!job) throw new ApiError(404, 'Job not found');
            await requireOwnerForOwnersHome(user.id, job.ownerId);
            if (!(await jobsVisibleTo(user.id))(job)) throw new ApiError(404, 'Job not found');
            return job;
        },
        { auth: true },
    )

    .get(
        '/admin/backup/artifacts',
        async ({ query, user }): Promise<{ artifacts: BackupArtifact[]; safetyCopies: BackupSafetyCopy[] }> => {
            await requireAdmin(user.id);
            await requireRestorableHome(query.ownerId);
            await requireOwnerForOwnersHome(user.id, query.ownerId);
            return {
                artifacts: await listArtifacts(query.ownerId),
                safetyCopies: await listSafetyCopies(query.ownerId),
            };
        },
        { auth: true, query: t.Object({ ownerId: t.String() }) },
    )

    .post(
        '/admin/backup/artifacts',
        async ({ query, request, user }): Promise<{ name: string }> => {
            await requireOwner(user.id);
            // The name travels in the query, not a header. It has to be a name this server writes: the artifact list
            // groups by the ownerId in it, and the bytes land under it.
            const parsed = parseBackupArtifactName(query.name);
            if (!parsed) throw new ApiError(400, 'The name parameter must be a backup artifact name');
            const target = homeOwner(parsed.ownerId);
            const declared = Number(request.headers.get('content-length'));
            if (!Number.isSafeInteger(declared) || declared <= 0 || declared > BACKUP_UPLOAD_MAX_BYTES) {
                throw new ApiError(
                    413,
                    `A backup upload must declare a Content-Length of at most ${BACKUP_UPLOAD_MAX_LABEL}`,
                );
            }
            if (!request.body) throw new ApiError(400, 'Upload has no body');
            await landUpload(request.body, query.name, declared);
            logAdmin(referenceOfUser(user), { action: 'home.archive-uploaded', target, archive: query.name });
            return { name: query.name };
        },
        { auth: true, parse: 'none', query: t.Object({ name: t.String() }) },
    )

    .get(
        '/admin/backup/artifacts/:name',
        async ({ params, user }): Promise<Response> => {
            await requireAdmin(user.id);
            const { artifactPath, ownerId } = resolveArtifact(params.name);
            const target = homeOwner(ownerId);
            await requireOwnerForArchive(user.id, ownerId);
            const file = Bun.file(artifactPath);
            if (!(await file.exists())) throw new ApiError(404, 'Artifact not found');
            // A read, but it hands one admin a whole home, its password hash included.
            logAdmin(referenceOfUser(user), { action: 'home.archive-downloaded', target, archive: params.name });
            return new Response(file.stream(), {
                headers: {
                    'Content-Type': 'application/zstd',
                    'Content-Disposition': contentDisposition('attachment', params.name),
                    'Content-Length': String(file.size),
                    'Cache-Control': 'private, no-store',
                },
            });
        },
        { auth: true },
    )

    .delete(
        '/admin/backup/artifacts/:name',
        async ({ params, user }): Promise<{ success: boolean }> => {
            await requireAdmin(user.id);
            const { artifactPath, ownerId } = requireArtifact(params.name);
            const target = homeOwner(ownerId);
            await requireOwnerForOwnersHome(user.id, ownerId);
            requireHomeSlotFree(ownerId);
            deleteArtifact(artifactPath);
            logAdmin(referenceOfUser(user), { action: 'home.archive-deleted', target, archive: params.name });
            return { success: true };
        },
        { auth: true },
    )

    .post(
        '/admin/backup/artifacts/:name/verify',
        async ({ params, user }): Promise<{ jobId: string }> => {
            await requireAdmin(user.id);
            const { ownerId } = requireArtifact(params.name);
            await requireOwnerForOwnersHome(user.id, ownerId);
            const job = startBackupJob('verify', ownerId, user.id, (started, onProgress) =>
                runArtifactVerify(params.name, started, onProgress),
            );
            return { jobId: job.id };
        },
        { auth: true },
    )

    .post(
        '/admin/backup/artifacts/:name/restore',
        async ({ params, body, user }): Promise<{ jobId: string }> => {
            await requireAdmin(user.id);
            const { artifactPath, ownerId } = resolveArtifact(params.name);
            // The name's ownerId is a cheap first check of the typed confirmation in the body. The restore
            // itself judges the manifest inside the archive, which is the real answer.
            if (ownerId !== body.ownerId) throw new ApiError(400, 'That artifact is a backup of another home');
            await requireOwnerForOwnersHome(user.id, ownerId);
            if (!fs.existsSync(artifactPath)) throw new ApiError(404, 'Artifact not found');
            await requireRestorableHome(body.ownerId);
            const target = homeOwner(body.ownerId);
            const { jobId } = startRestoreJob(body.ownerId, user.id, params.name, (id, onProgress) =>
                restoreHome(params.name, body.ownerId, id, onProgress),
            );
            logAdmin(referenceOfUser(user), { action: 'home.restore-started', target, from: params.name, jobId });
            return { jobId };
        },
        { auth: true, body: t.Object({ ownerId: t.String() }) },
    )

    .delete(
        '/admin/backup/safety/:ownerId/:name',
        async ({ params, user }): Promise<{ success: boolean }> => {
            await requireAdmin(user.id);
            await requireRestorableHome(params.ownerId);
            await requireOwnerForOwnersHome(user.id, params.ownerId);
            const { folder, homeDir } = await resolveSafetyCopy(params.ownerId, params.name);
            if (!fs.existsSync(folder)) throw new ApiError(404, 'Safety copy not found');
            const target = homeOwner(params.ownerId);
            await withHomeSlot(params.ownerId, () => deleteSafetyCopy(folder, homeDir));
            logAdmin(referenceOfUser(user), { action: 'home.safety-copy-deleted', target, copy: params.name });
            return { success: true };
        },
        { auth: true },
    )

    .post(
        '/admin/backup/safety/:ownerId/:name/restore',
        async ({ params, user }): Promise<{ jobId: string }> => {
            await requireAdmin(user.id);
            // A copy of a home whose owner is gone cannot be restored, only deleted: putting the
            // folder back would leave a home nobody can sign in to.
            await requireExistingHome(params.ownerId);
            await requireOwnerForOwnersHome(user.id, params.ownerId);
            // The kind is judged before the folder is looked for: a `.failed-restore-` copy is not a
            // home this can put back, whether or not one by that name is there.
            const { folder, kind } = await resolveSafetyCopy(params.ownerId, params.name);
            if (kind !== 'pre-restore') throw new ApiError(400, 'Only a pre-restore copy can be restored');
            if (!fs.existsSync(folder)) throw new ApiError(404, 'Safety copy not found');
            const target = homeOwner(params.ownerId);
            const { jobId } = startRestoreJob(params.ownerId, user.id, params.name, (id, onProgress) =>
                restoreSafetyCopy(params.ownerId, params.name, id, onProgress),
            );
            logAdmin(referenceOfUser(user), { action: 'home.restore-started', target, from: params.name, jobId });
            return { jobId };
        },
        { auth: true },
    );
