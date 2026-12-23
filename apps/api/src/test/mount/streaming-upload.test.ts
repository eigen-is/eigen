import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { DrivePath } from '@workspace/lib/types/drive';
import { streamFilesToTemp } from '../../lib/drive/streaming';
import { getHome } from '../../lib/home';
import type { FakeS3Mount } from '../fault-storage-helpers';
import { createFakeS3Mount, removeFakeS3Mount } from '../fault-storage-helpers';
import { whileDiskFull } from '../full-disk-test-helpers';
import type { TestContext } from '../setup';
import {
    authedRequest,
    capUserDrive,
    driveGet,
    drivePost,
    driveUpload,
    driveUploadMultiple,
    firstMountId,
    getTestContext,
} from '../setup';
import { TEST_DATA_DIR } from '../test-env';
import { countLoopTurns, eventually } from '../wait-test-helpers';
import { webdavRequest } from '../webdav/setup';

describe('Streaming Upload', () => {
    let ctx: TestContext;
    let aliceMountId: string;
    let folderId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        aliceMountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
        const root = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, 'root');
        const folder = await drivePost(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            aliceMountId,
            `folder/${root.id}`,
            { folderName: `Streaming Tests ${crypto.randomUUID()}` },
        );
        folderId = folder.id;
    });

    test('upload preserves file content', async () => {
        const content = 'streaming upload test content';
        const file = new File([content], 'stream-test.txt', { type: 'text/plain' });
        const data = await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, folderId, file);

        expect(data.name).toBe('stream-test.txt');
        expect(data.size).toBe(content.length);
        expect(data.mimeType).toStartWith('text/plain');

        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${data.id}/download`,
        );
        const downloaded = new TextDecoder().decode(await res.arrayBuffer());
        expect(downloaded).toBe(content);
    });

    test('upload binary file preserves content', async () => {
        const bytes = new Uint8Array(1024);
        for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;
        const file = new File([bytes], 'binary.bin', { type: 'application/octet-stream' });
        const data = await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, folderId, file);

        expect(data.size).toBe(1024);

        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${data.id}/download`,
        );
        const downloaded = new Uint8Array(await res.arrayBuffer());
        expect(downloaded).toEqual(bytes);
    });

    test('duplicate filename gets unique name', async () => {
        const file1 = new File(['first'], 'duplicate.txt', { type: 'text/plain' });
        const file2 = new File(['second'], 'duplicate.txt', { type: 'text/plain' });

        const data1 = await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, folderId, file1);
        const data2 = await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, folderId, file2);

        expect(data1.name).toBe('duplicate.txt');
        expect(data2.name).toBe('duplicate (2).txt');
    });

    test('a quote in a filename stays, and a backslash or a line break becomes an underscore', async () => {
        const files = ['say "hi".txt', 'back\\slash.txt', 'Icon\r'].map((name) => new File(['x'], name));
        const { sessionToken, id: ownerId } = ctx.alice.user;
        const uploaded = await driveUploadMultiple(sessionToken, ownerId, aliceMountId, folderId, files);

        expect(uploaded.map(({ name }) => name)).toEqual(['say "hi".txt', 'back_slash.txt', 'Icon_']);
    });

    test('upload to non-existent folder returns 404', async () => {
        const file = new File(['test'], 'test.txt', { type: 'text/plain' });
        const formData = new FormData();
        formData.append('file', file);
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${aliceMountId}/file/nonexistent-folder-id`,
            {
                method: 'POST',
                body: formData,
            },
        );
        expect(res.status).toBe(404);
    });

    test('Bob cannot upload to Alice folder without permission', async () => {
        const file = new File(['unauthorized'], 'hack.txt', { type: 'text/plain' });
        const formData = new FormData();
        formData.append('file', file);
        const res = await authedRequest(
            ctx.bob.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${folderId}`,
            {
                method: 'POST',
                body: formData,
            },
        );
        expect(res.status).toBe(403);
    });

    test('empty request body returns 400', async () => {
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${folderId}`,
            {
                method: 'POST',
                headers: { 'content-type': 'multipart/form-data; boundary=----TestBoundary' },
                body: '------TestBoundary--\r\n',
            },
        );
        expect(res.status).toBe(400);
    });

    test('originalName stored in details', async () => {
        const file = new File(['test'], 'original-name.txt', { type: 'text/plain' });
        const data = await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, folderId, file);

        expect(data.details?.originalName).toBe('original-name.txt');
        const stored = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${data.id}`);
        expect(stored.details).toEqual(data.details);
    });

    test('upload multiple files in one request', async () => {
        const file1 = new File(['content one'], 'multi-1.txt', { type: 'text/plain' });
        const file2 = new File(['content two'], 'multi-2.txt', { type: 'text/plain' });
        const file3 = new File(['content three'], 'multi-3.txt', { type: 'text/plain' });

        const results = await driveUploadMultiple(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            aliceMountId,
            folderId,
            [file1, file2, file3],
        );

        expect(results).toHaveLength(3);
        expect(results[0].name).toBe('multi-1.txt');
        expect(results[1].name).toBe('multi-2.txt');
        expect(results[2].name).toBe('multi-3.txt');

        const contents = await driveGet<DrivePath[]>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            aliceMountId,
            `folder/${folderId}`,
        );
        const names = contents.map((c) => c.name);
        expect(names).toContain('multi-1.txt');
        expect(names).toContain('multi-2.txt');
        expect(names).toContain('multi-3.txt');
    });

    test('upload multiple files with duplicate names', async () => {
        const file1 = new File(['a'], 'same-name.txt', { type: 'text/plain' });
        const file2 = new File(['b'], 'same-name.txt', { type: 'text/plain' });

        const results = await driveUploadMultiple(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            aliceMountId,
            folderId,
            [file1, file2],
        );

        expect(results).toHaveLength(2);
        expect(results[0].name).toBe('same-name.txt');
        expect(results[1].name).toBe('same-name (2).txt');
    });

    test('upload exceeding the server max upload size returns 413', async () => {
        // Read-then-restore so the finally can't pin a stale default into the shared settings store.
        const before = await (await authedRequest(ctx.alice.user.sessionToken, '/settings/server')).json();
        const previousMax = before.quotas.maxUploadSizeMB;
        await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ quotas: { maxUploadSizeMB: 1 } }),
        });
        try {
            const file = new File(['x'.repeat(2 * 1024 * 1024)], 'over-limit.txt', { type: 'text/plain' });
            const formData = new FormData();
            formData.append('file', file);
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${folderId}`,
                { method: 'POST', body: formData },
            );
            expect(res.status).toBe(413);
            // The parser's MaxFileSizeExceededError mapping in streamFilesToTemp
            expect(await res.text()).toBe('Upload too large');
        } finally {
            await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ quotas: { maxUploadSizeMB: previousMax } }),
            });
        }
    });

    test('upload to a mount already at quota returns 507 before the body is read', async () => {
        // The quota shrinks to what the seed uses, so no room is left. The parser would let a file this tiny through,
        // so the 507 comes from the check before it.
        const seed = new File(['seed'], 'quota-seed.txt', { type: 'text/plain' });
        await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, folderId, seed);

        const home = await getHome(ctx.alice.user.id);
        const usedMB = home.drive.size(aliceMountId) / (1024 * 1024);
        const restore = await capUserDrive(ctx.alice.user.id, aliceMountId, usedMB);
        try {
            const file = new File(['tiny'], 'over-quota.txt', { type: 'text/plain' });
            const formData = new FormData();
            formData.append('file', file);
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${folderId}`,
                { method: 'POST', body: formData },
            );
            expect(res.status).toBe(507);
            expect(await res.text()).toBe('Not enough storage left');
        } finally {
            await restore();
        }
    });
});

describe('An upload of many small files', () => {
    const NAMES = Array.from({ length: 200 }, (_, i) => `${i}.txt`);
    let ctx: TestContext;
    const manyFiles = () => {
        const body = new FormData();
        for (const name of NAMES) body.append('file', new File([name], name, { type: 'text/plain' }));
        return new Request('http://localhost/upload', { method: 'POST', body });
    };

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    test('gives the event loop a turn after each file it reads', async () => {
        const { drive } = await getHome(ctx.alice.user.id);
        const [mount] = drive.getMounts();
        const turns = countLoopTurns();
        const files = await streamFilesToTemp(mount, manyFiles(), 1024).finally(turns.stop);
        await Promise.all(files.map(({ tempId }) => mount.cleanupTemp(tempId)));

        expect(files.map(({ fileName }) => fileName)).toEqual(NAMES);
        expect(turns.read()).toBeGreaterThanOrEqual(NAMES.length);
    });

    // A storage that answers at once never makes a file wait, so only the bound and its turn let the loop run.
    test('lands them a few at a time, in the order they came', async () => {
        const { drive, user } = await getHome(ctx.alice.user.id);
        const [mount] = drive.getMounts();
        const folderId = await mount.createFolder((await mount.getRootFolder()).id, crypto.randomUUID());
        const turns = countLoopTurns();
        const turnsAtWrite: number[] = [];
        const write = spyOn(mount.storage, 'write').mockImplementation(async () => {
            turnsAtWrite.push(turns.read());
            return 1;
        });
        try {
            const landed = await drive.uploadFiles(mount.id, folderId, manyFiles(), 1024, user);
            expect(landed.map(({ name }) => name)).toEqual(NAMES);
        } finally {
            write.mockRestore();
            turns.stop();
        }
        await mount.backgroundDone();

        const writesPerTurn = Map.groupBy(turnsAtWrite, (turn) => turn);
        expect(turnsAtWrite).toHaveLength(NAMES.length);
        // This pins that there is a bound, not its value.
        const mostInOneTurn = Math.max(...[...writesPerTurn.values()].map((writes) => writes.length));
        expect(mostInOneTurn).toBeLessThanOrEqual(NAMES.length / 4);
    });
});

// On an s3 mount nothing else would notice: the bucket takes whatever the temp file holds.
describe('An upload on a full disk', () => {
    const FREE = 4 * 1024 * 1024;
    const tooBig = () => new File([new Uint8Array(6 * 1024 * 1024)], 'too-big.bin');
    let ctx: TestContext;
    let s3: FakeS3Mount;
    // The thumbnail job removes the temp file of an upload that landed, and `previews` is a folder of its own.
    const tempFilesGone = () =>
        eventually(() => readdirSync(s3.mount.tmpDir).every((name) => name === 'previews'), 'an empty tmp folder');

    beforeAll(async () => {
        ctx = await getTestContext();
        const id = `full-disk-${crypto.randomUUID()}`;
        s3 = await createFakeS3Mount(await getHome(ctx.alice.user.id), join(TEST_DATA_DIR, id), id);
    });
    afterAll(() => removeFakeS3Mount(s3));

    test('leaves none of its files and no temp file', async () => {
        const { sessionToken, id: ownerId } = ctx.alice.user;
        const root = await s3.mount.getRootFolder();
        const folder = await drivePost(sessionToken, ownerId, s3.mount.id, `folder/${root.id}`, { folderName: 'full' });
        const body = new FormData();
        body.append('file', new File(['fits'], 'fits.txt'));
        body.append('file', tooBig());
        const res = await whileDiskFull(FREE, () =>
            authedRequest(sessionToken, `/drive/${ownerId}/${s3.mount.id}/file/${folder.id}`, { method: 'POST', body }),
        );
        expect(res.status).toBe(500);
        expect(await driveGet<DrivePath[]>(sessionToken, ownerId, s3.mount.id, `folder/${folder.id}`)).toEqual([]);
        await tempFilesGone();
    });

    test('that overwrites a file leaves the old one whole', async () => {
        const { email, id: ownerId } = ctx.alice.user;
        const href = `/webdav/${ownerId}/${s3.mount.id}/${crypto.randomUUID()}.txt`;
        expect((await webdavRequest(email, 'PUT', href, { body: 'old bytes' })).status).toBe(201);
        const before = await webdavRequest(email, 'GET', href);

        const res = await whileDiskFull(FREE, () => webdavRequest(email, 'PUT', href, { body: tooBig() }));
        expect(res.status).toBe(500);
        const after = await webdavRequest(email, 'GET', href);
        expect(await after.text()).toBe('old bytes');
        expect(after.headers.get('ETag')).toBe(before.headers.get('ETag'));
        await tempFilesGone();
    });
});
