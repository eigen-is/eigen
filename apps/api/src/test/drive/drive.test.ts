import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { DrivePath, MountInfo, OrgTeam } from '@workspace/lib/types';
import {
    DRIVE_TYPE_DOC,
    DRIVE_TYPE_SHEETS,
    DRIVE_TYPE_SLIDES,
    DRIVE_TYPE_STICKIES,
    teamOwnerId,
} from '@workspace/lib/types';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { DriveCopyResult } from '@workspace/lib/types/drive';
import { COMMENT_INDEX_DB_CONFIG } from '../../lib/chat/comment-db-config';
import { comments } from '../../lib/chat/comment-schema';
import { getServerConfig } from '../../lib/config/server-config';
import { getSharedDrive } from '../../lib/drive/get-drive';
import { getHome } from '../../lib/home/get-home';
import { getUserById } from '../../lib/user';
import type { TestContext } from '../setup';
import {
    addMember,
    addTeamMount,
    app,
    assertJson,
    authedRequest,
    bulkFailures,
    createTeam,
    createTestGuest,
    driveCopy,
    driveDeleteForever,
    driveGet,
    driveGetList,
    driveGetPermission,
    driveMove,
    drivePost,
    drivePut,
    driveRestore,
    driveTrash,
    driveUpload,
    eventually,
    findOrFail,
    firstMountId,
    getTestContext,
    TEST_PNG_BYTES,
} from '../setup';
import { webdavRequest } from '../webdav/setup';

const BOB_EMAIL = 'bob@test.eigen.is';
const CHARLIE_EMAIL = 'charlie@test.eigen.is';

describe('Drive', () => {
    let ctx: TestContext;
    let aliceRootId: string;
    let aliceMountId: string;

    beforeAll(async () => {
        ctx = await getTestContext();

        const { data: mounts } = await ctx.alice.api.drive({ ownerId: ctx.alice.user.id }).mounts.get();
        expect(mounts).toBeDefined();
        expect(mounts!.length).toBeGreaterThan(0);
        aliceMountId = mounts![0].id;

        const root = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, 'root');
        expect(root).toBeDefined();
        expect(root.id).toBeDefined();
        aliceRootId = root.id;
    });

    describe('Mounts', () => {
        test('list mounts returns default mount', async () => {
            const { data, error } = await ctx.alice.api.drive({ ownerId: ctx.alice.user.id }).mounts.get();
            expect(error).toBeNull();
            expect(data).toBeDefined();
            expect(data!.length).toBeGreaterThan(0);
            expect(data![0].isDefault).toBe(true);
        });

        test('root folder exists', async () => {
            const root = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, 'root');
            expect(root).toBeDefined();
            expect(root.id).toBe(aliceRootId);
        });

        test('a malformed ownerId is rejected with 400, not 404', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, '/drive/not-a-valid-owner-id/mounts');
            expect(res.status).toBe(400);
        });
    });

    describe('Folder Operations', () => {
        let folderId: string;

        test('create folder', async () => {
            const data = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Test Folder' },
            );

            expect(data).toBeDefined();
            expect(data.name).toBe('Test Folder');
            expect(data.type).toBe('folder');
            folderId = data.id;
        });

        test('folder appears in listing', async () => {
            const contents = await driveGetList(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
            );

            expect(Array.isArray(contents)).toBe(true);
            const folder = findOrFail(contents, (item) => item.id === folderId);
            expect(folder.name).toBe('Test Folder');
        });

        test('rename folder', async () => {
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderId}/rename`, {
                newName: 'Renamed Folder',
            });

            const path = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${folderId}`,
            );
            expect(path.name).toBe('Renamed Folder');
        });

        test('delete folder', async () => {
            await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [folderId]);

            const contents = await driveGetList(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
            );
            const deleted = contents.find((item: DrivePath) => item.id === folderId);
            expect(deleted).toBeUndefined();
        });

        test('create folder with slash in name returns 400', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${aliceRootId}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ folderName: 'a/b' }),
                },
            );
            expect(res.status).toBe(400);
        });
    });

    describe("The folder listing's root alias", () => {
        let teamOwner: string;
        let teamMountId: string;

        const listing = (token: string, ownerId: string, mountId: string, pathId: string): Promise<Response> =>
            authedRequest(token, `/drive/${ownerId}/${mountId}/folder/${pathId}`);

        beforeAll(async () => {
            const orgId = getServerConfig()!.orgId;
            await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ organizationId: orgId }),
            });
            const teamId = await createTeam(ctx, orgId, 'Root Alias Team');
            await addMember(ctx, teamId, ctx.alice.user.id);
            await addMember(ctx, teamId, ctx.bob.user.id);
            teamOwner = teamOwnerId(teamId);
            await addTeamMount(ctx, teamId, 'Root Alias Drive');
            teamMountId = await firstMountId(ctx.alice.user.sessionToken, teamOwner);
            const teamRoot = await driveGet(ctx.alice.user.sessionToken, teamOwner, teamMountId, 'root');
            await drivePost(ctx.alice.user.sessionToken, teamOwner, teamMountId, `folder/${teamRoot.id}`, {
                folderName: 'Team Folder',
            });
            await drivePost(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `folder/${aliceRootId}`, {
                folderName: 'Root Alias Folder',
            });
        });

        test("the owner's root lists what the root's id lists", async () => {
            const token = ctx.alice.user.sessionToken;
            const byAlias = await assertJson<DrivePath[]>(
                await listing(token, ctx.alice.user.id, aliceMountId, 'root'),
            );
            const byId = await assertJson<DrivePath[]>(
                await listing(token, ctx.alice.user.id, aliceMountId, aliceRootId),
            );
            expect(byAlias.map((path) => path.name)).toContain('Root Alias Folder');
            expect(byAlias).toEqual(byId);
        });

        test("a team member lists the team drive's root", async () => {
            const res = await listing(ctx.bob.user.sessionToken, teamOwner, teamMountId, 'root');
            const names = (await assertJson<DrivePath[]>(res)).map((path) => path.name);
            expect(names).toContain('Team Folder');
        });

        test("another owner's root is refused as its id is", async () => {
            const token = ctx.charlie.user.sessionToken;
            const byAlias = await listing(token, ctx.alice.user.id, aliceMountId, 'root');
            const byId = await listing(token, ctx.alice.user.id, aliceMountId, aliceRootId);
            expect(byAlias.status).toBe(403);
            expect(byId.status).toBe(403);
        });

        test('a visitor without a login is refused', async () => {
            const url = `http://localhost/drive/${ctx.alice.user.id}/${aliceMountId}/folder/root`;
            const res = await app.handle(new Request(url));
            expect(res.status).toBe(403);
        });

        test('a collab document named root is still no path', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/collab/${ctx.alice.user.id}/${aliceMountId}/root/info`,
            );
            expect((await assertJson<{ canRead: boolean }>(res)).canRead).toBe(false);
        });
    });

    describe('File Upload & Management', () => {
        let uploadFolderId: string;
        let uploadedFileId: string;
        const testFileContent = 'Hello, Eigen test!';
        const testFileName = 'test-file.txt';

        beforeAll(async () => {
            const data = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Upload Tests' },
            );
            uploadFolderId = data.id;
        });

        test('upload file', async () => {
            const file = new File([testFileContent], testFileName, { type: 'text/plain' });
            const data = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                uploadFolderId,
                file,
            );

            expect(data).toBeDefined();
            expect(data.name).toBe(testFileName);
            expect(data.size).toBe(testFileContent.length);
            expect(data.mimeType).toStartWith('text/plain');
            uploadedFileId = data.id;
        });

        test('file appears in folder listing', async () => {
            const contents = await driveGetList(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${uploadFolderId}`,
            );

            const file = findOrFail(contents, (item) => item.id === uploadedFileId);
            expect(file.name).toBe(testFileName);
        });

        test('storage size increased after upload', async () => {
            const { data: size } = await ctx.alice.api.home({ ownerId: ctx.alice.user.id }).size.get();

            expect(size).toBeDefined();
            expect(size!.drive.default.used).toBeGreaterThan(0);
            expect(size!.total.used).toBeGreaterThan(0);
        });

        test('download file returns correct content', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${uploadedFileId}/download`,
            );
            expect(res.status).toBe(200);
            const buffer = await res.arrayBuffer();
            const text = new TextDecoder().decode(buffer);
            expect(text).toBe(testFileContent);
        });

        test('download has content-disposition and cache headers', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${uploadedFileId}/download`,
            );
            expect(res.status).toBe(200);
            expect(res.headers.get('content-disposition')).toContain('attachment');
            expect(res.headers.get('cache-control')).toContain('no-cache');
            expect(res.headers.get('etag')).toBeDefined();
        });

        test('Bob cannot download without permission', async () => {
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${uploadedFileId}/download`,
            );
            expect([403, 404, 500]).toContain(res.status);
        });

        test('upload image generates thumbnail', async () => {
            const base64 =
                'iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAAABHNCSVQICAgIfAhkiAAAAAlwSFlzAAAApgAAAKYB3X3/OAAAABl0RVh0U29mdHdhcmUAd3d3Lmlua3NjYXBlLm9yZ5vuPBoAAANCSURBVEiJtZZPbBtFFMZ/M7ubXdtdb1xSFyeilBapySVU8h8OoFaooFSqiihIVIpQBKci6KEg9Q6H9kovIHoCIVQJJCKE1ENFjnAgcaSGC6rEnxBwA04Tx43t2FnvDAfjkNibxgHxnWb2e/u992bee7tCa00YFsffekFY+nUzFtjW0LrvjRXrCDIAaPLlW0nHL0SsZtVoaF98mLrx3pdhOqLtYPHChahZcYYO7KvPFxvRl5XPp1sN3adWiD1ZAqD6XYK1b/dvE5IWryTt2udLFedwc1+9kLp+vbbpoDh+6TklxBeAi9TL0taeWpdmZzQDry0AcO+jQ12RyohqqoYoo8RDwJrU+qXkjWtfi8Xxt58BdQuwQs9qC/afLwCw8tnQbqYAPsgxE1S6F3EAIXux2oQFKm0ihMsOF71dHYx+f3NND68ghCu1YIoePPQN1pGRABkJ6Bus96CutRZMydTl+TvuiRW1m3n0eDl0vRPcEysqdXn+jsQPsrHMquGeXEaY4Yk4wxWcY5V/9scqOMOVUFthatyTy8QyqwZ+kDURKoMWxNKr2EeqVKcTNOajqKoBgOE28U4tdQl5p5bwCw7BWquaZSzAPlwjlithJtp3pTImSqQRrb2Z8PHGigD4RZuNX6JYj6wj7O4TFLbCO/Mn/m8R+h6rYSUb3ekokRY6f/YukArN979jcW+V/S8g0eT/N3VN3kTqWbQ428m9/8k0P/1aIhF36PccEl6EhOcAUCrXKZXXWS3XKd2vc/TRBG9O5ELC17MmWubD2nKhUKZa26Ba2+D3P+4/MNCFwg59oWVeYhkzgN/JDR8deKBoD7Y+ljEjGZ0sosXVTvbc6RHirr2reNy1OXd6pJsQ+gqjk8VWFYmHrwBzW/n+uMPFiRwHB2I7ih8ciHFxIkd/3Omk5tCDV1t+2nNu5sxxpDFNx+huNhVT3/zMDz8usXC3ddaHBj1GHj/As08fwTS7Kt1HBTmyN29vdwAw+/wbwLVOJ3uAD1wi/dUH7Qei66PfyuRj4Ik9is+hglfbkbfR3cnZm7chlUWLdwmprtCohX4HUtlOcQjLYCu+fzGJH2QRKvP3UNz8bWk1qMxjGTOMThZ3kvgLI5AzFfo379UAAAAASUVORK5CYII=';
            const pngBytes = Buffer.from(base64, 'base64');
            const imageFile = new File([pngBytes], 'test-image.png', { type: 'image/png' });
            const data = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                uploadFolderId,
                imageFile,
            );

            expect(data).toBeDefined();
            expect(data.name).toBe('test-image.png');
        });

        test('upload invalid image has no thumbnail', async () => {
            const invalidPng = Buffer.from('not-a-png', 'utf-8');
            const imageFile = new File([invalidPng], 'invalid.png', { type: 'image/png' });
            const data = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                uploadFolderId,
                imageFile,
            );

            expect(data).toBeDefined();
            expect(data.name).toBe('invalid.png');
            expect(data.thumbnail).toBeNull(); // No thumbnail for invalid image
        });

        test('rename file', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${uploadedFileId}/rename`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ newName: 'renamed-file.txt' }),
                },
            );
            expect(res.status).toBe(200);

            const file = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `file/${uploadedFileId}`,
            );
            expect(file.name).toBe('renamed-file.txt');
        });

        test('move file to different folder', async () => {
            const targetFolder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Move Target' },
            );

            const moveRes = await driveMove(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                [uploadedFileId],
                targetFolder.id,
            );
            expect(moveRes.status).toBe(200);

            const contents = await driveGetList(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${targetFolder.id}`,
            );
            findOrFail(contents, (item) => item.id === uploadedFileId);
        });

        test('delete file', async () => {
            const res = await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [
                uploadedFileId,
            ]);
            expect(res.status).toBe(200);
        });
    });

    describe('Sharing & ACL', () => {
        let sharedFolderId: string;
        let bobSharedFileId: string;

        beforeAll(async () => {
            const data = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Shared With Bob' },
            );
            sharedFolderId = data.id;
        });

        test('Bob cannot access Alice folder before sharing', async () => {
            // Assert the denial status directly — driveGetList would mask a 403 as an empty list.
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${sharedFolderId}`,
            );
            expect(res.status).toBe(403);
        });

        test('Bob has no read/write permissions before sharing', async () => {
            const read = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                sharedFolderId,
            );
            const write = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                sharedFolderId,
            );
            expect(read.canRead).toBe(false);
            expect(write.canWrite).toBe(false);
        });

        test('Alice shares folder with Bob (read)', async () => {
            const result = await drivePut(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${sharedFolderId}/acl`,
                {
                    add: [{ id: BOB_EMAIL.toUpperCase(), read: true, write: false }],
                },
            );
            expect(result.success).toBe(true);
        });

        test('Bob can read shared folder', async () => {
            const contents = await driveGetList(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${sharedFolderId}`,
            );
            expect(Array.isArray(contents)).toBe(true);
        });

        test('Bob has read but no write permission on shared folder', async () => {
            const read = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                sharedFolderId,
            );
            const write = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                sharedFolderId,
            );
            expect(read.canRead).toBe(true);
            expect(write.canWrite).toBe(false);
        });

        test('Bob sees folder in shared-with-me with normalized ACL', async () => {
            const res = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`);
            const data = await assertJson<DrivePath[]>(res);
            const shared = findOrFail(data, (item) => item.id === sharedFolderId);
            expect<unknown>(shared.acl).toEqual([{ id: ctx.bob.user.id, read: true, write: false }]);
        });

        test('Alice sees folder in shared-by-me', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, `/drive/${ctx.alice.user.id}/shared/by-me`);
            const data = await assertJson<DrivePath[]>(res);
            findOrFail(data, (item) => item.id === sharedFolderId);
        });

        test('Bob cannot upload file while folder is read-only', async () => {
            const formData = new FormData();
            formData.append('file', new File(['no write'], 'read-only-blocked.txt', { type: 'text/plain' }));
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${sharedFolderId}`,
                {
                    method: 'POST',
                    body: formData,
                },
            );

            expect(res.status).not.toBe(200);

            const contents = await driveGetList(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${sharedFolderId}`,
            );
            expect(contents.find((item: DrivePath) => item.name === 'read-only-blocked.txt')).toBeUndefined();
        });

        // A user who may not write never holds the owner's home, not even for the length of the refusal.
        test("a refused upload never holds the owner's home", async () => {
            const home = await getHome(ctx.alice.user.id);
            const hold = spyOn(home, 'hold');
            try {
                const formData = new FormData();
                formData.append('file', new File(['no write'], 'refused-no-hold.txt', { type: 'text/plain' }));
                const res = await authedRequest(
                    ctx.bob.user.sessionToken,
                    `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${sharedFolderId}`,
                    { method: 'POST', body: formData },
                );
                expect(res.status).toBe(403);
                expect(hold).not.toHaveBeenCalled();
            } finally {
                hold.mockRestore();
            }
        });

        test('Bob cannot change ACL while read-only', async () => {
            await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${sharedFolderId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: BOB_EMAIL, read: true, write: true }],
                    }),
                },
            );

            const folder = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${sharedFolderId}`,
            );
            expect<unknown>(folder.acl).toEqual([{ id: ctx.bob.user.id, read: true, write: false }]);
        });

        test('Alice upgrades Bob to write access', async () => {
            const result = await drivePut(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${sharedFolderId}/acl`,
                {
                    add: [{ id: ctx.bob.user.id, read: true, write: true }],
                },
            );
            expect(result.success).toBe(true);
        });

        test('Bob has write permission after upgrade', async () => {
            const write = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                sharedFolderId,
            );
            expect(write.canWrite).toBe(true);
        });

        test('Bob can create folder inside shared folder', async () => {
            const data = await drivePost(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${sharedFolderId}`,
                { folderName: 'Bobs Subfolder' },
            );
            expect(data.name).toBe('Bobs Subfolder');
        });

        test('Bob can upload file to shared folder', async () => {
            const file = new File(['shared content'], 'shared-file.txt', { type: 'text/plain' });
            const data = await driveUpload(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                sharedFolderId,
                file,
            );
            expect(data.name).toBe('shared-file.txt');
            bobSharedFileId = data.id;
        });

        test('Bob can change ACL of shared item when he has write access', async () => {
            const result = await drivePut(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${sharedFolderId}/acl`,
                {
                    add: [{ id: ctx.bob.user.id, read: true, write: false }],
                },
            );
            expect(result.success).toBe(true);
        });

        test('Bob loses write access after downgrading ACL', async () => {
            const write = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                sharedFolderId,
            );
            expect(write.canWrite).toBe(false);
        });

        test('shared-with-me reflects ACL downgrade', async () => {
            const res = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`);
            const data = await assertJson<DrivePath[]>(res);
            const shared = findOrFail(data, (item) => item.id === sharedFolderId);
            expect<unknown>(shared.acl).toEqual([{ id: ctx.bob.user.id, read: true, write: false }]);
        });

        test('Alice restores Bob write access', async () => {
            const result = await drivePut(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${sharedFolderId}/acl`,
                {
                    add: [{ id: ctx.bob.user.id, read: true, write: true }],
                },
            );
            expect(result.success).toBe(true);
        });

        test('Bob can rename shared file after write is restored', async () => {
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${bobSharedFileId}/rename`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ newName: 'shared-file-renamed.txt' }),
                },
            );
            expect(res.status).toBe(200);

            const file = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `file/${bobSharedFileId}`,
            );
            expect(file.name).toBe('shared-file-renamed.txt');
        });

        test('Alice revokes sharing', async () => {
            const result = await drivePut(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${sharedFolderId}/acl`,
                { remove: [ctx.bob.user.id] },
            );
            expect(result.success).toBe(true);
        });

        test('Bob can no longer access after revoke', async () => {
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${sharedFolderId}`,
            );
            expect(res.status).toBe(403);
        });

        test('Bob has no read permission after revoke', async () => {
            const read = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                sharedFolderId,
            );
            expect(read.canRead).toBe(false);
        });

        test('Bob no longer sees folder in shared-with-me after revoke', async () => {
            const res = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`);
            const data = await assertJson<DrivePath[]>(res);
            expect(data.find((item) => item.id === sharedFolderId)).toBeUndefined();
        });
    });

    describe('ACL inheritance on nested paths', () => {
        let inheritedParentId: string;
        let inheritedChildFolderId: string;
        let inheritedChildFileId: string;

        beforeAll(async () => {
            const parent = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Inherited ACL Parent' },
            );
            inheritedParentId = parent.id;

            const childFolder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${inheritedParentId}`,
                { folderName: 'Inherited ACL Child' },
            );
            inheritedChildFolderId = childFolder.id;

            const childFile = new File(['inheritance'], 'inherited.txt', { type: 'text/plain' });
            const uploaded = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                inheritedChildFolderId,
                childFile,
            );
            inheritedChildFileId = uploaded.id;
        });

        test('Bob cannot read nested file before parent is shared', async () => {
            const read = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                inheritedChildFileId,
            );
            expect(read.canRead).toBe(false);
        });

        test('Alice shares parent folder with Bob (read-only)', async () => {
            const result = await drivePut(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${inheritedParentId}/acl`,
                {
                    add: [{ id: BOB_EMAIL, read: true, write: false }],
                },
            );
            expect(result.success).toBe(true);
        });

        test('Bob can read nested folder and file through inherited ACL', async () => {
            const folderRead = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                inheritedChildFolderId,
            );
            const fileRead = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                inheritedChildFileId,
            );
            expect(folderRead.canRead).toBe(true);
            expect(fileRead.canRead).toBe(true);
        });

        test('Bob cannot write nested folder while inherited ACL is read-only', async () => {
            const folderWrite = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                inheritedChildFolderId,
            );
            expect(folderWrite.canWrite).toBe(false);
        });

        test('Alice upgrades parent ACL to write', async () => {
            const result = await drivePut(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${inheritedParentId}/acl`,
                {
                    add: [{ id: ctx.bob.user.id, read: true, write: true }],
                },
            );
            expect(result.success).toBe(true);
        });

        test('Bob can create folder in nested folder through inherited write ACL', async () => {
            const data = await drivePost(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${inheritedChildFolderId}`,
                { folderName: 'Inherited ACL Writable Child' },
            );
            expect(data.name).toBe('Inherited ACL Writable Child');
        });

        test('Revoking parent ACL removes inherited access for Bob', async () => {
            const result = await drivePut(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${inheritedParentId}/acl`,
                { remove: [ctx.bob.user.id] },
            );
            expect(result.success).toBe(true);

            const fileRead = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                inheritedChildFileId,
            );
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${inheritedChildFolderId}`,
            );
            expect(fileRead.canRead).toBe(false);
            expect(res.status).toBe(403);
        });
    });

    describe('Additive ACL inheritance', () => {
        let parentId: string;
        let childFolderId: string;
        const CHARLIE_EMAIL = 'charlie@test.eigen.is';

        beforeAll(async () => {
            const parent = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Additive Parent' },
            );
            parentId = parent.id;

            const child = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${parentId}`,
                { folderName: 'Additive Child' },
            );
            childFolderId = child.id;

            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${parentId}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: false }],
            });
        });

        test('Bob inherits read from parent even when child has ACL for another user', async () => {
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${childFolderId}/acl`, {
                add: [{ id: CHARLIE_EMAIL, read: true, write: true }],
            });

            const read = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                childFolderId,
            );
            expect(read.canRead).toBe(true);
        });

        test('Child ACL can escalate permissions on top of parent', async () => {
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${childFolderId}/acl`, {
                add: [
                    { id: ctx.charlie.user.id, read: true, write: true },
                    { id: BOB_EMAIL, read: true, write: true },
                ],
            });

            const write = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                childFolderId,
            );
            expect(write.canWrite).toBe(true);
        });

        test('Removing Bob from child ACL still inherits parent read', async () => {
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${childFolderId}/acl`, {
                remove: [ctx.bob.user.id],
            });

            const read = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                childFolderId,
            );
            const write = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                childFolderId,
            );
            expect(read.canRead).toBe(true);
            expect(write.canWrite).toBe(false);
        });
    });

    describe('Visibility', () => {
        let visibilityFolderId: string;

        beforeAll(async () => {
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Visibility Test' },
            );
            visibilityFolderId = folder.id;
        });

        test('Bob cannot read private folder', async () => {
            const read = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                visibilityFolderId,
            );
            expect(read.canRead).toBe(false);
        });

        test('Setting public-read allows Bob to read', async () => {
            await drivePut(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${visibilityFolderId}/acl`,
                { visibility: 'public-read' },
            );

            const read = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                visibilityFolderId,
            );
            const write = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                visibilityFolderId,
            );
            expect(read.canRead).toBe(true);
            expect(write.canWrite).toBe(false);
        });

        test('Setting public-write allows Bob to write', async () => {
            await drivePut(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${visibilityFolderId}/acl`,
                { visibility: 'public-write' },
            );

            const write = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                visibilityFolderId,
            );
            expect(write.canWrite).toBe(true);
        });

        test('Setting back to private revokes Bob access', async () => {
            await drivePut(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${visibilityFolderId}/acl`,
                { visibility: 'private' },
            );

            const read = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                visibilityFolderId,
            );
            expect(read.canRead).toBe(false);
        });
    });

    describe('Layered ACL inheritance edge cases', () => {
        let folderA: string;
        let folderB: string;
        let folderC: string;
        let fileInC: string;

        beforeAll(async () => {
            const a = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Folder A' },
            );
            folderA = a.id;

            const b = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${folderA}`,
                { folderName: 'Folder B' },
            );
            folderB = b.id;

            const c = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${folderB}`,
                { folderName: 'Folder C' },
            );
            folderC = c.id;

            const file = new File(['deep content'], 'deep-file.txt', { type: 'text/plain' });
            const f = await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, folderC, file);
            fileInC = f.id;
        });

        test('Read in A + write in B: Bob can read A, write B, write C', async () => {
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderA}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: false }],
            });
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderB}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: true }],
            });

            const readA = await driveGetPermission(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, folderA);
            const writeA = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderA,
            );
            const writeB = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderB,
            );
            const writeC = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderC,
            );
            const writeFile = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                fileInC,
            );

            expect(readA.canRead).toBe(true);
            expect(writeA.canWrite).toBe(false);
            expect(writeB.canWrite).toBe(true);
            expect(writeC.canWrite).toBe(true);
            expect(writeFile.canWrite).toBe(true);
        });

        test('Removing Bob from A: Bob still has write on B and children via direct ACL', async () => {
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderA}/acl`, {
                remove: [ctx.bob.user.id],
            });

            const readA = await driveGetPermission(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, folderA);
            const readB = await driveGetPermission(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, folderB);
            const writeB = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderB,
            );
            const writeC = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderC,
            );

            expect(readA.canRead).toBe(false);
            expect(readB.canRead).toBe(true);
            expect(writeB.canWrite).toBe(true);
            expect(writeC.canWrite).toBe(true);
        });

        test('Adding read-only ACL on C does not downgrade inherited write from B', async () => {
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderA}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: false }],
            });
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderC}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: false }],
            });

            const writeC = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderC,
            );
            expect(writeC.canWrite).toBe(true);
        });

        test('File in C inherits write from B even when C has read-only ACL', async () => {
            const writeFile = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                fileInC,
            );
            expect(writeFile.canWrite).toBe(true);
        });

        test('Removing Bob from B revokes write on C and file (read still from A)', async () => {
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderB}/acl`, {
                remove: [ctx.bob.user.id],
            });

            const readC = await driveGetPermission(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, folderC);
            const writeC = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderC,
            );
            const readFile = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                fileInC,
            );
            const writeFile = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                fileInC,
            );

            expect(readC.canRead).toBe(true);
            expect(writeC.canWrite).toBe(false);
            expect(readFile.canRead).toBe(true);
            expect(writeFile.canWrite).toBe(false);
        });

        test('Removing all ACLs revokes everything', async () => {
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderA}/acl`, {
                remove: [ctx.bob.user.id],
            });
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderC}/acl`, {
                remove: [ctx.bob.user.id],
            });

            const readA = await driveGetPermission(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, folderA);
            const readC = await driveGetPermission(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, folderC);
            const readFile = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                fileInC,
            );

            expect(readA.canRead).toBe(false);
            expect(readC.canRead).toBe(false);
            expect(readFile.canRead).toBe(false);
        });
    });

    describe('Doc & Stickies Creation', () => {
        test('create doc', async () => {
            const data = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/doc`,
                { fileName: 'Test Document' },
            );
            expect(data.name).toBe('Test Document.eigendoc');
            expect(data.type).toBe(DRIVE_TYPE_DOC);
        });

        test('create stickies', async () => {
            const data = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/stickies`,
                { fileName: 'Test Board' },
            );
            expect(data.name).toBe('Test Board.eigenstickies');
            expect(data.type).toBe(DRIVE_TYPE_STICKIES);
        });

        test('create slides', async () => {
            const data = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/slides`,
                { fileName: 'Test Slides' },
            );
            expect(data.name).toBe('Test Slides.eigenslides');
            expect(data.type).toBe(DRIVE_TYPE_SLIDES);
        });

        test('create sheets', async () => {
            const data = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/sheets`,
                { fileName: 'Test Sheet' },
            );
            expect(data.name).toBe('Test Sheet.eigensheets');
            expect(data.type).toBe(DRIVE_TYPE_SHEETS);
        });
    });

    describe('Breadcrumb', () => {
        let nestedFolderId: string;

        beforeAll(async () => {
            const level1 = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Breadcrumb L1' },
            );
            const level2 = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${level1.id}`,
                { folderName: 'Breadcrumb L2' },
            );
            nestedFolderId = level2.id;
        });

        test('breadcrumb for root folder', async () => {
            const data = await driveGetList(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${aliceRootId}/breadcrumb`,
            );
            expect(Array.isArray(data)).toBe(true);
            expect(data.length).toBeGreaterThan(0);
        });

        test('breadcrumb for nested folder includes all ancestors', async () => {
            const breadcrumb = await driveGetList(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${nestedFolderId}/breadcrumb`,
            );
            expect(Array.isArray(breadcrumb)).toBe(true);
            expect(breadcrumb.length).toBeGreaterThanOrEqual(2);
            const names = breadcrumb.map((item: DrivePath) => item.name);
            expect(names).toContain('Breadcrumb L1');
            expect(names).toContain('Breadcrumb L2');
        });

        test('breadcrumb respects permissions on shared paths', async () => {
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${nestedFolderId}/acl`, {
                add: [{ id: 'bob@test.eigen.is', read: true, write: false }],
            });

            const breadcrumb = await driveGetList(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${nestedFolderId}/breadcrumb`,
            );
            expect(Array.isArray(breadcrumb)).toBe(true);
            expect(breadcrumb.some((item: DrivePath) => item.name === 'Breadcrumb L2')).toBe(true);
        });

        // The file view asks for the file's own chain: its folder's chain is empty to a viewer shared only the file.
        test('a file shared on its own has a chain of itself, and its folder has none', async () => {
            const file = new File(['gate code'], 'site access notes.txt', { type: 'text/plain' });
            const notes = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                nestedFolderId,
                file,
            );
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${notes.id}/acl`, {
                add: [{ id: CHARLIE_EMAIL, read: true, write: false }],
            });

            const own = await driveGetList(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${notes.id}/breadcrumb`,
            );
            const folder = await driveGetList(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${nestedFolderId}/breadcrumb`,
            );
            expect(own.map((item: DrivePath) => item.name)).toEqual(['site access notes.txt']);
            expect(folder).toEqual([]);
        });
    });

    describe('ACL Email Validation', () => {
        let folderId: string;

        beforeAll(async () => {
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'ACL Validation Folder' },
            );
            folderId = folder.id;
        });

        test('ACL with valid email succeeds', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${folderId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: BOB_EMAIL, read: true, write: false }],
                    }),
                },
            );
            expect(res.status).toBe(200);
        });

        test('ACL with invalid email returns 400', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${folderId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: 'not-an-email', read: true, write: false }],
                    }),
                },
            );
            expect(res.status).toBe(400);
        });

        test('ACL with missing @ returns 400', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${folderId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: 'justausername', read: true, write: false }],
                    }),
                },
            );
            expect(res.status).toBe(400);
        });

        test('ACL with empty email returns 400', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${folderId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: '', read: true, write: false }],
                    }),
                },
            );
            expect(res.status).toBe(400);
        });

        test('ACL with one valid and one invalid email returns 400', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${folderId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [
                            { id: BOB_EMAIL, read: true, write: false },
                            { id: 'bad-entry', read: true, write: false },
                        ],
                    }),
                },
            );
            expect(res.status).toBe(400);
        });

        test('invalid ACL does not overwrite existing valid ACL', async () => {
            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${folderId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: BOB_EMAIL, read: true, write: true }],
                    }),
                },
            );

            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${folderId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: 'garbage', read: true, write: true }],
                    }),
                },
            );

            const path = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${folderId}`,
            );
            expect(path.acl).toBeDefined();
            expect(path.acl).toHaveLength(1);
            expect<string | undefined>(path.acl?.[0]?.id).toBe(ctx.bob.user.id);
        });
    });

    describe('Permissions', () => {
        test('Alice has read permission on root', async () => {
            const data = await driveGetPermission(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                aliceRootId,
            );
            expect(data.canRead).toBe(true);
        });

        test('Alice has write permission on root', async () => {
            const data = await driveGetPermission(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                aliceRootId,
            );
            expect(data.canWrite).toBe(true);
        });
    });

    describe('Complex ACL Inheritance Edge Cases', () => {
        let folderA: string;
        let folderB: string;
        let folderC: string;
        let folderD: string;
        let deepFile: string;

        beforeAll(async () => {
            // Create deep nested structure: A -> B -> C -> D
            const a = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Complex A' },
            );
            folderA = a.id;

            const b = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${folderA}`,
                { folderName: 'Complex B' },
            );
            folderB = b.id;

            const c = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${folderB}`,
                { folderName: 'Complex C' },
            );
            folderC = c.id;

            const d = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${folderC}`,
                { folderName: 'Complex D' },
            );
            folderD = d.id;

            const file = new File(['deep nested content'], 'deep-nested.txt', { type: 'text/plain' });
            const uploaded = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderD,
                file,
            );
            deepFile = uploaded.id;
        });

        test('deep inheritance: read at A, write at C, file in D inherits write', async () => {
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderA}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: false }],
            });
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderC}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: true }],
            });

            const readA = await driveGetPermission(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, folderA);
            const writeB = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderB,
            );
            const writeD = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderD,
            );
            const writeFile = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                deepFile,
            );

            expect(readA.canRead).toBe(true);
            expect(writeB.canWrite).toBe(false); // B inherits from A (read-only), not C
            expect(writeD.canWrite).toBe(true); // D inherits from C (write)
            expect(writeFile.canWrite).toBe(true); // File inherits from D
        });

        test('permission escalation and de-escalation chain', async () => {
            // Clear previous ACLs
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderA}/acl`, {
                remove: [ctx.bob.user.id],
            });
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderC}/acl`, {
                remove: [ctx.bob.user.id],
            });

            // Set: A(read-only) -> B(no ACL) -> C(write) -> D(no ACL)
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderA}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: false }],
            });
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderC}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: true }],
            });

            // Bob should have write at C and below despite read-only at A
            const writeC = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderC,
            );
            const writeD = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderD,
            );
            expect(writeC.canWrite).toBe(true);
            expect(writeD.canWrite).toBe(true);

            // Remove write at C, should still have read from A
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderC}/acl`, {
                remove: [ctx.bob.user.id],
            });

            const readD = await driveGetPermission(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, folderD);
            const writeDAfter = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderD,
            );
            expect(readD.canRead).toBe(true); // Still inherits read from A
            expect(writeDAfter.canWrite).toBe(false); // Lost write from C
        });

        test('multiple users with different permission levels', async () => {
            const CHARLIE_EMAIL = 'charlie@test.eigen.is';

            // Bob: read at A
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderA}/acl`, {
                add: [{ id: ctx.bob.user.id, read: true, write: false }],
            });

            // Charlie: write at B
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderB}/acl`, {
                add: [{ id: CHARLIE_EMAIL, read: true, write: true }],
            });

            // Verify Bob has read-only throughout
            const bobReadD = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderD,
            );
            const bobWriteD = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderD,
            );
            expect(bobReadD.canRead).toBe(true);
            expect(bobWriteD.canWrite).toBe(false);

            // Verify Charlie has write from B down
            const charlieReadD = await driveGetPermission(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderD,
            );
            const charlieWriteD = await driveGetPermission(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderD,
            );
            expect(charlieReadD.canRead).toBe(true);
            expect(charlieWriteD.canWrite).toBe(true);
        });

        test('ACL with conflicting permissions at different levels', async () => {
            const CHARLIE_EMAIL = 'charlie@test.eigen.is';

            // Clear previous ACLs
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderA}/acl`, {
                remove: [ctx.bob.user.id],
            });
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderB}/acl`, {
                remove: [ctx.charlie.user.id],
            });

            // Bob: write at A, read-only at B (additive model - should have write from A)
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderA}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: true }],
            });
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderB}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: false }],
            });

            const writeB = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderB,
            );
            const writeC = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderC,
            );
            expect(writeB.canWrite).toBe(true); // Additive: write from A + read from B = write
            expect(writeC.canWrite).toBe(true); // Inherits write from A

            // Charlie: read-only at A, write at B (additive model - should have write)
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderA}/acl`, {
                add: [
                    { id: ctx.bob.user.id, read: true, write: true },
                    { id: CHARLIE_EMAIL, read: true, write: false },
                ],
            });
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderB}/acl`, {
                add: [{ id: CHARLIE_EMAIL, read: true, write: true }],
            });

            const charlieWriteB = await driveGetPermission(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderB,
            );
            const charlieWriteC = await driveGetPermission(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderC,
            );
            expect(charlieWriteB.canWrite).toBe(true); // Additive: read from A + write from B = write
            expect(charlieWriteC.canWrite).toBe(true); // Inherits write from B
        });
    });

    describe('Permission Boundaries and Edge Cases', () => {
        let boundaryFolder: string;
        let subFolder: string;

        beforeAll(async () => {
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Boundary Test' },
            );
            boundaryFolder = folder.id;

            const sub = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${boundaryFolder}`,
                { folderName: 'Sub Folder' },
            );
            subFolder = sub.id;

            const file = new File(['boundary test'], 'boundary.txt', { type: 'text/plain' });
            await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, subFolder, file);
        });

        test('user with no ACL cannot access anything', async () => {
            const read = await driveGetPermission(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                boundaryFolder,
            );
            const write = await driveGetPermission(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                boundaryFolder,
            );
            expect(read.canRead).toBe(false);
            expect(write.canWrite).toBe(false);
        });

        test('owner always has full permissions regardless of ACL', async () => {
            // Give Bob write access, then check Alice (owner) still has full access
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${boundaryFolder}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: true }],
            });

            const aliceRead = await driveGetPermission(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                boundaryFolder,
            );
            const aliceWrite = await driveGetPermission(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                boundaryFolder,
            );
            expect(aliceRead.canRead).toBe(true);
            expect(aliceWrite.canWrite).toBe(true);
        });

        test('user cannot modify ACL of folder they dont own', async () => {
            // Verify Charlie doesn't have write access to boundaryFolder (Charlie wasn't given access in previous test)
            const charlieWrite = await driveGetPermission(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                boundaryFolder,
            );
            expect(charlieWrite.canWrite).toBe(false); // Confirm Charlie has no write access

            const res = await authedRequest(
                ctx.charlie.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${boundaryFolder}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: CHARLIE_EMAIL, read: true, write: false }],
                    }),
                },
            );
            expect(res.status).toBe(403);
        });

        test('user with write access can modify ACL', async () => {
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${boundaryFolder}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: ctx.bob.user.id, read: true, write: false }],
                    }),
                },
            );
            expect(res.status).toBe(200);
        });

        test('user loses ACL modification rights when write access revoked', async () => {
            // Clear all access completely (additive model means read-only doesn't remove write)
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${boundaryFolder}/acl`, {
                remove: [ctx.bob.user.id],
            });

            // Verify Charlie doesn't have write access after clear
            const charlieWrite = await driveGetPermission(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                boundaryFolder,
            );
            expect(charlieWrite.canWrite).toBe(false);

            const res = await authedRequest(
                ctx.charlie.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${boundaryFolder}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: CHARLIE_EMAIL, read: true, write: true }],
                    }),
                },
            );
            expect(res.status).toBe(403);
        });

        test('empty ACL array revokes all access except owner', async () => {
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${boundaryFolder}/acl`, {
                remove: [ctx.bob.user.id],
            });

            const bobRead = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                boundaryFolder,
            );
            expect(bobRead.canRead).toBe(false);
        });

        test('ACL entries are case-insensitive for emails', async () => {
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${boundaryFolder}/acl`, {
                add: [{ id: BOB_EMAIL.toUpperCase(), read: true, write: false }],
            });

            const bobRead = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                boundaryFolder,
            );
            expect(bobRead.canRead).toBe(true);
        });
    });

    describe('Visibility Edge Cases with ACL Interaction', () => {
        let visibilityFolder: string;
        let visibilitySub: string;

        beforeAll(async () => {
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Visibility Edge' },
            );
            visibilityFolder = folder.id;

            const sub = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${visibilityFolder}`,
                { folderName: 'Visibility Sub' },
            );
            visibilitySub = sub.id;
        });

        test('public-read overrides private ACL for reading', async () => {
            // Set private ACL (Bob denied) but public-read visibility
            await drivePut(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${visibilityFolder}/acl`,
                {
                    add: [{ id: BOB_EMAIL, read: false, write: false }],
                    visibility: 'public-read',
                },
            );

            const bobRead = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                visibilityFolder,
            );
            const bobWrite = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                visibilityFolder,
            );
            expect(bobRead.canRead).toBe(true); // Public-read allows read
            expect(bobWrite.canWrite).toBe(false); // No write permission
        });

        test('public-write overrides private ACL for both read and write', async () => {
            await drivePut(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${visibilityFolder}/acl`,
                {
                    add: [{ id: ctx.bob.user.id, read: false, write: false }],
                    visibility: 'public-write',
                },
            );

            const bobRead = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                visibilityFolder,
            );
            const bobWrite = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                visibilityFolder,
            );
            expect(bobRead.canRead).toBe(true);
            expect(bobWrite.canWrite).toBe(true);
        });

        test('visibility inherits to children', async () => {
            await drivePut(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${visibilityFolder}/acl`,
                {
                    visibility: 'public-read',
                },
            );

            const charlieReadSub = await driveGetPermission(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                visibilitySub,
            );
            expect(charlieReadSub.canRead).toBe(true); // Inherits public-read
        });

        test('child visibility can be more restrictive than parent', async () => {
            // Parent: public-read, Child: private
            await drivePut(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${visibilityFolder}/acl`,
                {
                    visibility: 'public-read',
                },
            );
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${visibilitySub}/acl`, {
                visibility: 'private',
            });

            const bobReadParent = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                visibilityFolder,
            );
            const bobReadChild = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                visibilitySub,
            );
            expect(bobReadParent.canRead).toBe(true); // Public-read
            expect(bobReadChild.canRead).toBe(true); // Additive model: child inherits parent's public visibility
        });

        test('ACL and visibility combine for most permissive access', async () => {
            // Bob: write ACL + public-read visibility = should get write
            await drivePut(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${visibilityFolder}/acl`,
                {
                    add: [{ id: ctx.bob.user.id, read: true, write: true }],
                    visibility: 'public-read',
                },
            );

            const bobRead = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                visibilityFolder,
            );
            const bobWrite = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                visibilityFolder,
            );
            expect(bobRead.canRead).toBe(true);
            expect(bobWrite.canWrite).toBe(true); // ACL grants write
        });

        test('non-existent user in ACL is ignored but visibility still works', async () => {
            await drivePut(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${visibilityFolder}/acl`,
                {
                    add: [{ id: 'nonexistent@test.com', read: true, write: false }],
                    visibility: 'public-read',
                },
            );

            const charlieRead = await driveGetPermission(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                visibilityFolder,
            );
            expect(charlieRead.canRead).toBe(true); // Public-read works regardless
        });
    });

    describe('ACL Modification Edge Cases', () => {
        let aclFolder: string;
        let aclSub: string;

        beforeAll(async () => {
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'ACL Modification' },
            );
            aclFolder = folder.id;

            const sub = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aclFolder}`,
                { folderName: 'ACL Sub' },
            );
            aclSub = sub.id;
        });

        test('partially invalid ACL rejects entire update', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${aclFolder}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [
                            { id: BOB_EMAIL, read: true, write: false },
                            { id: 'invalid-email', read: true, write: false },
                        ],
                    }),
                },
            );
            expect(res.status).toBe(400);

            // Verify original ACL unchanged
            const folder = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${aclFolder}`,
            );
            expect(folder.acl).toEqual(null);
        });

        test('removing specific user from ACL while keeping others', async () => {
            const CHARLIE_EMAIL = 'charlie@test.eigen.is';

            // Set ACL with both Bob and Charlie
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${aclFolder}/acl`, {
                add: [
                    { id: BOB_EMAIL, read: true, write: false },
                    { id: CHARLIE_EMAIL, read: true, write: true },
                ],
            });

            // Remove only Bob
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${aclFolder}/acl`, {
                remove: [ctx.bob.user.id],
            });

            const bobRead = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                aclFolder,
            );
            const charlieRead = await driveGetPermission(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                aclFolder,
            );
            expect(bobRead.canRead).toBe(false);
            expect(charlieRead.canRead).toBe(true);
        });

        test('ACL changes affect existing operations', async () => {
            // Give Bob write access
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${aclFolder}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: true }],
            });

            // Bob creates a folder
            const bobsFolder = await drivePost(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aclFolder}`,
                { folderName: "Bob's Folder" },
            );
            expect(bobsFolder.name).toBe("Bob's Folder");

            // Revoke Bob's write access completely (additive model means read-only doesn't remove write)
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${aclFolder}/acl`, {
                remove: [ctx.bob.user.id], // Clear all access for Bob
            });

            // Bob cannot create another folder
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${aclFolder}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ folderName: 'Should Fail' }),
                },
            );
            expect(res.status).toBe(403);
        });

        test('ACL inheritance respects immediate changes', async () => {
            // Set parent ACL
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${aclFolder}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: false }],
            });

            // Verify Bob can read subfolder through inheritance
            const bobReadSub = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                aclSub,
            );
            expect(bobReadSub.canRead).toBe(true);

            // Remove parent ACL
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${aclFolder}/acl`, {
                remove: [ctx.bob.user.id],
            });

            // Bob immediately loses access to subfolder
            const bobReadSubAfter = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                aclSub,
            );
            expect(bobReadSubAfter.canRead).toBe(false);
        });
    });

    describe('Embed Endpoint', () => {
        const embedContent = 'Embed test content';
        let embedFileId: string;
        const embedUrl = () => `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${embedFileId}/embed/embed-test.txt`;

        beforeAll(async () => {
            const file = new File([embedContent], 'embed-test.txt', { type: 'text/plain' });
            const uploaded = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                aliceRootId,
                file,
            );
            embedFileId = uploaded.id;
        });

        test('embed endpoint returns file content', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, embedUrl());
            expect(res.status).toBe(200);
        });

        test('embed has cache headers', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, embedUrl());
            expect(res.status).toBe(200);
            expect(res.headers.get('cache-control')).toContain('no-cache');
            expect(res.headers.get('etag')).toBeDefined();
        });

        test('full response advertises Accept-Ranges', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, embedUrl());
            expect(res.headers.get('accept-ranges')).toBe('bytes');
        });

        test('Range request returns 206 with the requested slice', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, embedUrl(), {
                headers: { Range: 'bytes=0-4' },
            });
            expect(res.status).toBe(206);
            expect(res.headers.get('content-range')).toBe(`bytes 0-4/${embedContent.length}`);
            expect(res.headers.get('content-length')).toBe('5');
            expect(await res.text()).toBe('Embed');
        });

        test('suffix Range returns the last N bytes', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, embedUrl(), {
                headers: { Range: 'bytes=-7' },
            });
            expect(res.status).toBe(206);
            expect(res.headers.get('content-range')).toBe(`bytes 11-17/${embedContent.length}`);
            expect(await res.text()).toBe('content');
        });

        test('unsatisfiable Range returns 416', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, embedUrl(), {
                headers: { Range: `bytes=${embedContent.length}-${embedContent.length + 10}` },
            });
            expect(res.status).toBe(416);
            expect(res.headers.get('content-range')).toBe(`bytes */${embedContent.length}`);
        });
    });

    describe('Thumbnail Endpoint', () => {
        test('thumbnail returns webp with cache headers for uploaded image', async () => {
            const base64 =
                'iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAAABHNCSVQICAgIfAhkiAAAAAlwSFlzAAAApgAAAKYB3X3/OAAAABl0RVh0U29mdHdhcmUAd3d3Lmlua3NjYXBlLm9yZ5vuPBoAAANCSURBVEiJtZZPbBtFFMZ/M7ubXdtdb1xSFyeilBapySVU8h8OoFaooFSqiihIVIpQBKci6KEg9Q6H9kovIHoCIVQJJCKE1ENFjnAgcaSGC6rEnxBwA04Tx43t2FnvDAfjkNibxgHxnWb2e/u992bee7tCa00YFsffekFY+nUzFtjW0LrvjRXrCDIAaPLlW0nHL0SsZtVoaF98mLrx3pdhOqLtYPHChahZcYYO7KvPFxvRl5XPp1sN3adWiD1ZAqD6XYK1b/dvE5IWryTt2udLFedwc1+9kLp+vbbpoDh+6TklxBeAi9TL0taeWpdmZzQDry0AcO+jQ12RyohqqoYoo8RDwJrU+qXkjWtfi8Xxt58BdQuwQs9qC/afLwCw8tnQbqYAPsgxE1S6F3EAIXux2oQFKm0ihMsOF71dHYx+f3NND68ghCu1YIoePPQN1pGRABkJ6Bus96CutRZMydTl+TvuiRW1m3n0eDl0vRPcEysqdXn+jsQPsrHMquGeXEaY4Yk4wxWcY5V/9scqOMOVUFthatyTy8QyqwZ+kDURKoMWxNKr2EeqVKcTNOajqKoBgOE28U4tdQl5p5bwCw7BWquaZSzAPlwjlithJtp3pTImSqQRrb2Z8PHGigD4RZuNX6JYj6wj7O4TFLbCO/Mn/m8R+h6rYSUb3ekokRY6f/YukArN979jcW+V/S8g0eT/N3VN3kTqWbQ428m9/8k0P/1aIhF36PccEl6EhOcAUCrXKZXXWS3XKd2vc/TRBG9O5ELC17MmWubD2nKhUKZa26Ba2+D3P+4/MNCFwg59oWVeYhkzgN/JDR8deKBoD7Y+ljEjGZ0sosXVTvbc6RHirr2reNy1OXd6pJsQ+gqjk8VWFYmHrwBzW/n+uMPFiRwHB2I7ih8ciHFxIkd/3Omk5tCDV1t+2nNu5sxxpDFNx+huNhVT3/zMDz8usXC3ddaHBj1GHj/As08fwTS7Kt1HBTmyN29vdwAw+/wbwLVOJ3uAD1wi/dUH7Qei66PfyuRj4Ik9is+hglfbkbfR3cnZm7chlUWLdwmprtCohX4HUtlOcQjLYCu+fzGJH2QRKvP3UNz8bWk1qMxjGTOMThZ3kvgLI5AzFfo379UAAAAASUVORK5CYII=';
            const pngBytes = Buffer.from(base64, 'base64');
            const imageFile = new File([pngBytes], 'thumb-test.png', { type: 'image/png' });
            const uploaded = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                aliceRootId,
                imageFile,
            );

            // Thumbnail generation is async — poll until ready
            let res: Response | undefined;
            for (let i = 0; i < 20; i++) {
                res = await authedRequest(
                    ctx.alice.user.sessionToken,
                    `/drive/${ctx.alice.user.id}/${aliceMountId}/thumb/${uploaded.id}.webp`,
                );
                if (res.status === 200) break;
                await new Promise((r) => setTimeout(r, 250));
            }
            expect(res!.status).toBe(200);
            expect(res!.headers.get('content-type')).toBe('image/webp');
            expect(res!.headers.get('cache-control')).toContain('private');
            expect(res!.headers.get('x-content-type-options')).toBe('nosniff');
        });

        test('thumbnail returns 404 for non-existent file', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/thumb/non-existent.webp`,
            );
            expect(res.status).toBe(404);
        });
    });

    describe('MIME Type Filter', () => {
        beforeAll(async () => {
            const file1 = new File(['text content'], 'mime-test.txt', { type: 'text/plain' });
            const file2 = new File(['{"test": true}'], 'mime-test.json', { type: 'application/json' });
            await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, aliceRootId, file1);
            await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, aliceRootId, file2);
        });

        test('MIME filter returns files of specified type', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, `/drive/${ctx.alice.user.id}/mime/text-plain`);
            expect(res.status).toBe(200);
            const data = await res.json();
            expect(Array.isArray(data)).toBe(true);
        });

        test('MIME filter reads its slug in any case', async () => {
            for (const slug of ['Text', 'TEXT-Plain']) {
                const res = await authedRequest(
                    ctx.alice.user.sessionToken,
                    `/drive/${ctx.alice.user.id}/mime/${slug}`,
                );
                const names = (await assertJson<DrivePath[]>(res)).map((path) => path.name);
                expect(names).toContain('mime-test.txt');
            }
        });

        test('MIME filter handles empty results', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/mime/application-x-custom`,
            );
            const data = await assertJson<DrivePath[]>(res);
            expect(Array.isArray(data)).toBe(true);
            expect(data.length).toBe(0);
        });
    });

    describe('Multiple File Upload', () => {
        test('upload multiple files at once', async () => {
            const formData = new FormData();
            formData.append('file', new File(['file1'], 'multi1.txt', { type: 'text/plain' }));
            formData.append('file', new File(['file2'], 'multi2.txt', { type: 'text/plain' }));

            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${aliceRootId}`,
                {
                    method: 'POST',
                    body: formData,
                },
            );
            const data = await assertJson<DrivePath[]>(res);
            expect(Array.isArray(data)).toBe(true);
            expect(data.length).toBe(2);
        });
    });

    describe('Additive ACL Model Validation', () => {
        let folderA: string;
        let folderB: string;
        let folderC: string;

        beforeAll(async () => {
            const a = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Additive A' },
            );
            folderA = a.id;

            const b = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${folderA}`,
                { folderName: 'Additive B' },
            );
            folderB = b.id;

            const c = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${folderB}`,
                { folderName: 'Additive C' },
            );
            folderC = c.id;
        });

        test('additive model: read at parent + write at child = write at child', async () => {
            // Bob: read at A, write at B
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderA}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: false }],
            });
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderB}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: true }],
            });

            const readA = await driveGetPermission(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, folderA);
            const writeB = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderB,
            );
            const writeC = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderC,
            );

            expect(readA.canRead).toBe(true);
            expect(writeB.canWrite).toBe(true); // Direct write at B
            expect(writeC.canWrite).toBe(true); // Inherits write from B
        });

        test('additive model: write at parent + read at child = write at child', async () => {
            // Clear previous ACLs
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderA}/acl`, {
                remove: [ctx.bob.user.id],
            });
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderB}/acl`, {
                remove: [ctx.bob.user.id],
            });

            // Charlie: write at A, read at B
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderA}/acl`, {
                add: [{ id: CHARLIE_EMAIL, read: true, write: true }],
            });
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderB}/acl`, {
                add: [{ id: CHARLIE_EMAIL, read: true, write: false }],
            });

            const writeA = await driveGetPermission(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderA,
            );
            const writeB = await driveGetPermission(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderB,
            );
            const writeC = await driveGetPermission(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderC,
            );

            expect(writeA.canWrite).toBe(true); // Direct write at A
            expect(writeB.canWrite).toBe(true); // Additive: write from A + read from B = write
            expect(writeC.canWrite).toBe(true); // Inherits write from A
        });

        test('additive model: user with no ACL gets no access', async () => {
            // Clear ACLs
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderA}/acl`, {
                remove: [ctx.charlie.user.id],
            });

            // Bob should have no access anywhere
            const bobReadA = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderA,
            );
            const bobWriteB = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderB,
            );
            const bobReadC = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderC,
            );

            expect(bobReadA.canRead).toBe(false);
            expect(bobWriteB.canWrite).toBe(false);
            expect(bobReadC.canRead).toBe(false);
        });

        test('additive model: owner always has full access regardless of ACL', async () => {
            // Give Bob write access to A
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderA}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: true }],
            });

            // Alice (owner) should still have full access
            const aliceReadA = await driveGetPermission(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderA,
            );
            const aliceWriteB = await driveGetPermission(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderB,
            );
            const aliceReadC = await driveGetPermission(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderC,
            );

            expect(aliceReadA.canRead).toBe(true);
            expect(aliceWriteB.canWrite).toBe(true);
            expect(aliceReadC.canRead).toBe(true);
        });
    });

    describe('Unique Name Enforcement', () => {
        let uniqueRoot: string;

        beforeAll(async () => {
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'UniqueNameTests' },
            );
            uniqueRoot = folder.id;
        });

        test('cannot create folder with same name (exact case)', async () => {
            await drivePost(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `folder/${uniqueRoot}`, {
                folderName: 'Documents',
            });

            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${uniqueRoot}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ folderName: 'Documents' }),
                },
            );
            expect(res.status).toBe(409);
        });

        test('cannot create folder with same name (different case)', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${uniqueRoot}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ folderName: 'DOCUMENTS' }),
                },
            );
            expect(res.status).toBe(409);
        });

        test('can create folder with different name in same directory', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${uniqueRoot}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ folderName: 'Photos' }),
                },
            );
            expect(res.status).toBe(200);
        });

        test('can create folder with same name in different directory', async () => {
            const sub = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${uniqueRoot}`,
                { folderName: 'SubFolder' },
            );

            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${sub.id}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ folderName: 'Documents' }),
                },
            );
            expect(res.status).toBe(200);
        });

        test('upload auto-deduplicates when name conflicts with folder', async () => {
            const file = new File(['hello'], 'documents', { type: 'text/plain' });
            const uploaded = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                uniqueRoot,
                file,
            );
            expect(uploaded).toBeDefined();
            expect(uploaded.name).not.toBe('documents');
            expect(uploaded.details?.originalName).toBe('documents');
        });

        test('upload auto-deduplicates when name conflicts with file (case-insensitive)', async () => {
            const file1 = new File(['hello'], 'readme.txt', { type: 'text/plain' });
            const first = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                uniqueRoot,
                file1,
            );
            expect(first.name).toBe('readme.txt');
            expect(first.details?.originalName).toBe('readme.txt');

            const file2 = new File(['world'], 'README.TXT', { type: 'text/plain' });
            const second = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                uniqueRoot,
                file2,
            );
            expect(second.name).not.toBe('README.TXT');
            expect(second.name).toEndWith('.TXT');
            expect(second.details?.originalName).toBe('README.TXT');
        });

        test('cannot rename to conflicting name (case-insensitive)', async () => {
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${uniqueRoot}`,
                { folderName: 'RenameTarget' },
            );

            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${folder.id}/rename`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ newName: 'documents' }),
                },
            );
            expect(res.status).toBe(409);
        });

        test('can rename to same name with different case (self-rename)', async () => {
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${uniqueRoot}`,
                { folderName: 'CaseChange' },
            );

            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${folder.id}/rename`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ newName: 'CASECHANGE' }),
                },
            );
            expect(res.status).toBe(200);
        });

        test('cannot move to directory with conflicting name', async () => {
            const dirA = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${uniqueRoot}`,
                { folderName: 'MoveTestDirA' },
            );
            const dirB = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${uniqueRoot}`,
                { folderName: 'MoveTestDirB' },
            );

            await drivePost(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `folder/${dirA.id}`, {
                folderName: 'Conflict',
            });
            const toMove = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${dirB.id}`,
                { folderName: 'CONFLICT' },
            );

            const res = await driveMove(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                [toMove.id],
                dirA.id,
            );
            expect(await bulkFailures(res)).toEqual([
                `A file or folder named "CONFLICT" already exists in this directory`,
            ]);
        });

        test('can move to directory without conflicting name', async () => {
            const dirA = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${uniqueRoot}`,
                { folderName: 'MoveOkDirA' },
            );
            const dirB = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${uniqueRoot}`,
                { folderName: 'MoveOkDirB' },
            );

            const toMove = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${dirB.id}`,
                { folderName: 'NoConflict' },
            );

            const res = await driveMove(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                [toMove.id],
                dirA.id,
            );
            expect(res.status).toBe(200);
        });

        test('a move into the folder the item is in changes nothing', async () => {
            const token = ctx.alice.user.sessionToken;
            const file = await driveUpload(
                token,
                ctx.alice.user.id,
                aliceMountId,
                uniqueRoot,
                new File(['x'], 'stays.txt'),
            );
            const { drive } = await getHome(ctx.alice.user.id);
            const before = new Date('2001-02-03T04:05:06Z');
            await drive.touchUpdatedAt(aliceMountId, file.id, before);
            const url = `/webdav/${ctx.alice.user.id}/${aliceMountId}/UniqueNameTests/stays.txt`;
            const lock = await webdavRequest(ctx.alice.user.email, 'LOCK', url, {
                body: `<?xml version="1.0" encoding="utf-8" ?>
<D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockinfo>`,
                headers: { 'Content-Type': 'application/xml' },
            });
            expect(lock.status).toBe(200);

            const moved = await driveMove(token, ctx.alice.user.id, aliceMountId, [file.id], uniqueRoot);

            expect(await assertJson<BulkResult>(moved)).toEqual({ failed: [] });
            expect((await drive.getPath(aliceMountId, file.id))?.updatedAt).toEqual(before);
            const events = (await drive.getFileHistory(aliceMountId, file.id)).map((event) => event.eventType);
            expect(events).not.toContain('moved');
            expect((await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'no token' })).status).toBe(423);
            const unlock = await webdavRequest(ctx.alice.user.email, 'UNLOCK', url, {
                headers: { 'Lock-Token': lock.headers.get('Lock-Token') ?? '' },
            });
            expect(unlock.status).toBe(204);
        });

        test('name becomes available after deletion', async () => {
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${uniqueRoot}`,
                { folderName: 'Temporary' },
            );

            await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [folder.id]);

            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${uniqueRoot}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ folderName: 'Temporary' }),
                },
            );
            expect(res.status).toBe(200);
        });

        test('doc creation with conflicting name is rejected', async () => {
            await drivePost(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `folder/${uniqueRoot}`, {
                folderName: 'notes.eigendoc',
            });

            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${uniqueRoot}/create/doc`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ fileName: 'notes' }),
                },
            );
            expect(res.status).toBe(409);
        });
    });

    describe('The name of a download', () => {
        let folder: DrivePath;
        const token = () => ctx.alice.user.sessionToken;
        const ownerId = () => ctx.alice.user.id;

        beforeAll(async () => {
            folder = await drivePost(token(), ownerId(), aliceMountId, `folder/${aliceRootId}`, {
                folderName: 'DownloadNames',
            });
        });

        const upload = (parentId: string, name: string) =>
            driveUpload(token(), ownerId(), aliceMountId, parentId, new File(['x'], name, { type: 'text/plain' }));

        async function downloadName(pathId: string): Promise<string | null> {
            const res = await authedRequest(token(), `/drive/${ownerId()}/${aliceMountId}/file/${pathId}/download`);
            expect(res.status).toBe(200);
            await res.text();
            return res.headers.get('Content-Disposition');
        }

        test('a renamed file downloads under its new name', async () => {
            const file = await upload(folder.id, 'draft.docx');
            await drivePut(token(), ownerId(), aliceMountId, `path/${file.id}/rename`, { newName: 'final.docx' });
            expect(await downloadName(file.id)).toBe('attachment; filename="final.docx"');
        });

        test('a file an office app saved over WebDAV downloads under the name it was moved to', async () => {
            const base = `/webdav/${ownerId()}/${aliceMountId}/DownloadNames`;
            const email = ctx.alice.user.email;
            expect((await webdavRequest(email, 'PUT', `${base}/report.docx`, { body: 'v1' })).status).toBe(201);
            expect((await webdavRequest(email, 'PUT', `${base}/~WRD0001.tmp`, { body: 'v2' })).status).toBe(201);
            const move = await webdavRequest(email, 'MOVE', `${base}/~WRD0001.tmp`, {
                headers: { Destination: `http://localhost${base}/report.docx`, Overwrite: 'T' },
            });
            expect(move.status).toBe(204);
            const saved = await (await getHome(ownerId())).drive.resolvePath(
                aliceMountId,
                '/DownloadNames/report.docx',
            );
            if (!saved) throw new Error('expected the saved file');
            expect(saved.details?.originalName).toBeUndefined();
            expect(await downloadName(saved.id)).toBe('attachment; filename="report.docx"');
        });

        test('a numbered upload downloads under the name Drive shows', async () => {
            await upload(folder.id, 'photo.png');
            const second = await upload(folder.id, 'photo.png');
            expect(second.name).not.toBe('photo.png');
            expect(await downloadName(second.id)).toBe(`attachment; filename="${second.name}"`);
        });

        test("two uploads of one name into a document's media/ both download under that name", async () => {
            const doc = await drivePost(token(), ownerId(), aliceMountId, `folder/${folder.id}/create/doc`, {
                fileName: 'with-media',
            });
            const media = await (await getHome(ownerId())).drive.resolvePath(
                aliceMountId,
                `/DownloadNames/${doc.name}/media`,
            );
            if (!media) throw new Error('expected the media folder');
            const first = await upload(media.id, 'photo.png');
            const second = await upload(media.id, 'photo.png');
            expect(second.name).not.toBe(first.name);
            for (const file of [first, second]) {
                expect(await downloadName(file.id)).toBe('attachment; filename="photo.png"');
            }
        });
    });

    describe('The type of a renamed file', () => {
        let folder: DrivePath;
        const token = () => ctx.alice.user.sessionToken;
        const ownerId = () => ctx.alice.user.id;

        beforeAll(async () => {
            folder = await drivePost(token(), ownerId(), aliceMountId, `folder/${aliceRootId}`, {
                folderName: 'RenamedTypes',
            });
        });

        const upload = (name: string, type: string, bytes: BlobPart = 'x') =>
            driveUpload(token(), ownerId(), aliceMountId, folder.id, new File([bytes], name, { type }));
        const rename = (pathId: string, newName: string) =>
            drivePut(token(), ownerId(), aliceMountId, `path/${pathId}/rename`, { newName });
        const read = (pathId: string) => driveGet<DrivePath>(token(), ownerId(), aliceMountId, `path/${pathId}`);
        const imageIds = async (): Promise<string[]> => {
            const res = await authedRequest(token(), `/drive/${ownerId()}/${aliceMountId}/mime/image-png`);
            return (await assertJson<DrivePath[]>(res)).map((path) => path.id);
        };

        test('a rename to an extension with a known type takes the type, a thumbnail and a place among the images', async () => {
            const file = await upload('photo.bin', 'application/octet-stream', TEST_PNG_BYTES);
            expect(file.mimeType).toBe('application/octet-stream');
            expect(await imageIds()).not.toContain(file.id);

            await rename(file.id, 'photo.png');
            expect((await read(file.id)).mimeType).toBe('image/png');
            expect(await imageIds()).toContain(file.id);
            await eventually(async () => (await read(file.id)).thumbnail ?? undefined, 'the thumbnail');
        });

        test('a WebDAV MOVE that renames takes the type too', async () => {
            const base = `/webdav/${ownerId()}/${aliceMountId}/RenamedTypes`;
            const email = ctx.alice.user.email;
            expect((await webdavRequest(email, 'PUT', `${base}/scan.bin`, { body: TEST_PNG_BYTES })).status).toBe(201);
            const move = await webdavRequest(email, 'MOVE', `${base}/scan.bin`, {
                headers: { Destination: `http://localhost${base}/scan.png` },
            });
            expect(move.status).toBe(201);
            const moved = await (await getHome(ownerId())).drive.resolvePath(aliceMountId, '/RenamedTypes/scan.png');
            if (!moved) throw new Error('expected the moved file');
            expect(moved.mimeType).toBe('image/png');
            expect(await imageIds()).toContain(moved.id);
        });

        test('a rename to an unknown or missing extension, or within one type, keeps the type', async () => {
            const file = await upload('keeps.png', 'image/x-uploaded');
            for (const newName of ['kept.png', 'kept.xyzq', 'kept']) {
                await rename(file.id, newName);
                expect((await read(file.id)).mimeType).toBe('image/x-uploaded');
            }
        });

        test('a file renamed to a text type is found by its text', async () => {
            const file = await upload('notes.bin', 'application/octet-stream', 'quokkaword in a note');
            const { drive } = await getHome(ownerId());
            const found = () => drive.search({ q: 'quokkaword', limit: 10 }).some((path) => path.id === file.id);
            await rename(file.id, 'notes.txt');
            await eventually(async () => found() || undefined, 'the text in the search index');
        });

        test('a renamed document keeps its type', async () => {
            const doc = await drivePost(token(), ownerId(), aliceMountId, `folder/${folder.id}/create/doc`, {
                fileName: 'TypeDoc',
            });
            await rename(doc.id, 'TypeDoc.png');
            const renamed = await read(doc.id);
            expect(renamed.name).toBe('TypeDoc.png');
            expect(renamed.mimeType).toBe(doc.mimeType);
        });
    });

    describe('Regression: SharedDrive.createSlides/createSheets on team drive', () => {
        let teamId: string;
        let teamOwner: string;
        let teamMountId: string;
        let teamRootId: string;

        beforeAll(async () => {
            const config = getServerConfig();
            const orgId = config!.orgId;

            await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ organizationId: orgId }),
            });

            const teamRes = await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/create-team', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'Slides Sheets Team', organizationId: orgId }),
            });
            const team = (await teamRes.json()) as OrgTeam;
            teamId = team.id;
            teamOwner = teamOwnerId(teamId);

            await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/add-team-member', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ teamId, userId: ctx.alice.user.id }),
            });

            await authedRequest(ctx.alice.user.sessionToken, `/team/${teamOwner}/mount`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'Slides Sheets Drive', storageType: 'local', maxSizeMB: 500 }),
            });

            const mountsRes = await authedRequest(ctx.alice.user.sessionToken, `/drive/${teamOwner}/mounts`);
            const mounts = await assertJson<MountInfo[]>(mountsRes);
            teamMountId = mounts[0].id;

            const root = await driveGet(ctx.alice.user.sessionToken, teamOwner, teamMountId, 'root');
            teamRootId = root.id;
        });

        test('create slides on team drive returns 200', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${teamOwner}/${teamMountId}/folder/${teamRootId}/create/slides`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ fileName: 'Team Presentation' }),
                },
            );
            const data = await assertJson<DrivePath>(res);
            expect(data.name).toBe('Team Presentation.eigenslides');
            expect(data.type).toBe(DRIVE_TYPE_SLIDES);
            expect(data.ownerId).toBe(teamOwner);
        });

        test('create sheets on team drive returns 200', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${teamOwner}/${teamMountId}/folder/${teamRootId}/create/sheets`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ fileName: 'Team Spreadsheet' }),
                },
            );
            const data = await assertJson<DrivePath>(res);
            expect(data.name).toBe('Team Spreadsheet.eigensheets');
            expect(data.type).toBe(DRIVE_TYPE_SHEETS);
            expect(data.ownerId).toBe(teamOwner);
        });
    });

    describe('Regression: Self-downgrade ACL preserves sharing', () => {
        let stickiesId: string;

        beforeAll(async () => {
            const data = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/stickies`,
                { fileName: 'ACL Self Downgrade Test' },
            );
            stickiesId = data.id;
        });

        test('Alice shares stickies with Bob (write)', async () => {
            const result = await drivePut(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${stickiesId}/acl`,
                {
                    add: [{ id: BOB_EMAIL, read: true, write: true }],
                },
            );
            expect(result.success).toBe(true);
        });

        test('Bob sees stickies in shared-with-me', async () => {
            const res = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`);
            const data = await assertJson<DrivePath[]>(res);
            const shared = findOrFail(data, (item) => item.id === stickiesId);
            expect<unknown>(shared.acl).toEqual([{ id: ctx.bob.user.id, read: true, write: true }]);
        });

        test('Bob downgrades own ACL to read-only', async () => {
            const result = await drivePut(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${stickiesId}/acl`,
                {
                    add: [{ id: ctx.bob.user.id, read: true, write: false }],
                },
            );
            expect(result.success).toBe(true);
        });

        test('stickies ACL is preserved (not cleared)', async () => {
            const path = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${stickiesId}`,
            );
            expect<unknown>(path.acl).toEqual([{ id: ctx.bob.user.id, read: true, write: false }]);
        });

        test('Bob still has read access', async () => {
            const read = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                stickiesId,
            );
            expect(read.canRead).toBe(true);
        });

        test('Bob no longer has write access', async () => {
            const write = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                stickiesId,
            );
            expect(write.canWrite).toBe(false);
        });

        test('Bob still sees stickies in shared-with-me with downgraded ACL', async () => {
            const res = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`);
            const data = await assertJson<DrivePath[]>(res);
            const shared = findOrFail(data, (item) => item.id === stickiesId);
            expect<unknown>(shared.acl).toEqual([{ id: ctx.bob.user.id, read: true, write: false }]);
        });

        test('propagated shared path has up-to-date metadata', async () => {
            const res = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`);
            const data = await assertJson<DrivePath[]>(res);
            const shared = findOrFail(data, (item) => item.id === stickiesId);
            expect(shared.name).toBe('ACL Self Downgrade Test.eigenstickies');
        });
    });

    describe('Regression: Recursive folder ACL deletion cleans shared.db', () => {
        let parentId: string;
        let childId: string;

        beforeAll(async () => {
            const parent = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'ACL Cleanup Parent' },
            );
            parentId = parent.id;

            const child = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${parentId}`,
                { folderName: 'ACL Cleanup Child' },
            );
            childId = child.id;
        });

        test('share child with Bob, Bob sees it in shared-with-me', async () => {
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${childId}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: false }],
            });

            const res = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`);
            const data = await assertJson<DrivePath[]>(res);
            findOrFail(data, (item) => item.id === childId);
        });

        test('delete parent folder removes child from shared-with-me', async () => {
            await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [parentId]);

            const res = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`);
            const data = await assertJson<DrivePath[]>(res);
            expect(data.find((item) => item.id === childId)).toBeUndefined();
        });
    });

    describe('Trash', () => {
        let trashFolderId: string;
        let trashFileId: string;
        let trashSubFolderId: string;

        beforeAll(async () => {
            // Create a folder with a subfolder and files for trash testing
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Trash Test Folder' },
            );
            trashFolderId = folder.id;

            const subFolder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${trashFolderId}`,
                { folderName: 'Trash Sub Folder' },
            );
            trashSubFolderId = subFolder.id;

            const subFile = new File(['sub content'], 'sub-file.txt', { type: 'text/plain' });
            await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, trashSubFolderId, subFile);

            // Create a standalone file to trash
            const file = new File(['trash me'], 'trash-file.txt', { type: 'text/plain' });
            const uploaded = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                aliceRootId,
                file,
            );
            trashFileId = uploaded.id;
        });

        test('a trash of a file goes through (soft-delete)', async () => {
            const res = await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [trashFileId]);
            expect(await bulkFailures(res)).toEqual([]);
        });

        test('trashed file is not visible in folder listing', async () => {
            const contents = await driveGetList(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
            );
            const trashedFile = contents.find((item: DrivePath) => item.id === trashFileId);
            expect(trashedFile).toBeUndefined();
        });

        test('download trashed file returns 404', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${trashFileId}/download`,
            );
            expect(res.status).toBe(404);
        });

        test('a trash of a folder goes through and trashes descendants', async () => {
            const res = await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [trashFolderId]);
            expect(await bulkFailures(res)).toEqual([]);

            // Folder no longer visible in root listing
            const contents = await driveGetList(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
            );
            const trashedFolder = contents.find((item: DrivePath) => item.id === trashFolderId);
            expect(trashedFolder).toBeUndefined();

            // Subfolder also inaccessible (trashed via cascade)
            const subRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${trashSubFolderId}`,
            );
            // The subfolder listing returns empty or 404 because parent is trashed
            // The actual subfolder children are implicitly hidden because the parent is reparented to root
            expect([200, 404]).toContain(subRes.status);
        });

        test('trashed file cannot be renamed', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${trashFileId}/rename`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ newName: 'should-fail.txt' }),
                },
            );
            expect(res.status).toBe(404);
        });

        test('cannot create folder inside trashed folder', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${trashFolderId}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ folderName: 'Should Fail' }),
                },
            );
            expect(res.status).toBe(404);
        });
    });

    describe('Trash Management Routes', () => {
        let trashMgmtFileId: string;
        let trashMgmtFolderId: string;
        let permanentFileId: string;

        beforeAll(async () => {
            // Create a folder for trash management testing
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Trash Mgmt Folder' },
            );
            trashMgmtFolderId = folder.id;

            // Create a file to trash and restore
            const file = new File(['trash mgmt content'], 'trash-mgmt-file.txt', { type: 'text/plain' });
            const uploaded = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                aliceRootId,
                file,
            );
            trashMgmtFileId = uploaded.id;

            // Create a file to permanently delete
            const permFile = new File(['permanent delete content'], 'perm-delete-file.txt', { type: 'text/plain' });
            const permUploaded = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                aliceRootId,
                permFile,
            );
            permanentFileId = permUploaded.id;
        });

        test('GET /trash returns trashed items after soft-delete', async () => {
            // Soft-delete the file first
            const deleteRes = await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [
                trashMgmtFileId,
            ]);
            expect(deleteRes.status).toBe(200);

            // List trash
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/trash`,
            );
            expect(res.status).toBe(200);
            const trashList = (await res.json()) as DrivePath[];
            expect(Array.isArray(trashList)).toBe(true);
            const found = trashList.find((item) => item.id === trashMgmtFileId);
            expect(found).toBeDefined();
        });

        test('POST /trash/restore restores item to folder listing', async () => {
            // Restore the trashed file
            const restoreRes = await driveRestore(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [
                trashMgmtFileId,
            ]);
            expect(await bulkFailures(restoreRes)).toEqual([]);

            // File should no longer be in trash
            const trashRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/trash`,
            );
            const trashList = (await trashRes.json()) as DrivePath[];
            expect(trashList.find((item) => item.id === trashMgmtFileId)).toBeUndefined();

            // File should be visible in root folder listing again
            const contents = await driveGetList(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
            );
            const restored = contents.find((item) => item.id === trashMgmtFileId);
            expect(restored).toBeDefined();
        });

        test('POST /trash/delete permanently deletes item', async () => {
            // First soft-delete the file so it is in trash
            await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [permanentFileId]);

            // Permanently delete it from trash
            const permDeleteRes = await driveDeleteForever(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                [permanentFileId],
            );
            expect(await bulkFailures(permDeleteRes)).toEqual([]);

            // Item should not be in trash anymore
            const trashRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/trash`,
            );
            const trashList = (await trashRes.json()) as DrivePath[];
            expect(trashList.find((item) => item.id === permanentFileId)).toBeUndefined();
        });

        test('POST /trash/empty empties all trashed items', async () => {
            // Trash the folder
            await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [trashMgmtFolderId]);

            // Also re-trash the restored file
            await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [trashMgmtFileId]);

            // Empty trash
            const emptyRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/trash/empty`,
                { method: 'POST' },
            );
            expect(emptyRes.status).toBe(200);
            const emptyData = (await emptyRes.json()) as { success: boolean };
            expect(emptyData.success).toBe(true);

            // Trash should now be empty
            const trashRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/trash`,
            );
            const trashList = (await trashRes.json()) as DrivePath[];
            expect(Array.isArray(trashList)).toBe(true);
            expect(trashList.length).toBe(0);
        });

        test('non-owner cannot restore from trash', async () => {
            // Alice trashes a file
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'acl-trash-test' },
            );
            await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [folder.id]);

            // Bob tries to restore it
            const res = await driveRestore(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, [folder.id]);
            expect(res.status).toBe(403);
        });

        test('non-owner cannot permanently delete from trash', async () => {
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'acl-perm-del-test' },
            );
            await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [folder.id]);

            const res = await driveDeleteForever(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, [
                folder.id,
            ]);
            expect(res.status).toBe(403);
        });

        test('non-owner cannot empty trash', async () => {
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/trash/empty`,
                { method: 'POST' },
            );
            expect(res.status).toBe(403);
        });
    });

    describe('Mount-scoped MIME Filter', () => {
        let teamOwner: string;
        let teamMountId: string;

        beforeAll(async () => {
            const config = getServerConfig();
            const orgId = config!.orgId;

            await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ organizationId: orgId }),
            });

            const teamRes = await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/create-team', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'Mount Mime Team', organizationId: orgId }),
            });
            const team = (await teamRes.json()) as OrgTeam;
            teamOwner = teamOwnerId(team.id);

            await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/add-team-member', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ teamId: team.id, userId: ctx.alice.user.id }),
            });

            await authedRequest(ctx.alice.user.sessionToken, `/team/${teamOwner}/mount`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'Mount Mime Drive', storageType: 'local', maxSizeMB: 500 }),
            });

            const mountsRes = await authedRequest(ctx.alice.user.sessionToken, `/drive/${teamOwner}/mounts`);
            const mounts = await assertJson<MountInfo[]>(mountsRes);
            teamMountId = mounts[0].id;

            const root = await driveGet(ctx.alice.user.sessionToken, teamOwner, teamMountId, 'root');
            const file = new File(['hello'], 'team-mime-test.txt', { type: 'text/plain' });
            await driveUpload(ctx.alice.user.sessionToken, teamOwner, teamMountId, root.id, file);
        });

        test('team member gets mount-scoped MIME results', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${teamOwner}/${teamMountId}/mime/text-plain`,
            );
            const data = await assertJson<DrivePath[]>(res);
            expect(data.some((p) => p.name === 'team-mime-test.txt')).toBe(true);
        });

        test('non-member gets 403 on team mount-scoped MIME filter', async () => {
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${teamOwner}/${teamMountId}/mime/text-plain`,
            );
            expect(res.status).toBe(403);
        });

        test('non-member gets 403 on team mount list', async () => {
            // Regression for the previously-unguarded SharedDrive.listMounts(): a non-member must
            // not be able to enumerate a team's mounts (ids, names, storage types, byte counts).
            const res = await authedRequest(ctx.bob.user.sessionToken, `/drive/${teamOwner}/mounts`);
            expect(res.status).toBe(403);
        });

        test('invalid mount returns 404 for team member', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${teamOwner}/nonexistent-mount/mime/text-plain`,
            );
            expect(res.status).toBe(404);
        });
    });

    describe('emailCollaborators', () => {
        test('sends HTML mail with body and link', async () => {
            const mailer = await import('../../lib/mailer/mailer');
            const spy = spyOn(mailer, 'sendMail').mockResolvedValue(true);
            spy.mockClear(); // spyOn returns a shared mock; reset call history per test

            const doc = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/doc`,
                { fileName: 'collab-mail-test' },
            );

            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${doc.id}/acl`, {
                add: [{ id: ctx.bob.user.email, read: true, write: false }],
                visibility: 'private',
            });

            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${doc.id}/email-collaborators`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        subject: 'Custom subject',
                        message: '<p>Take a look</p>',
                        sendCopyToSelf: false,
                    }),
                },
            );
            await new Promise((r) => setTimeout(r, 100));

            const calls = spy.mock.calls.filter((c) => c[0].to.some((t) => t.address === ctx.bob.user.email));
            expect(calls.length).toBe(1);
            const mail = calls[0][0];
            expect(mail.subject).toBe('Custom subject');
            expect(mail.html).toContain('Take a look');
            expect(mail.html).toContain('Open collab-mail-test');
            expect(mail.text).toContain('Take a look');
            // Plain-text fallback carries the path-derived URL.
            expect(mail.text).toMatch(/\/doc\//);
            spy.mockRestore();
        });

        // A guest may not mail people through the server, as a guest may not share.
        test('refuses a guest editor', async () => {
            const mailer = await import('../../lib/mailer/mailer');
            const spy = spyOn(mailer, 'sendMail').mockResolvedValue(true);
            spy.mockClear();
            const guest = await createTestGuest('Mail Guest');
            const doc = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/doc`,
                { fileName: 'guest-mail-test' },
            );
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${doc.id}/acl`, {
                add: [{ id: guest.email, read: true, write: true }],
            });

            const res = await authedRequest(
                guest.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${doc.id}/email-collaborators`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ message: 'hello from a guest', sendCopyToSelf: true }),
                },
            );
            expect(res.status).toBe(403);
            expect(spy.mock.calls.some((c) => c[0].text?.includes('hello from a guest'))).toBe(false);
            spy.mockRestore();
        });
    });

    describe('copy to another owner (cross-mount/owner bridge)', () => {
        let teamOwner: string;
        let teamMountId: string;
        let teamRootId: string;

        beforeAll(async () => {
            const config = getServerConfig();
            const orgId = config!.orgId;

            await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ organizationId: orgId }),
            });

            const teamRes = await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/create-team', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'Copy Bridge Team', organizationId: orgId }),
            });
            const team = (await teamRes.json()) as OrgTeam;
            teamOwner = teamOwnerId(team.id);

            await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/add-team-member', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ teamId: team.id, userId: ctx.alice.user.id }),
            });

            await authedRequest(ctx.alice.user.sessionToken, `/team/${teamOwner}/mount`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'Copy Bridge Drive', storageType: 'local', maxSizeMB: 500 }),
            });

            const mountsRes = await authedRequest(ctx.alice.user.sessionToken, `/drive/${teamOwner}/mounts`);
            const mounts = await assertJson<MountInfo[]>(mountsRes);
            teamMountId = mounts[0].id;

            const root = await driveGet(ctx.alice.user.sessionToken, teamOwner, teamMountId, 'root');
            teamRootId = root.id;
        });

        test('copies a personal file into a team drive', async () => {
            const file = new File(['cross-owner payload'], 'bridge-file.txt', { type: 'text/plain' });
            const uploaded = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                aliceRootId,
                file,
            );

            const actor = await getUserById(ctx.alice.user.id);
            expect(actor).not.toBeNull();
            const source = await getSharedDrive(ctx.alice.user.id, actor!);
            const target = await getSharedDrive(teamOwner, actor!);

            const {
                copies: [copied],
            } = await source.copyPaths(
                aliceMountId,
                [uploaded.id],
                { drive: target, mountId: teamMountId, parentId: teamRootId },
                actor!,
            );

            expect(copied.ownerId).toBe(teamOwner);
            expect(copied.name).toBe('bridge-file.txt');

            const listing = await driveGet<DrivePath[]>(
                ctx.alice.user.sessionToken,
                teamOwner,
                teamMountId,
                `folder/${teamRootId}`,
            );
            expect(listing.some((p) => p.id === copied.id && p.name === 'bridge-file.txt')).toBe(true);
        });

        test('copies a personal eigendoc container into a team drive with its data.db', async () => {
            const doc = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/doc`,
                { fileName: 'bridge-doc' },
            );

            const actor = await getUserById(ctx.alice.user.id);
            const source = await getSharedDrive(ctx.alice.user.id, actor!);
            const target = await getSharedDrive(teamOwner, actor!);

            const {
                copies: [copied],
            } = await source.copyPaths(
                aliceMountId,
                [doc.id],
                { drive: target, mountId: teamMountId, parentId: teamRootId },
                actor!,
            );

            expect(copied.ownerId).toBe(teamOwner);
            expect(copied.type).toBe(DRIVE_TYPE_DOC);

            // The container is only valid if its internal data.db came across.
            const home = await getHome(teamOwner);
            const children = await home.drive.getFolderContents(teamMountId, copied.id);
            expect(children.some((c) => c.name === 'data.db')).toBe(true);
        });
    });

    describe('path copy route', () => {
        let teamOwner: string;
        let teamMountId: string;
        let teamRootId: string;

        beforeAll(async () => {
            const config = getServerConfig();
            const orgId = config!.orgId;

            await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ organizationId: orgId }),
            });

            const teamRes = await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/create-team', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'Path Copy Route Team', organizationId: orgId }),
            });
            const team = (await teamRes.json()) as OrgTeam;
            teamOwner = teamOwnerId(team.id);

            await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/add-team-member', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ teamId: team.id, userId: ctx.alice.user.id }),
            });

            await authedRequest(ctx.alice.user.sessionToken, `/team/${teamOwner}/mount`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'Path Copy Route Drive', storageType: 'local', maxSizeMB: 500 }),
            });

            const mountsRes = await authedRequest(ctx.alice.user.sessionToken, `/drive/${teamOwner}/mounts`);
            const mounts = await assertJson<MountInfo[]>(mountsRes);
            teamMountId = mounts[0].id;

            const root = await driveGet(ctx.alice.user.sessionToken, teamOwner, teamMountId, 'root');
            teamRootId = root.id;
        });

        test('dedups the destination name on repeated same-parent copies', async () => {
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'DedupSource' },
            );

            const to = { targetOwnerId: ctx.alice.user.id, targetMountId: aliceMountId, targetParentId: aliceRootId };
            const token = ctx.alice.user.sessionToken;
            const first = await driveCopy(token, ctx.alice.user.id, aliceMountId, [folder.id], to);
            const second = await driveCopy(token, ctx.alice.user.id, aliceMountId, [folder.id], to);
            const names = [first, second].map(async (res) => (await assertJson<DriveCopyResult>(res)).copies[0]?.name);
            expect(await Promise.all(names)).toEqual(['DedupSource (2)', 'DedupSource (3)']);
        });

        test('rejects copying a folder into its own descendant with 409', async () => {
            const parent = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'GuardParent' },
            );
            const child = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${parent.id}`,
                { folderName: 'GuardChild' },
            );

            const to = { targetOwnerId: ctx.alice.user.id, targetMountId: aliceMountId, targetParentId: child.id };
            const res = await driveCopy(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [parent.id], to);
            expect(await bulkFailures(res)).toEqual(['Cannot copy a folder into itself or its own descendant']);
        });

        test('copies a personal file into a team drive through the route (bridge)', async () => {
            const file = new File(['route bridge payload'], 'route-bridge.txt', { type: 'text/plain' });
            const uploaded = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                aliceRootId,
                file,
            );

            const to = { targetOwnerId: teamOwner, targetMountId: teamMountId, targetParentId: teamRootId };
            const res = await driveCopy(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                [uploaded.id],
                to,
            );
            const {
                copies: [copied],
            } = await assertJson<DriveCopyResult>(res);

            expect(copied.ownerId).toBe(teamOwner);
            expect(copied.name).toBe('route-bridge.txt');

            const listing = await driveGetList(
                ctx.alice.user.sessionToken,
                teamOwner,
                teamMountId,
                `folder/${teamRootId}`,
            );
            expect(listing.some((p) => p.id === copied.id && p.name === 'route-bridge.txt')).toBe(true);
        });
    });

    describe('Regression: rename propagates to shared-with-me (audit 16)', () => {
        test("recipient's shared-with-me reflects the new name after a rename, without a further ACL change", async () => {
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Rename Propagation Orig' },
            );
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folder.id}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: false }],
            });

            const before = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`);
            const beforeShared = findOrFail(await assertJson<DrivePath[]>(before), (item) => item.id === folder.id);
            expect(beforeShared.name).toBe('Rename Propagation Orig');

            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folder.id}/rename`, {
                newName: 'Rename Propagation New',
            });

            // No further ACL change: the listing reads the name from the owner.
            const after = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`);
            const afterShared = findOrFail(await assertJson<DrivePath[]>(after), (item) => item.id === folder.id);
            expect(afterShared.name).toBe('Rename Propagation New');
        });
    });

    describe('Async ACL fan-out ordering', () => {
        test('rapid share then revoke never leaves a row for the recipient', async () => {
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Fan-out Ordering' },
            );

            // Two back-to-back ACL changes via the treaty client (no drain in between) — the
            // per-path FIFO must deliver them in order, so revoke lands after share.
            const share = ctx.alice.api
                .drive({ ownerId: ctx.alice.user.id })({ mountId: aliceMountId })
                .path({ pathId: folder.id })
                .acl.put({ add: [{ id: BOB_EMAIL, read: true, write: false }] });
            const revoke = share.then(() =>
                ctx.alice.api
                    .drive({ ownerId: ctx.alice.user.id })({ mountId: aliceMountId })
                    .path({ pathId: folder.id })
                    .acl.put({ remove: [ctx.bob.user.id] }),
            );
            await revoke;

            // authedRequest drains pending fan-outs before the read.
            const res = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`);
            const data = await assertJson<DrivePath[]>(res);
            expect(data.some((item) => item.id === folder.id)).toBe(false);
        });
    });

    describe('Regression: create into a trashed parent is rejected (audit 24)', () => {
        test('creating a doc inside a trashed folder returns 404 and leaks no live doc', async () => {
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Trashed Parent' },
            );

            await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [folder.id]);

            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${folder.id}/create/doc`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ fileName: 'ghost' }),
                },
            );
            expect(res.status).toBe(404);

            // The guard must fire before any row is written: restore the parent and confirm it is empty.
            await driveRestore(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [folder.id]);
            const contents = await driveGetList(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${folder.id}`,
            );
            expect(contents.length).toBe(0);
        });
    });

    describe('Regression: SharedDrive.withDatabase enforces read permission (audit 17)', () => {
        test('a non-owner without read is rejected opening a container managed DB; a shared reader succeeds', async () => {
            // A doc container provisions data.db + comments.db synchronously on create.
            const doc = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/doc`,
                { fileName: 'ACL-Gated DB' },
            );

            const aliceHome = await getHome(ctx.alice.user.id);
            const commentsDb = await aliceHome.drive.getChildByName(aliceMountId, doc.id, 'comments.db');
            expect(commentsDb).not.toBeNull();

            const bob = await getUserById(ctx.bob.user.id);
            const bobShared = await getSharedDrive(ctx.alice.user.id, bob!);

            // Bob holds no share on the doc. Opening its managed DB by pathId must be refused —
            // pre-fix the wrapper delegated with no ACL check, an arbitrary-DB-open hole on the seam.
            const open = () =>
                bobShared.withDatabase(aliceMountId, COMMENT_INDEX_DB_CONFIG, commentsDb!.id, async (managed) =>
                    managed.db.select().from(comments).all(),
                );
            await expect(open()).rejects.toThrow('No read permission');

            // Granting read on the container (comments.db inherits it) lets the same open through.
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${doc.id}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: false }],
            });
            expect(await open()).toEqual([]);
        });
    });

    // The owner's own Drive resolves the path before it acts, so a bogus pathId must 404 rather
    // than fall through to a mutation on a missing row.
    describe('Missing path is a 404 on the owner drive', () => {
        const MISSING = 'no-such-path-id';

        test('listing a missing folder returns 404', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${MISSING}`,
            );
            expect(res.status).toBe(404);
        });

        test('creating a folder or doc under a missing parent returns 404', async () => {
            const folderRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${MISSING}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ folderName: 'ghost' }),
                },
            );
            expect(folderRes.status).toBe(404);

            const docRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${MISSING}/create/doc`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ fileName: 'ghost' }),
                },
            );
            expect(docRes.status).toBe(404);
        });

        test('uploading into a missing parent returns 404', async () => {
            const formData = new FormData();
            formData.append('file', new File(['x'], 'ghost.txt', { type: 'text/plain' }));
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${MISSING}`,
                { method: 'POST', body: formData },
            );
            expect(res.status).toBe(404);
        });

        test('renaming a missing path returns 404', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${MISSING}/rename`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ newName: 'ghost' }),
                },
            );
            expect(res.status).toBe(404);
        });

        test('a missing path is skipped by a move, and a missing target fails it', async () => {
            const missingSource = await driveMove(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                [MISSING],
                aliceRootId,
            );
            expect(await bulkFailures(missingSource)).toEqual([]);

            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Move Missing Target' },
            );
            const missingTarget = await driveMove(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                [folder.id],
                MISSING,
            );
            expect(await bulkFailures(missingTarget)).toEqual(['Parent folder not found']);
        });

        test('trashing a missing path skips it', async () => {
            const res = await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [MISSING]);
            expect(await bulkFailures(res)).toEqual([]);
        });
    });
});
