import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { join } from 'node:path';
import { PRE_RESTORE_SUFFIX } from '@workspace/lib/validation';
import { eventLoopTurn } from '../../lib/core';
import { evictHome, getHome } from '../../lib/home/get-home';
import { sizeUserHome } from '../../lib/home/home-jobs';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestContext, TestUser } from '../setup';
import { authedRequest, freshUser, getTestContext } from '../setup';
import { TEST_DATA_DIR } from '../test-env';
import { eventually } from '../wait-test-helpers';

// Enough files that a delete of the folder spans many turns of the event loop, few enough to stay fast.
const FILES = 3_000;

// A deletion moves the home folder and its safety copies out of every reader's way at once, then removes them while
// the server keeps answering.
describe('Deleting a home', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    async function homeOnDisk(name: string): Promise<{ user: TestUser; homeDir: string }> {
        const user = await freshUser(name);
        const home = await getHome(user.id);
        const root = await home.drive.getRootFolder('default');
        if (!root) throw new Error('The default mount has no root folder');
        await home.drive.createFileFromData(
            'default',
            root.id,
            'note.txt',
            'text/plain',
            Buffer.from('bytes'),
            home.user,
        );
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

    function treeOf(dir: string): string[] {
        return readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort();
    }

    // Holds the removal of the first folder the delete removes until `release`, and says which folder that is.
    function holdFirstRemoval(): {
        removing: () => { path: string } | undefined;
        release: () => void;
        restore: () => void;
    } {
        const { promise: held, resolve: release } = Promise.withResolvers<void>();
        let removing: { path: string } | undefined;
        const rm = fsp.rm;
        const gate = spyOn(fsp, 'rm').mockImplementation(async (path, options) => {
            if (removing === undefined && typeof path === 'string') {
                removing = { path };
                await held;
            }
            return rm(path, options);
        });
        return { removing: () => removing, release, restore: () => gate.mockRestore() };
    }

    test('lets the event loop turn while a large folder goes', async () => {
        const { user, homeDir } = await homeOnDisk('delete-home-loop');
        mkdirSync(join(homeDir, 'mail-files'));
        for (let i = 0; i < FILES; i++) writeFileSync(join(homeDir, 'mail-files', `${i}.eml`), 'x');

        const gate = holdFirstRemoval();
        let settled = false;
        const deleting = deleteUserCompletely(user.id).finally(() => {
            settled = true;
        });
        try {
            const { path: removing } = await eventually(async () => gate.removing(), 'the delete of the home folder');
            gate.release();
            const seen: number[] = [];
            while (!settled) {
                await eventLoopTurn();
                seen.push(filesIn(join(removing, 'mail-files')));
            }
            expect(seen.some((left) => left > 0 && left < FILES)).toBe(true);
        } finally {
            gate.release();
            gate.restore();
            await deleting;
        }
        expect(existsSync(homeDir)).toBe(false);
    });

    test('a reader of the home folder finds nothing to open while the folder goes', async () => {
        const { user, homeDir } = await homeOnDisk('delete-home-reader');
        expect((await sizeUserHome(user.id)).drive.default.used).toBeGreaterThan(0);

        const gate = holdFirstRemoval();
        const deleting = deleteUserCompletely(user.id);
        try {
            const { path: removing } = await eventually(async () => gate.removing(), 'the delete of the home folder');
            const before = treeOf(removing);

            expect((await sizeUserHome(user.id)).drive.default.used).toBe(0);
            expect(treeOf(removing)).toEqual(before);
        } finally {
            gate.release();
            gate.restore();
            await deleting;
        }
        expect(existsSync(homeDir)).toBe(false);
    });

    test('an open, a restore and a safety-copy delete during the removal find nothing', async () => {
        const { user, homeDir } = await homeOnDisk('delete-home-marks');
        const copyName = `${user.id}${PRE_RESTORE_SUFFIX}20200101-000000`;
        const copyDir = join(TEST_DATA_DIR, 'home', copyName);
        cpSync(homeDir, copyDir, { recursive: true });

        const gate = holdFirstRemoval();
        const admin = ctx.alice.user.sessionToken;
        const deleting = deleteUserCompletely(user.id);
        try {
            await eventually(async () => gate.removing(), 'the delete of the home folder');

            expect(await rejectionOf(getHome(user.id))).toMatchObject({ status: 404 });
            const restore = await authedRequest(admin, `/admin/backup/safety/${user.id}/${copyName}/restore`, {
                method: 'POST',
            });
            expect(restore.status).toBe(404);
            const copyDelete = await authedRequest(admin, `/admin/backup/safety/${user.id}/${copyName}`, {
                method: 'DELETE',
            });
            expect(copyDelete.status).toBe(404);
        } finally {
            gate.release();
            gate.restore();
            await deleting;
        }

        expect(existsSync(homeDir)).toBe(false);
        expect(existsSync(copyDir)).toBe(false);
    });
});
