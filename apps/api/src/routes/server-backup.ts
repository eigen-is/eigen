// The admin routes for backing up the whole server: start a backup, list and delete the archives in the backups
// folder, upload one to the backup destination, and check that the destination works. Only the owner of the server may
// use them, because an archive holds everything on the server, and each start or delete goes into the security log.
// Their paths carry no owner id, as no Home holds a server backup. There is no download: an archive leaves the
// machine by scp or the bucket, never through a browser.

import type { ServerArchiveList } from '@workspace/lib/types/backup';
import { BACKUP_LEVELS } from '@workspace/lib/types/backup';
import type { S3CheckResult } from '@workspace/lib/types/settings';
import { Elysia, t } from 'elysia';
import { requireOwner } from '../lib/auth/access';
import { hasS3Mounts } from '../lib/backup/enumerate-homes';
import { deleteServerArchive, listServerArchives } from '../lib/backup/server-archives';
import { startServerBackup } from '../lib/backup/server-job';
import { checkBackupDestination } from '../lib/backup/upload';
import { startArchiveUpload } from '../lib/backup/upload-job';
import { getServerSettings } from '../lib/config/server-settings';
import { logAdmin } from '../lib/security-log/security-log';
import { referenceOfUser } from '../lib/user/references';
import { betterAuth } from './auth';
import { enumOf, s3ConfigBody, toS3Config } from './shared-schemas';

export const serverBackupRouter = new Elysia({ name: 'server-backup' })
    .use(betterAuth)

    .post(
        '/admin/server-backup',
        async ({ body, user }): Promise<{ jobId: string }> => {
            await requireOwner(user.id);
            const job = await startServerBackup({ level: body.level, reason: 'manual', startedBy: user.id });
            logAdmin(referenceOfUser(user), {
                action: 'server.backup-started',
                level: body.level,
                reason: 'manual',
                jobId: job.id,
            });
            return { jobId: job.id };
        },
        { auth: true, body: t.Object({ level: enumOf(BACKUP_LEVELS) }) },
    )

    .get(
        '/admin/server-backup/archives',
        async ({ user }): Promise<ServerArchiveList> => {
            await requireOwner(user.id);
            return { archives: await listServerArchives(), hasS3Mounts: hasS3Mounts() };
        },
        { auth: true },
    )

    .delete(
        '/admin/server-backup/archives/:name',
        async ({ params, user }): Promise<{ success: boolean }> => {
            await requireOwner(user.id);
            await deleteServerArchive(params.name);
            logAdmin(referenceOfUser(user), { action: 'server.archive-deleted', archive: params.name });
            return { success: true };
        },
        { auth: true },
    )

    .post(
        '/admin/server-backup/archives/:name/upload',
        async ({ params, user }): Promise<{ jobId: string }> => {
            await requireOwner(user.id);
            const job = await startArchiveUpload(params.name, user.id);
            const archive = params.name;
            logAdmin(referenceOfUser(user), { action: 'server.archive-upload-started', archive });
            return { jobId: job.id };
        },
        { auth: true },
    )

    // The owner's Test: the checks every upload runs, on the destination as the form holds it.
    .post(
        '/admin/server-backup/destination/check',
        async ({ body, user }): Promise<S3CheckResult> => {
            await requireOwner(user.id);
            return checkBackupDestination(toS3Config(body, getServerSettings().backups.upload.s3));
        },
        { auth: true, body: s3ConfigBody },
    );
