// The CLI's online commands, such as ./eigen status, setup, backup and the restart notice an update gives the open
// tabs, reach the running API over a Unix socket that `docker compose exec` opens as the API's user, never over the
// web. controlRouter is a thin router over the server's own functions, and startControlSocket opens the socket at boot
// with mode 0600. A command that changes access or starts a backup goes into the security log as the CLI's.

import * as fs from 'node:fs';
import { BACKUP_LEVELS } from '@workspace/lib/types/backup';
import { RESTART_REASONS } from '@workspace/lib/types/sse';
import {
    MAX_RESTART_MESSAGE_LENGTH,
    MAX_RESTART_WAIT_SECONDS,
    ON_DEMAND_BACKUP_REASONS,
    RESTART_MESSAGE_PATTERN,
} from '@workspace/lib/validation';
import { Elysia, t } from 'elysia';
import { getBackupJob, isServerJob } from '../lib/backup/jobs';
import type { ControlBackupJob } from '../lib/backup/server-job';
import { startServerBackup, toControlJob } from '../lib/backup/server-job';
import { getControlSocketPath } from '../lib/config/paths';
import type { AnnouncedRestart } from '../lib/config/restart-notice';
import { announceRestart, clearRestartNotice } from '../lib/config/restart-notice';
import type { ControlStatus } from '../lib/config/server-status';
import { getServerStatus } from '../lib/config/server-status';
import { ApiError, handleApiError } from '../lib/core';
import { logAdmin } from '../lib/security-log/security-log';
import type { SetupLink } from '../lib/setup/setup-token';
import { createSetupLink } from '../lib/setup/setup-token';
import { getUserByEmail } from '../lib/user';
import { referenceOfUser } from '../lib/user/references';
import type { RemoveTwoFactorResult } from '../lib/user/remove-two-factor';
import { removeTwoFactor } from '../lib/user/remove-two-factor';
import type { ResetPasswordResult } from '../lib/user/reset-password';
import { resetUserPassword } from '../lib/user/reset-password';
import { enumOf } from './shared-schemas';

export const controlRouter = new Elysia({ name: 'control' })
    .onError(handleApiError)
    .get('/status', (): Promise<ControlStatus> => getServerStatus())
    .post('/setup-link', (): SetupLink => {
        const link = createSetupLink();
        if (link.setupUrl) logAdmin('cli', { action: 'server.setup-link-created' });
        return link;
    })
    .post(
        '/reset-password',
        async ({ body }): Promise<ResetPasswordResult> => {
            const user = await getUserByEmail(body.email.trim());
            if (!user) throw new ApiError(404, `No account uses ${body.email}.`);
            await resetUserPassword(user, body.password);
            const target = referenceOfUser(user);
            logAdmin('cli', { action: 'user.password-reset', target });
            return { email: user.email };
        },
        { body: t.Object({ email: t.String({ minLength: 1 }), password: t.String() }) },
    )
    .post(
        '/reset-two-factor',
        async ({ body }): Promise<RemoveTwoFactorResult> => {
            const user = await getUserByEmail(body.email.trim());
            if (!user) throw new ApiError(404, `No account uses ${body.email}.`);
            const removed = removeTwoFactor(user, null);
            const target = referenceOfUser(user);
            if (removed) logAdmin('cli', { action: 'user.two-factor-removed', target });
            return { email: user.email, removed };
        },
        { body: t.Object({ email: t.String({ minLength: 1 }) }) },
    )
    // `wait` is the pre-update backup's: it waits out a server backup that runs instead of taking its 409.
    .post(
        '/backup',
        async ({ body, request }): Promise<ControlBackupJob> => {
            const job = await startServerBackup({ ...body, signal: request.signal });
            const { level, reason } = body;
            logAdmin('cli', { action: 'server.backup-started', level, reason, jobId: job.id });
            return toControlJob(job);
        },
        {
            body: t.Object({
                level: enumOf(BACKUP_LEVELS),
                reason: enumOf(ON_DEMAND_BACKUP_REASONS),
                wait: t.Optional(t.Boolean()),
            }),
        },
    )
    .get('/backup/jobs/:id', ({ params }): ControlBackupJob => {
        const job = getBackupJob(params.id);
        if (!job || !isServerJob(job.kind)) throw new ApiError(404, 'Job not found');
        return toControlJob(job);
    })
    .post(
        '/restart-notice',
        ({ body }): AnnouncedRestart => announceRestart(body.inSeconds, body.reason, body.message ?? null),
        {
            body: t.Object({
                inSeconds: t.Integer({ minimum: 0, maximum: MAX_RESTART_WAIT_SECONDS }),
                reason: enumOf(RESTART_REASONS),
                message: t.Optional(
                    t.String({ maxLength: MAX_RESTART_MESSAGE_LENGTH, pattern: RESTART_MESSAGE_PATTERN }),
                ),
            }),
        },
    )
    .delete('/restart-notice', ({ set }): void => {
        clearRestartNotice();
        set.status = 204;
    });

// A killed process leaves its socket, which fails the bind. /run/eigen is 0700: nobody reaches it before the chmod.
// No request times out: a pre-update backup waits out a running one, and Bun would cut it at ten seconds.
export function startControlSocket(): Bun.Server<undefined> {
    const socketPath = getControlSocketPath();
    let server: Bun.Server<undefined>;
    try {
        fs.rmSync(socketPath, { force: true });
        server = Bun.serve({
            unix: socketPath,
            fetch: (request, self) => {
                self.timeout(request, 0);
                return controlRouter.fetch(request);
            },
        });
    } catch (error) {
        throw new Error(
            `Could not open the control socket ${socketPath}: its folder must be writable by the API user (uid 1000).`,
            { cause: error },
        );
    }
    fs.chmodSync(socketPath, 0o600);
    return server;
}
