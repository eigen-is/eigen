import { describe, expect, spyOn, test } from 'bun:test';
import { SSEventType } from '@workspace/lib/types/sse';
import { and, eq } from 'drizzle-orm';
import { member as memberSchema } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import {
    drainBackupJobs,
    getBackupJob,
    requireHomeSlotFree,
    startBackupJob,
    whenHomeSlotFree,
} from '../../lib/backup/jobs';
import { getServerConfig } from '../../lib/config/server-config';
import { ApiError } from '../../lib/core/errors';
import * as homeRelay from '../../lib/home/home-relay';
import { collectSSE, eventually, getTestContext } from '../setup';

type Poke = { jobId: string; ownerId: string };

// Per recipient: the poke fans out to every admin.
function pokesOf(calls: Parameters<typeof homeRelay.broadcastToHomes>[], recipient: string): Poke[] {
    const pokes: Poke[] = [];
    for (const [ownerIds, event] of calls) {
        if (![...ownerIds].includes(recipient)) continue;
        if (event.type !== SSEventType.BACKUP_JOB_UPDATED) continue;
        pokes.push({ jobId: event.jobId, ownerId: event.ownerId });
    }
    return pokes;
}

describe('Backup job pokes', () => {
    test('pokes when a job starts and when it ends, never on progress, which the panes poll for', async () => {
        const ctx = await getTestContext();
        const ownerId = `poke-owner-${crypto.randomUUID()}`;
        const spy = spyOn(homeRelay, 'broadcastToHomes').mockImplementation(() => {});
        const pokes = () => pokesOf(spy.mock.calls, ctx.alice.user.id);

        let jobId = '';
        try {
            const between = Promise.withResolvers<void>();
            const job = startBackupJob('backup', ownerId, ctx.alice.user.id, async (started, onProgress) => {
                jobId = started.id;
                for (let i = 0; i < 200; i++) onProgress('mount files', i, 200);
                await between.promise;
                for (let i = 0; i < 200; i++) onProgress('pack', i, 200);
                return 'artifact.tar.zst';
            });
            expect(job.state).toBe('running');
            await eventually(async () => (pokes().length > 0 ? true : undefined), 'the start poke');
            between.resolve();
            await drainBackupJobs();
            // Pokes land in the order they were sent: once a later job's two have, every poke of this one has too.
            const later = `poke-later-${crypto.randomUUID()}`;
            startBackupJob('backup', later, undefined, async () => 'later.tar.zst');
            await drainBackupJobs();
            await eventually(
                async () => (pokes().filter((poke) => poke.ownerId === later).length === 2 ? true : undefined),
                "the later job's two pokes",
            );

            expect(pokes().filter((poke) => poke.ownerId === ownerId)).toEqual([
                { jobId, ownerId },
                { jobId, ownerId },
            ]);
        } finally {
            spy.mockRestore();
        }

        expect(getBackupJob(jobId)?.progress).toEqual({ step: 'pack', done: 199, total: 200 });
    });

    test('pokes every admin, so a second one watching the same pane follows the job live', async () => {
        const ctx = await getTestContext();
        const orgId = getServerConfig()?.orgId;
        if (!orgId) throw new Error('server config not set');

        // A throwaway second admin. The role goes back to 'member' at the end: the auth database is
        // shared by the whole suite.
        const signUp = await auth.api.signUpEmail({
            body: {
                email: `backup-second-admin-${crypto.randomUUID()}@test.eigen.is`,
                password: 'testpassword123',
                name: 'Second Admin',
            },
        });
        const db = getAuthDrizzleDb();
        const membership = and(eq(memberSchema.userId, signUp.user.id), eq(memberSchema.organizationId, orgId));
        await db.update(memberSchema).set({ role: 'admin' }).where(membership);

        const sse = await collectSSE(signUp.user.id);
        try {
            const ownerId = `poke-owner-${crypto.randomUUID()}`;
            const job = startBackupJob('backup', ownerId, ctx.alice.user.id, async () => 'artifact.tar.zst');
            await drainBackupJobs();

            // The poke looks the admin list up before it sends, so it lands after the job settles.
            const pokes = await eventually(async () => {
                const heard = sse.events.flatMap((event) =>
                    event.type === SSEventType.BACKUP_JOB_UPDATED
                        ? [{ jobId: event.jobId, ownerId: event.ownerId }]
                        : [],
                );
                return heard.length === 2 ? heard : undefined;
            }, 'the start and end pokes');
            expect(pokes).toEqual([
                { jobId: job.id, ownerId },
                { jobId: job.id, ownerId },
            ]);
        } finally {
            sse.stop();
            await db.update(memberSchema).set({ role: 'member' }).where(membership);
        }
    });
});

describe('Backup job slot', () => {
    test("a per-home start refused by a running server backup is not told the server archive's name", async () => {
        const ownerId = `slot-owner-${crypto.randomUUID()}`;
        const spy = spyOn(homeRelay, 'broadcastToHomes').mockImplementation(() => {});
        const gate = Promise.withResolvers<void>();
        try {
            startBackupJob('server-backup', ownerId, undefined, async (started) => {
                started.artifact = 'server-manual-full-20260930-120000.tar';
                await gate.promise;
                return started.artifact;
            });
            const refuse = (kind: 'backup' | 'server-backup'): ApiError => {
                try {
                    startBackupJob(kind, ownerId, undefined, async () => 'never.tar');
                } catch (error) {
                    if (error instanceof ApiError) return error;
                    throw error;
                }
                throw new Error('the start was not refused');
            };

            const perHome = refuse('backup');
            expect(perHome.status).toBe(409);
            expect(perHome.message).not.toContain('server-manual');
            // The owner's second server backup still hears which one runs.
            expect(refuse('server-backup').message).toContain('server-manual-full-20260930-120000.tar');
        } finally {
            gate.resolve();
            await drainBackupJobs();
            spy.mockRestore();
        }
    });

    test('a job that has finished its work holds the slot for a route until it settles, as for a waiter', async () => {
        const ownerId = `slot-settle-${crypto.randomUUID()}`;
        const spy = spyOn(homeRelay, 'broadcastToHomes').mockImplementation(() => {});
        try {
            const job = startBackupJob('backup', ownerId, undefined, async () => 'settle.tar');
            // The job reads done a few microtasks before it has settled and let go of the slot.
            for (let tick = 0; tick < 100 && job.state === 'running'; tick++) await Promise.resolve();
            expect(job.state).toBe('done');
            expect(job.finishedAt).toBeUndefined();

            expect(() => requireHomeSlotFree(ownerId)).toThrow(/already running/);
            let waited = false;
            const waiter = whenHomeSlotFree(ownerId, () => {
                waited = true;
            });
            expect(waited).toBe(false);
            await waiter;
            expect(() => requireHomeSlotFree(ownerId)).not.toThrow();
        } finally {
            await drainBackupJobs();
            spy.mockRestore();
        }
    });
});
