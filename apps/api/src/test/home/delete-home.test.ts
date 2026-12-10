import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { join } from 'node:path';
import { PRE_RESTORE_SUFFIX } from '@workspace/lib/validation';
import { getBackupJob } from '../../lib/backup/jobs';
import { evictHome, getHome } from '../../lib/home/get-home';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import type { TestContext, TestUser } from '../setup';
import {
    assertJson,
    authedRequest,
    createTestUser,
    eventually,
    getTestContext,
    rejectionOf,
    TEST_DATA_DIR,
} from '../setup';

// Enough files that a delete of the folder spans many turns of the event loop, few enough to stay fast.
const FILES = 3_000;

// A deletion removes the home folder and its safety copies while the server keeps answering. Its mark, set before the
// evict, keeps out every other hand on that folder until better-auth has deleted the owner's row.
describe('Deleting a home', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    async function homeOnDisk(email: string): Promise<{ user: TestUser; homeDir: string }> {
        const user = await createTestUser(email, 'testpassword123', 'Delete Home');
        await getHome(user.id);
        await evictHome(user.id);
        return { user, homeDir: join(TEST_DATA_DIR, 'home', user.id) };
    }

    function filesIn(dir: string): number {
        try {
            return readdirSync(dir).length;
        } catch {
            return 0;
        }
    }

    test('lets the event loop turn while a large folder goes', async () => {
        const { user, homeDir } = await homeOnDisk('delete-home-loop@test.eigen.is');
        const mail = join(homeDir, 'mail-files');
        mkdirSync(mail);
        for (let i = 0; i < FILES; i++) writeFileSync(join(mail, `${i}.eml`), 'x');

        let settled = false;
        const deleting = deleteUserCompletely(user.id).finally(() => {
            settled = true;
        });
        const seen: number[] = [];
        while (!settled) {
            await new Promise((resolve) => setImmediate(resolve));
            seen.push(filesIn(mail));
        }
        await deleting;

        expect(existsSync(homeDir)).toBe(false);
        expect(seen.some((left) => left > 0 && left < FILES)).toBe(true);
    });

    test('keeps out an open, a restore and a safety-copy delete while the folder goes', async () => {
        const { user, homeDir } = await homeOnDisk('delete-home-marks@test.eigen.is');
        const copyName = `${user.id}${PRE_RESTORE_SUFFIX}20200101-000000`;
        const copyDir = join(TEST_DATA_DIR, 'home', copyName);
        cpSync(homeDir, copyDir, { recursive: true });

        const { promise: held, resolve: release } = Promise.withResolvers<void>();
        let reached = false;
        const rm = fsp.rm;
        const gate = spyOn(fsp, 'rm').mockImplementation(async (path, options) => {
            if (path === homeDir) {
                reached = true;
                await held;
            }
            return rm(path, options);
        });
        const admin = ctx.alice.user.sessionToken;
        let deleting: Promise<void> | undefined;
        try {
            deleting = deleteUserCompletely(user.id);
            await eventually(async () => reached || undefined, 'the delete of the home folder');

            expect(await rejectionOf(getHome(user.id))).toMatchObject({ status: 404 });

            const restore = await authedRequest(admin, `/admin/backup/safety/${user.id}/${copyName}/restore`, {
                method: 'POST',
            });
            const { jobId } = await assertJson<{ jobId: string }>(restore);
            const job = await eventually(async () => {
                const found = getBackupJob(jobId);
                return found?.state === 'running' ? undefined : found;
            }, 'the restore to end');
            expect(job).toMatchObject({ state: 'failed', error: 'A deletion of this home is running' });

            const copyDelete = await authedRequest(admin, `/admin/backup/safety/${user.id}/${copyName}`, {
                method: 'DELETE',
            });
            expect(copyDelete.status).toBe(409);
            expect(existsSync(copyDir)).toBe(true);
        } finally {
            release();
            gate.mockRestore();
            await deleting;
        }

        expect(existsSync(homeDir)).toBe(false);
        expect(existsSync(copyDir)).toBe(false);
    });
});
