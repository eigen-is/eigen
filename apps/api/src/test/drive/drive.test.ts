import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { SHARE_MESSAGE_MAX_LENGTH } from '@workspace/lib/constants/mail';
import { testRef } from '@workspace/lib/test/reference';
import type { DrivePath, MountInfo } from '@workspace/lib/types';
import {
    DRIVE_TYPE_DOC,
    DRIVE_TYPE_SHEETS,
    DRIVE_TYPE_SLIDES,
    DRIVE_TYPE_STICKIES,
    teamOwnerId,
} from '@workspace/lib/types';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { DriveCopyResult } from '@workspace/lib/types/drive';
import { newMediaName } from '@workspace/lib/validation';
import { COMMENT_INDEX_DB_CONFIG } from '../../lib/chat/comment-db-config';
import { comments } from '../../lib/chat/comment-schema';
import { getPublicConfig } from '../../lib/config/server-config';
import { arePublicLinksEnabled, updateServerSettings } from '../../lib/config/server-settings';
import { contentDisposition } from '../../lib/core/http';
import { getSharedDrive } from '../../lib/drive/get-drive';
import { getHome } from '../../lib/home/get-home';
import type { Mount } from '../../lib/mount';
import { getUserById } from '../../lib/user';
import { seedEigendoc } from '../fixtures/golden-documents';
import { mailing } from '../mail-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestContext } from '../setup';
import {
    addMember,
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
    firstMountId,
    getTestContext,
    TEST_PNG_BYTES,
} from '../setup';
import { testUnlessRoot, whileUnreadable } from '../unreadable-test-helpers';
import { eventually, findOrFail, present } from '../wait-test-helpers';
import { webdavRequest } from '../webdav/setup';

const BOB_EMAIL = 'bob@test.eigen.is';
const CHARLIE_EMAIL = 'charlie@test.eigen.is';

describe('Drive', () => {
    let ctx: TestContext;
    let aliceRootId: string;
    // A fresh folder per run in Alice's root, so a rerun finds none of the names below taken.
    let runFolderId: string;
    let runFolderName: string;
    let aliceMountId: string;

    beforeAll(async () => {
        ctx = await getTestContext();

        aliceMountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
        aliceRootId = (await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, 'root')).id;
        runFolderName = `drive-${crypto.randomUUID()}`;
        runFolderId = (
            await drivePost(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `folder/${aliceRootId}`, {
                folderName: runFolderName,
            })
        ).id;
    });

    // Changes the ACL of one of Alice's paths, as Alice.
    function aliceSetsAcl(pathId: string, change: Record<string, unknown>) {
        return drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${pathId}/acl`, change);
    }

    // A folder of Alice's for one test, so no test leans on what another left behind. It is made through the drive,
    // not a request, so the setup of a test spends none of the app's rate limit.
    async function ownFolder(parentId = runFolderId): Promise<string> {
        const home = await getHome(ctx.alice.user.id);
        return (await home.drive.createFolder(aliceMountId, parentId, crypto.randomUUID(), home.user)).id;
    }

    describe('Mounts', () => {
        test('list mounts returns default mount', async () => {
            const { data, error } = await ctx.alice.api.drive({ ownerId: ctx.alice.user.id }).mounts.get();
            expect(error).toBeNull();
            expect(data?.map((mount) => [mount.id, mount.isDefault])).toEqual([['default', true]]);
        });

        test('root folder exists', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/root`,
            );
            const root = await assertJson<DrivePath>(res);
            expect([root.id, root.parentId, root.type]).toEqual([aliceRootId, null, 'folder']);
        });

        test('a malformed ownerId is rejected with 400, not 404', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, '/drive/not-a-valid-owner-id/mounts');
            expect(res.status).toBe(400);
        });
    });

    describe('Folder Operations', () => {
        async function createTestFolder(parentId: string): Promise<DrivePath> {
            return drivePost(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `folder/${parentId}`, {
                folderName: 'Test Folder',
            });
        }

        test('create folder', async () => {
            const data = await createTestFolder(await ownFolder());

            expect(data.name).toBe('Test Folder');
            expect(data.type).toBe('folder');
        });

        test('folder appears in listing', async () => {
            const parentId = await ownFolder();
            const { id: folderId } = await createTestFolder(parentId);
            const contents = await driveGetList(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${parentId}`,
            );

            const folder = findOrFail(contents, (item) => item.id === folderId);
            expect(folder.name).toBe('Test Folder');
        });

        test('rename folder', async () => {
            const { id: folderId } = await createTestFolder(await ownFolder());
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
            const parentId = await ownFolder();
            const { id: folderId } = await createTestFolder(parentId);
            await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [folderId]);

            const contents = await driveGetList(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${parentId}`,
            );
            const deleted = contents.find((item: DrivePath) => item.id === folderId);
            expect(deleted).toBeUndefined();
        });

        test('create folder with slash in name returns 400', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${runFolderId}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ folderName: 'a/b' }),
                },
            );
            expect(res.status).toBe(400);
        });
    });

    describe('File Upload & Management', () => {
        const testFileContent = 'Hello, Eigen test!';
        const testFileName = 'test-file.txt';

        // The test file, uploaded into a folder of its own.
        async function uploadTestFile(): Promise<{ uploadFolderId: string; uploaded: DrivePath }> {
            const uploadFolderId = await ownFolder();
            const file = new File([testFileContent], testFileName, { type: 'text/plain' });
            const uploaded = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                uploadFolderId,
                file,
            );
            return { uploadFolderId, uploaded };
        }

        test('upload file', async () => {
            const { uploaded: data } = await uploadTestFile();

            expect(data.name).toBe(testFileName);
            expect(data.size).toBe(testFileContent.length);
            expect(data.mimeType).toStartWith('text/plain');
        });

        test('file appears in folder listing', async () => {
            const {
                uploadFolderId,
                uploaded: { id: uploadedFileId },
            } = await uploadTestFile();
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
            await uploadTestFile();
            const { data: size } = await ctx.alice.api.home({ ownerId: ctx.alice.user.id }).size.get();

            const { drive, total } = present(size, 'the home size');
            expect(drive.default.used).toBeGreaterThanOrEqual(testFileContent.length);
            expect(total.used).toBeGreaterThanOrEqual(drive.default.used);
        });

        test('download file returns correct content', async () => {
            const { id: uploadedFileId } = (await uploadTestFile()).uploaded;
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${uploadedFileId}/download`,
            );
            expect(res.status).toBe(200);
            const buffer = await res.arrayBuffer();
            const text = new TextDecoder().decode(buffer);
            expect(text).toBe(testFileContent);
        });

        testUnlessRoot('a file the disk refuses is an outage to a reader, not a missing file', async () => {
            const { id } = (await uploadTestFile()).uploaded;
            const { drive } = await getHome(ctx.alice.user.id);
            const file = present(await drive.downloadFile(aliceMountId, id), 'the stored file');
            const download = () =>
                authedRequest(
                    ctx.alice.user.sessionToken,
                    `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${id}/download`,
                );
            await whileUnreadable(present(file.name, 'its path'), 'folder', async () => {
                expect((await download()).status).toBe(503);
            });
            expect(await (await download()).text()).toBe(testFileContent);
        });

        test('download has content-disposition and cache headers', async () => {
            const { id: uploadedFileId } = (await uploadTestFile()).uploaded;
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${uploadedFileId}/download`,
            );
            expect(res.status).toBe(200);
            expect(res.headers.get('content-disposition')).toContain('attachment');
            expect(res.headers.get('cache-control')).toContain('no-cache');
            expect(res.headers.get('etag')).toMatch(/^(W\/)?"[^"]+"$/);
        });

        test('Bob cannot download without permission', async () => {
            const { id: uploadedFileId } = (await uploadTestFile()).uploaded;
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${uploadedFileId}/download`,
            );
            expect(res.status).toBe(403);
            expect(await res.text()).toBe('No read permission');
        });

        test('upload image generates thumbnail', async () => {
            const uploadFolderId = await ownFolder();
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

            expect(data.name).toBe('test-image.png');
            // An upload gets its thumbnail in the background.
            const { thumbnail } = await eventually(
                async () => {
                    const path = await driveGet(
                        ctx.alice.user.sessionToken,
                        ctx.alice.user.id,
                        aliceMountId,
                        `path/${data.id}`,
                    );
                    return path.thumbnail === null ? undefined : path;
                },
                'the thumbnail of the uploaded image',
                4_000,
            );
            expect(thumbnail).toBe(`${data.id}.webp`);
        });

        test('upload invalid image has no thumbnail', async () => {
            const uploadFolderId = await ownFolder();
            const invalidPng = Buffer.from('not-a-png', 'utf-8');
            const imageFile = new File([invalidPng], 'invalid.png', { type: 'image/png' });
            const data = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                uploadFolderId,
                imageFile,
            );

            expect(data.name).toBe('invalid.png');
            expect(data.thumbnail).toBeNull(); // No thumbnail for invalid image
        });

        test('rename file', async () => {
            const { id: uploadedFileId } = (await uploadTestFile()).uploaded;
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
            const { id: uploadedFileId } = (await uploadTestFile()).uploaded;
            const targetFolder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${runFolderId}`,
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
            const { id: uploadedFileId } = (await uploadTestFile()).uploaded;
            const res = await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [
                uploadedFileId,
            ]);
            expect(res.status).toBe(200);
        });
    });

    describe('Shared by me', () => {
        const PAST = new Date('2020-01-21T00:00:00Z');

        async function aliceMount(): Promise<Mount> {
            const { drive } = await getHome(ctx.alice.user.id);
            return findOrFail(drive.getMounts(), (mount) => mount.id === aliceMountId);
        }

        // Which of the ids the list holds, each as often as it is there.
        async function listed(...ids: string[]): Promise<string[]> {
            const url = `/drive/${ctx.alice.user.id}/shared/by-me`;
            const paths = await assertJson<DrivePath[]>(await authedRequest(ctx.alice.user.sessionToken, url));
            return paths.map((path) => path.id).filter((id) => ids.includes(id));
        }

        test.each(['link', 'public-read', 'public-write'])(
            'lists an item only its %s access opens',
            async (visibility) => {
                const folderId = await ownFolder();
                await aliceSetsAcl(folderId, { visibility });
                expect(await listed(folderId)).toEqual([folderId]);
            },
        );

        test('leaves out an item whose link has ended', async () => {
            const folderId = await ownFolder();
            await aliceSetsAcl(folderId, { visibility: 'link' });
            expect(await listed(folderId)).toEqual([folderId]);
            await (await aliceMount()).updatePath(folderId, { visibilityExpiresAt: PAST });
            expect(await listed(folderId)).toEqual([]);
        });

        test('lists what only a link shares while public links are on, and what a person has always', async () => {
            const linkId = await ownFolder();
            const signedInId = await ownFolder();
            const personId = await ownFolder();
            await aliceSetsAcl(linkId, { visibility: 'link' });
            await aliceSetsAcl(signedInId, { visibility: 'public-read' });
            await aliceSetsAcl(personId, {
                add: [{ id: BOB_EMAIL, read: true, write: false }],
                visibility: 'link',
            });
            const all = [linkId, signedInId, personId];
            try {
                await updateServerSettings({ sharing: { publicLinks: false } });
                expect((await listed(...all)).sort()).toEqual([signedInId, personId].sort());
            } finally {
                await updateServerSettings({ sharing: { publicLinks: true } });
            }
            expect((await listed(...all)).sort()).toEqual(all.sort());
        });

        test('leaves out a public item in the trash, on its own or with the folder around it', async () => {
            const aloneId = await ownFolder();
            const aroundId = await ownFolder();
            const insideId = await ownFolder(aroundId);
            for (const id of [aloneId, insideId]) await aliceSetsAcl(id, { visibility: 'link' });
            expect((await listed(aloneId, insideId)).sort()).toEqual([aloneId, insideId].sort());
            await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [aloneId, aroundId]);
            expect(await listed(aloneId, insideId)).toEqual([]);
        });

        test('leaves out the parts of a document, also one with an old grant in its row', async () => {
            const home = await getHome(ctx.alice.user.id);
            const doc = await home.drive.create(aliceMountId, runFolderId, crypto.randomUUID(), 'doc', home.user);
            const mount = await aliceMount();
            const publicPart = await mount.createFolder(doc.id, 'old public part');
            const grantedPart = await mount.createFolder(doc.id, 'old granted part');
            await mount.updatePath(publicPart, { visibility: 'link' });
            await mount.updatePath(grantedPart, { acl: [{ id: testRef(ctx.bob.user.id), read: true, write: false }] });
            await aliceSetsAcl(doc.id, { visibility: 'link' });
            expect(await listed(doc.id, publicPart, grantedPart)).toEqual([doc.id]);
        });

        test('lists an item shared with a person once, public too or not', async () => {
            const personId = await ownFolder();
            const bothId = await ownFolder();
            const add = [{ id: BOB_EMAIL, read: true, write: false }];
            await aliceSetsAcl(personId, { add });
            await aliceSetsAcl(bothId, { add, visibility: 'link' });
            expect((await listed(personId, bothId)).sort()).toEqual([personId, bothId].sort());
        });
    });

    describe('Sharing & ACL', () => {
        // Sets Bob's entry on the folder, as Alice unless another token is given.
        function shareWithBob(folderId: string, write: boolean, token = ctx.alice.user.sessionToken) {
            return drivePut(token, ctx.alice.user.id, aliceMountId, `path/${folderId}/acl`, {
                add: [{ id: ctx.bob.user.id, read: true, write }],
            });
        }

        // A fresh folder at one step of the story: unshared, shared with Bob to read (by his address in capitals),
        // upgraded to write, or revoked after the upgrade.
        async function sharedFolder(step: 'unshared' | 'read' | 'write' | 'revoked'): Promise<string> {
            const folderId = await ownFolder();
            if (step === 'unshared') return folderId;
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderId}/acl`, {
                add: [{ id: BOB_EMAIL.toUpperCase(), read: true, write: false }],
            });
            if (step === 'read') return folderId;
            await shareWithBob(folderId, true);
            if (step === 'revoked') {
                await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderId}/acl`, {
                    remove: [ctx.bob.user.id],
                });
            }
            return folderId;
        }

        // A file Bob uploaded while he could write, in a folder he then stepped down to read himself.
        async function bobsFileAfterDowngrade(): Promise<{ sharedFolderId: string; bobSharedFileId: string }> {
            const sharedFolderId = await sharedFolder('write');
            const file = new File(['shared content'], 'shared-file.txt', { type: 'text/plain' });
            const uploaded = await driveUpload(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                sharedFolderId,
                file,
            );
            await shareWithBob(sharedFolderId, false, ctx.bob.user.sessionToken);
            return { sharedFolderId, bobSharedFileId: uploaded.id };
        }

        test('Bob cannot access Alice folder before sharing', async () => {
            const sharedFolderId = await sharedFolder('unshared');
            // Assert the denial status directly — driveGetList would mask a 403 as an empty list.
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${sharedFolderId}`,
            );
            expect(res.status).toBe(403);
        });

        test('Bob has no read/write permissions before sharing', async () => {
            const sharedFolderId = await sharedFolder('unshared');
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
            const sharedFolderId = await sharedFolder('unshared');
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
            const sharedFolderId = await sharedFolder('read');
            const url = `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${sharedFolderId}`;
            const bobs = await assertJson<DrivePath[]>(await authedRequest(ctx.bob.user.sessionToken, url));
            const alices = await assertJson<DrivePath[]>(await authedRequest(ctx.alice.user.sessionToken, url));
            expect(bobs.map((item) => item.id)).toEqual(alices.map((item) => item.id));
        });

        // Drive's /root URL asks for the root by this route, so a sharee's /root for Alice must find nothing.
        test("Bob is refused Alice's root, and a visitor without a login too", async () => {
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/root`,
            );
            const body = await res.text();
            expect(body === '' || body === 'null').toBe(true);
            const url = `http://localhost/drive/${ctx.alice.user.id}/${aliceMountId}/root`;
            expect((await app.handle(new Request(url))).status).toBe(401);
        });

        test('Bob has read but no write permission on shared folder', async () => {
            const sharedFolderId = await sharedFolder('read');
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
            const sharedFolderId = await sharedFolder('read');
            const res = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`);
            const data = await assertJson<DrivePath[]>(res);
            const shared = findOrFail(data, (item) => item.id === sharedFolderId);
            expect<unknown>(shared.acl).toEqual([{ id: ctx.bob.user.id, read: true, write: false }]);
        });

        test('Alice sees folder in shared-by-me', async () => {
            const sharedFolderId = await sharedFolder('read');
            const res = await authedRequest(ctx.alice.user.sessionToken, `/drive/${ctx.alice.user.id}/shared/by-me`);
            const data = await assertJson<DrivePath[]>(res);
            const shared = findOrFail(data, (item) => item.id === sharedFolderId);
            expect<unknown>(shared.acl).toEqual([{ id: ctx.bob.user.id, read: true, write: false }]);
        });

        test('Bob cannot upload file while folder is read-only', async () => {
            const sharedFolderId = await sharedFolder('read');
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

            expect(res.status).toBe(403);
            expect(await res.text()).toBe('No write permission');

            const contents = await driveGetList(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${sharedFolderId}`,
            );
            expect(contents.find((item: DrivePath) => item.name === 'read-only-blocked.txt')).toBeUndefined();
        });

        test('Bob cannot create a document while folder is read-only', async () => {
            const sharedFolderId = await sharedFolder('read');
            const list = async () =>
                (
                    await driveGetList(
                        ctx.alice.user.sessionToken,
                        ctx.alice.user.id,
                        aliceMountId,
                        `folder/${sharedFolderId}`,
                    )
                ).map((item) => item.id);
            const before = await list();
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${sharedFolderId}/create/doc`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ fileName: 'read-only-doc' }),
                },
            );

            expect(res.status).toBe(403);
            expect(await res.text()).toBe('No write permission');
            expect(await list()).toEqual(before);
        });

        // A user who may not write never holds the owner's home, not even for the length of the refusal.
        test("a refused upload never holds the owner's home", async () => {
            const sharedFolderId = await sharedFolder('read');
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
            const sharedFolderId = await sharedFolder('read');
            const res = await authedRequest(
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
            expect(res.status).toBe(403);
            expect(await res.text()).toBe('No permission to change sharing');

            const folder = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${sharedFolderId}`,
            );
            expect<unknown>(folder.acl).toEqual([{ id: ctx.bob.user.id, read: true, write: false }]);
        });

        test('Alice upgrades Bob to write access', async () => {
            const sharedFolderId = await sharedFolder('read');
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
            const sharedFolderId = await sharedFolder('write');
            const write = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                sharedFolderId,
            );
            expect(write.canWrite).toBe(true);
        });

        test('Bob can create folder inside shared folder', async () => {
            const sharedFolderId = await sharedFolder('write');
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
            const sharedFolderId = await sharedFolder('write');
            const file = new File(['shared content'], 'shared-file.txt', { type: 'text/plain' });
            const data = await driveUpload(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                sharedFolderId,
                file,
            );
            expect(data.name).toBe('shared-file.txt');
        });

        test('Bob can change ACL of shared item when he has write access', async () => {
            const sharedFolderId = await sharedFolder('write');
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
            const { sharedFolderId } = await bobsFileAfterDowngrade();
            const write = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                sharedFolderId,
            );
            expect(write.canWrite).toBe(false);
        });

        test('shared-with-me reflects ACL downgrade', async () => {
            const { sharedFolderId } = await bobsFileAfterDowngrade();
            const res = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`);
            const data = await assertJson<DrivePath[]>(res);
            const shared = findOrFail(data, (item) => item.id === sharedFolderId);
            expect<unknown>(shared.acl).toEqual([{ id: ctx.bob.user.id, read: true, write: false }]);
        });

        test('Bob cannot rename a file in the folder while it is read-only', async () => {
            const { bobSharedFileId } = await bobsFileAfterDowngrade();
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${bobSharedFileId}/rename`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ newName: 'renamed-while-read-only.txt' }),
                },
            );
            expect(res.status).toBe(403);
            expect(await res.text()).toBe('No write permission');

            const file = await driveGet<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `file/${bobSharedFileId}`,
            );
            expect(file.name).toBe('shared-file.txt');
        });

        test('Alice restores Bob write access', async () => {
            const { sharedFolderId } = await bobsFileAfterDowngrade();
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
            const { sharedFolderId, bobSharedFileId } = await bobsFileAfterDowngrade();
            await shareWithBob(sharedFolderId, true);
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
            const sharedFolderId = await sharedFolder('write');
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
            const sharedFolderId = await sharedFolder('revoked');
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${sharedFolderId}`,
            );
            expect(res.status).toBe(403);
        });

        test('Bob has no read permission after revoke', async () => {
            const sharedFolderId = await sharedFolder('revoked');
            const read = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                sharedFolderId,
            );
            expect(read.canRead).toBe(false);
        });

        test('Bob no longer sees folder in shared-with-me after revoke', async () => {
            const sharedFolderId = await sharedFolder('revoked');
            const res = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`);
            const data = await assertJson<DrivePath[]>(res);
            expect(data.find((item) => item.id === sharedFolderId)).toBeUndefined();
        });

        test('Bob cannot import into a document while its folder is read-only', async () => {
            const sharedFolderId = await sharedFolder('read');
            const doc = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${sharedFolderId}/create/doc`,
                { fileName: 'import-target' },
            );
            const read = () =>
                driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${doc.id}`);
            const before = await read();

            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${doc.id}/import?format=docx&mode=replace`,
                { method: 'POST', body: 'imported over a read-only document' },
            );

            expect([res.status, await res.text()]).toEqual([403, 'No write permission']);
            expect(await read()).toEqual(before);
        });

        test('a guest with write cannot change sharing', async () => {
            const guest = await createTestGuest('Gus');
            const folderId = await ownFolder();
            await aliceSetsAcl(folderId, { add: [{ id: guest.email, read: true, write: true }] });
            const read = () =>
                driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderId}`);
            const before = await read();

            const res = await authedRequest(
                guest.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${folderId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ add: [{ id: ctx.charlie.user.email, read: true, write: false }] }),
                },
            );

            expect([res.status, await res.text()]).toEqual([403, 'Guests cannot access this resource']);
            expect((await read()).acl).toEqual(before.acl);
        });
    });

    describe('ACL inheritance on nested paths', () => {
        // A fresh parent, a folder in it and a file in that, with the parent shared with Bob as far as the step says.
        async function nestedTree(share: 'none' | 'read' | 'write') {
            const inheritedParentId = await ownFolder();
            const childFolder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${inheritedParentId}`,
                { folderName: 'Inherited ACL Child' },
            );
            const childFile = new File(['inheritance'], 'inherited.txt', { type: 'text/plain' });
            const uploaded = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                childFolder.id,
                childFile,
            );
            if (share !== 'none')
                await aliceSetsAcl(inheritedParentId, { add: [{ id: BOB_EMAIL, read: true, write: false }] });
            if (share === 'write')
                await aliceSetsAcl(inheritedParentId, { add: [{ id: ctx.bob.user.id, read: true, write: true }] });
            return { inheritedParentId, inheritedChildFolderId: childFolder.id, inheritedChildFileId: uploaded.id };
        }

        test('Bob cannot read nested file before parent is shared', async () => {
            const { inheritedChildFileId } = await nestedTree('none');
            const read = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                inheritedChildFileId,
            );
            expect(read.canRead).toBe(false);
        });

        test('Alice shares parent folder with Bob (read-only)', async () => {
            const { inheritedParentId } = await nestedTree('none');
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
            const { inheritedChildFolderId, inheritedChildFileId } = await nestedTree('read');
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
            const { inheritedChildFolderId } = await nestedTree('read');
            const folderWrite = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                inheritedChildFolderId,
            );
            expect(folderWrite.canWrite).toBe(false);
        });

        test('Alice upgrades parent ACL to write', async () => {
            const { inheritedParentId } = await nestedTree('read');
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
            const { inheritedChildFolderId } = await nestedTree('write');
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
            const { inheritedParentId, inheritedChildFolderId, inheritedChildFileId } = await nestedTree('write');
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
        const CHARLIE_EMAIL = 'charlie@test.eigen.is';

        // A fresh parent shared with Bob to read, and a folder in it.
        async function additiveTree() {
            const parentId = await ownFolder();
            const child = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${parentId}`,
                { folderName: 'Additive Child' },
            );
            await aliceSetsAcl(parentId, { add: [{ id: BOB_EMAIL, read: true, write: false }] });
            return child.id;
        }

        test('Bob inherits read from parent even when child has ACL for another user', async () => {
            const childFolderId = await additiveTree();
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
            const childFolderId = await additiveTree();
            const put = await drivePut(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${childFolderId}/acl`,
                {
                    add: [
                        { id: ctx.charlie.user.id, read: true, write: true },
                        { id: BOB_EMAIL, read: true, write: true },
                    ],
                },
            );
            expect(put).toEqual({ success: true });

            const write = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                childFolderId,
            );
            expect(write.canWrite).toBe(true);
        });

        test('Removing Bob from child ACL still inherits parent read', async () => {
            const childFolderId = await additiveTree();
            await aliceSetsAcl(childFolderId, { add: [{ id: BOB_EMAIL, read: true, write: true }] });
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
        test('Bob cannot read private folder', async () => {
            const visibilityFolderId = await ownFolder();
            const read = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                visibilityFolderId,
            );
            expect(read.canRead).toBe(false);
        });

        test('Setting public-read allows Bob to read', async () => {
            const visibilityFolderId = await ownFolder();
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
            const visibilityFolderId = await ownFolder();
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
            const visibilityFolderId = await ownFolder();
            await aliceSetsAcl(visibilityFolderId, { visibility: 'public-write' });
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
        // A fresh chain A > B > C with a file in C, and Bob's entry on each folder the ACL names.
        async function layeredTree(acl: { a?: 'read' | 'write'; b?: 'read' | 'write'; c?: 'read' | 'write' }) {
            const folderA = await ownFolder();
            const folderB = await ownFolder(folderA);
            const folderC = await ownFolder(folderB);
            const file = new File(['deep content'], 'deep-file.txt', { type: 'text/plain' });
            const f = await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, folderC, file);
            for (const [folder, level] of [
                [folderA, acl.a],
                [folderB, acl.b],
                [folderC, acl.c],
            ] as const) {
                if (level)
                    await aliceSetsAcl(folder, { add: [{ id: BOB_EMAIL, read: true, write: level === 'write' }] });
            }
            return { folderA, folderB, folderC, fileInC: f.id };
        }

        test('Read in A + write in B: Bob can read A, write B, write C', async () => {
            const { folderA, folderB, folderC, fileInC } = await layeredTree({});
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
            const { folderA, folderB, folderC } = await layeredTree({ a: 'read', b: 'write' });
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
            const { folderA, folderC } = await layeredTree({ b: 'write' });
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
            const { fileInC } = await layeredTree({ a: 'read', b: 'write', c: 'read' });
            const writeFile = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                fileInC,
            );
            expect(writeFile.canWrite).toBe(true);
        });

        test('Removing Bob from B revokes write on C and file (read still from A)', async () => {
            const { folderB, folderC, fileInC } = await layeredTree({ a: 'read', b: 'write', c: 'read' });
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
            const { folderA, folderC, fileInC } = await layeredTree({ a: 'read', c: 'read' });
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
                `folder/${runFolderId}/create/doc`,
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
                `folder/${runFolderId}/create/stickies`,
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
                `folder/${runFolderId}/create/slides`,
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
                `folder/${runFolderId}/create/sheets`,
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
                `folder/${runFolderId}`,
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
            expect(data.map((item) => item.id)).toEqual([aliceRootId]);
        });

        test('breadcrumb for nested folder includes all ancestors', async () => {
            const breadcrumb = await driveGetList(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${nestedFolderId}/breadcrumb`,
            );
            expect(breadcrumb.map((item) => item.name)).toEqual([
                'Drive',
                runFolderName,
                'Breadcrumb L1',
                'Breadcrumb L2',
            ]);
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
            expect(breadcrumb.map((item) => item.name)).toEqual(['Breadcrumb L2']);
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
        test('ACL with valid email succeeds', async () => {
            const folderId = await ownFolder();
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

        test.each([
            ['a word', 'not-an-email'],
            ['a user name', 'justausername'],
            ['an empty string', ''],
        ])('an ACL entry naming %s instead of an address returns 400', async (_what, id) => {
            const folderId = await ownFolder();
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${folderId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id, read: true, write: false }],
                    }),
                },
            );
            expect(res.status).toBe(400);
        });

        test('ACL with one valid and one invalid email returns 400', async () => {
            const folderId = await ownFolder();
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
            const folderId = await ownFolder();
            const put = (id: string) =>
                authedRequest(
                    ctx.alice.user.sessionToken,
                    `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${folderId}/acl`,
                    {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ add: [{ id, read: true, write: true }] }),
                    },
                );
            expect((await put(ctx.bob.user.id)).status).toBe(200);
            expect((await put('garbage')).status).toBe(400);

            const path = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${folderId}`,
            );
            expect<unknown>(path.acl).toEqual([{ id: ctx.bob.user.id, read: true, write: true }]);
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
        // A fresh chain A -> B -> C -> D with a file in D, and no ACL on any of them.
        async function complexTree() {
            const folderA = await ownFolder();
            const folderB = await ownFolder(folderA);
            const folderC = await ownFolder(folderB);
            const folderD = await ownFolder(folderC);
            const file = new File(['deep nested content'], 'deep-nested.txt', { type: 'text/plain' });
            const uploaded = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                folderD,
                file,
            );
            return { folderA, folderB, folderC, folderD, deepFile: uploaded.id };
        }

        test('deep inheritance: read at A, write at C, file in D inherits write', async () => {
            const { folderA, folderB, folderC, folderD, deepFile } = await complexTree();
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
            const { folderA, folderC, folderD } = await complexTree();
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
            const { folderA, folderB, folderD } = await complexTree();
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
            const { folderA, folderB, folderC } = await complexTree();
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
        test('user with no ACL cannot access anything', async () => {
            const boundaryFolder = await ownFolder();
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
            const boundaryFolder = await ownFolder();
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
            const boundaryFolder = await ownFolder();
            // Verify Charlie doesn't have write access to boundaryFolder
            const charlieWrite = await driveGetPermission(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                boundaryFolder,
            );
            expect(charlieWrite.canWrite).toBe(false); // Confirm Charlie has no write access

            const before = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${boundaryFolder}`,
            );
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
            expect(await res.text()).toBe('No permission to change sharing');
            const after = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${boundaryFolder}`,
            );
            expect(after.acl).toEqual(before.acl);
        });

        test('user with write access can modify ACL', async () => {
            const boundaryFolder = await ownFolder();
            await aliceSetsAcl(boundaryFolder, { add: [{ id: BOB_EMAIL, read: true, write: true }] });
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
            const boundaryFolder = await ownFolder();
            await aliceSetsAcl(boundaryFolder, { add: [{ id: BOB_EMAIL, read: true, write: true }] });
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

            const before = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${boundaryFolder}`,
            );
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
            expect(await res.text()).toBe('No permission to change sharing');
            const after = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${boundaryFolder}`,
            );
            expect(after.acl).toEqual(before.acl);
        });

        test('empty ACL array revokes all access except owner', async () => {
            const boundaryFolder = await ownFolder();
            await aliceSetsAcl(boundaryFolder, { add: [{ id: BOB_EMAIL, read: true, write: true }] });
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
            const boundaryFolder = await ownFolder();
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
        // A fresh folder with a folder in it.
        async function visibilityTree() {
            const visibilityFolder = await ownFolder();
            return { visibilityFolder, visibilitySub: await ownFolder(visibilityFolder) };
        }

        test('public-write lets someone write whose own entry only reads', async () => {
            const { visibilityFolder } = await visibilityTree();
            await drivePut(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${visibilityFolder}/acl`,
                {
                    add: [{ id: ctx.bob.user.id, read: true, write: false }],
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
            const { visibilityFolder, visibilitySub } = await visibilityTree();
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
            const { visibilityFolder, visibilitySub } = await visibilityTree();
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
            const { visibilityFolder } = await visibilityTree();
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
            const { visibilityFolder } = await visibilityTree();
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
        test('partially invalid ACL rejects entire update', async () => {
            const aclFolder = await ownFolder();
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
            const aclFolder = await ownFolder();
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
            const aclFolder = await ownFolder();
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
            expect(await res.text()).toBe('No write permission');
            const names = (
                await driveGetList(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `folder/${aclFolder}`)
            ).map((item) => item.name);
            expect(names.filter((name) => name === 'Should Fail')).toEqual([]);
        });

        test('ACL inheritance respects immediate changes', async () => {
            const aclFolder = await ownFolder();
            const aclSub = await ownFolder(aclFolder);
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
                runFolderId,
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
            expect(res.headers.get('etag')).toMatch(/^(W\/)?"[^"]+"$/);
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
                runFolderId,
                imageFile,
            );

            // An upload gets its thumbnail in the background.
            const res = await eventually(
                async () => {
                    const thumb = await authedRequest(
                        ctx.alice.user.sessionToken,
                        `/drive/${ctx.alice.user.id}/${aliceMountId}/thumb/${uploaded.id}.webp`,
                    );
                    return thumb.status === 200 ? thumb : undefined;
                },
                'the thumbnail of the uploaded image',
                4_000,
            );
            expect(res.headers.get('content-type')).toBe('image/webp');
            expect(res.headers.get('cache-control')).toContain('private');
            expect(res.headers.get('x-content-type-options')).toBe('nosniff');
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
            await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, runFolderId, file1);
            await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, runFolderId, file2);
        });

        test('MIME filter returns files of specified type', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, `/drive/${ctx.alice.user.id}/mime/text-plain`);
            const names = (await assertJson<DrivePath[]>(res)).map((item) => item.name);
            expect(names).toContain('mime-test.txt');
            expect(names).not.toContain('mime-test.json');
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
            expect(await assertJson<DrivePath[]>(res)).toEqual([]);
        });

        test("a sharee cannot list the owner's files of a type", async () => {
            const res = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.alice.user.id}/mime/text-plain`);
            expect([res.status, await res.text()]).toEqual([403, 'No read permission']);
        });
    });

    describe('Multiple File Upload', () => {
        test('upload multiple files at once', async () => {
            const formData = new FormData();
            formData.append('file', new File(['file1'], 'multi1.txt', { type: 'text/plain' }));
            formData.append('file', new File(['file2'], 'multi2.txt', { type: 'text/plain' }));

            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${runFolderId}`,
                {
                    method: 'POST',
                    body: formData,
                },
            );
            const data = await assertJson<DrivePath[]>(res);
            expect(data.map((item) => [item.name, item.parentId])).toEqual([
                ['multi1.txt', runFolderId],
                ['multi2.txt', runFolderId],
            ]);
        });
    });

    describe('Unique Name Enforcement', () => {
        // A fresh folder holding a folder named Documents.
        async function uniqueRootWithDocuments(): Promise<string> {
            const uniqueRoot = await ownFolder();
            await drivePost(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `folder/${uniqueRoot}`, {
                folderName: 'Documents',
            });
            return uniqueRoot;
        }

        test('cannot create folder with same name (exact case)', async () => {
            const uniqueRoot = await ownFolder();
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
            const uniqueRoot = await uniqueRootWithDocuments();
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
            const uniqueRoot = await ownFolder();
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
            const uniqueRoot = await ownFolder();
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
            const uniqueRoot = await uniqueRootWithDocuments();
            const file = new File(['hello'], 'documents', { type: 'text/plain' });
            const uploaded = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                uniqueRoot,
                file,
            );
            expect(uploaded.name).toBe('documents (2)');
            expect(uploaded.details?.originalName).toBe('documents');
        });

        test('upload auto-deduplicates when name conflicts with file (case-insensitive)', async () => {
            const uniqueRoot = await ownFolder();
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
            const uniqueRoot = await uniqueRootWithDocuments();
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
            const uniqueRoot = await ownFolder();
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
            const uniqueRoot = await ownFolder();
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
            const uniqueRoot = await ownFolder();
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
            const uniqueRoot = await ownFolder();
            const { name: uniqueRootName } = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${uniqueRoot}`,
            );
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
            const url = `/webdav/${ctx.alice.user.id}/${aliceMountId}/${runFolderName}/${uniqueRootName}/stays.txt`;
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
            const uniqueRoot = await ownFolder();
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
            const uniqueRoot = await ownFolder();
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
            folder = await drivePost(token(), ownerId(), aliceMountId, `folder/${runFolderId}`, {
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
            const base = `/webdav/${ownerId()}/${aliceMountId}/${runFolderName}/DownloadNames`;
            const email = ctx.alice.user.email;
            expect((await webdavRequest(email, 'PUT', `${base}/report.docx`, { body: 'v1' })).status).toBe(201);
            expect((await webdavRequest(email, 'PUT', `${base}/~WRD0001.tmp`, { body: 'v2' })).status).toBe(201);
            const move = await webdavRequest(email, 'MOVE', `${base}/~WRD0001.tmp`, {
                headers: { Destination: `http://localhost${base}/report.docx`, Overwrite: 'T' },
            });
            expect(move.status).toBe(204);
            const saved = await (await getHome(ownerId())).drive.resolvePath(
                aliceMountId,
                `/${runFolderName}/DownloadNames/report.docx`,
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

        // The media folder of a new document, which is where an attachment and a picture go.
        async function documentWithMedia(fileName: string): Promise<{ doc: DrivePath; media: DrivePath }> {
            const doc = await drivePost(token(), ownerId(), aliceMountId, `folder/${folder.id}/create/doc`, {
                fileName,
            });
            return { doc, media: await mediaOf(doc.id) };
        }

        async function mediaOf(docId: string): Promise<DrivePath> {
            const inside = await (await getHome(ownerId())).drive.getFolderContents(aliceMountId, docId);
            return findOrFail(inside, (child) => child.name === 'media');
        }

        test("two uploads of one name into a document's media/ both download under that name", async () => {
            const { media } = await documentWithMedia('with-media');
            const first = await upload(media.id, 'photo.png');
            const second = await upload(media.id, 'photo.png');
            expect(second.name).not.toBe(first.name);
            for (const file of [first, second]) {
                expect(await downloadName(file.id)).toBe('attachment; filename="photo.png"');
            }
        });

        // The document stores a picture's name before the upload, so the server may change nothing about it.
        test('a picture is stored under the very name its document holds, and downloads under its own', async () => {
            const { media } = await documentWithMedia('with-pictures');
            const longest = 'é'.repeat(116);
            for (const [own, downloaded] of [
                ['photo.png', 'photo.png'],
                ['a"b.png', 'a_b.png'],
                ['100%22.png', '100_22.png'],
                ['50% off %0A%0D.png', '50% off _0A_0D.png'],
                ['a\tb.png', 'a_b.png'],
                ['a\\b/c.png', 'a_b_c.png'],
                ['e\u0301te\u0301.png', 'été.png'],
                ['zon 🙂.png', 'zon 🙂.png'],
                [`${'é'.repeat(300)}.png`, `${longest}.png`],
                ['scan', 'scan'],
                ['photo.tar.gz', 'photo.tar.gz'],
            ]) {
                const name = newMediaName(own);
                const stored = await upload(media.id, name);
                expect(stored.name).toBe(name);
                expect(await downloadName(stored.id)).toBe(contentDisposition('attachment', downloaded));
            }
        });

        test("a copied document's picture downloads under its own name", async () => {
            const { doc, media } = await documentWithMedia('to-copy');
            const { name } = await upload(media.id, newMediaName('photo.png'));
            const { drive } = await getHome(ownerId());
            const figure = { type: 'figure', attrs: { mediaName: name } };
            // A copy keeps only the files its document names.
            seedEigendoc((await drive.getCollabDocument(aliceMountId, doc.id)).doc, {
                type: 'doc',
                content: [{ type: 'paragraph', content: [figure] }],
            });
            const target = { targetOwnerId: ownerId(), targetMountId: aliceMountId, targetParentId: runFolderId };
            const { copies } = await assertJson<DriveCopyResult>(
                await driveCopy(token(), ownerId(), aliceMountId, [doc.id], target),
            );
            const copied = await drive.getFolderContents(aliceMountId, (await mediaOf(copies[0].id)).id);
            const picture = findOrFail(copied, (file) => file.name === name);
            expect(await downloadName(picture.id)).toBe('attachment; filename="photo.png"');
        });
    });

    describe('The type of a renamed file', () => {
        let folder: DrivePath;
        const token = () => ctx.alice.user.sessionToken;
        const ownerId = () => ctx.alice.user.id;

        beforeAll(async () => {
            folder = await drivePost(token(), ownerId(), aliceMountId, `folder/${runFolderId}`, {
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
            await eventually(async () => (await read(file.id)).thumbnail !== null, 'the thumbnail');
        });

        test('a WebDAV MOVE that renames takes the type too', async () => {
            const base = `/webdav/${ownerId()}/${aliceMountId}/${runFolderName}/RenamedTypes`;
            const email = ctx.alice.user.email;
            expect((await webdavRequest(email, 'PUT', `${base}/scan.bin`, { body: TEST_PNG_BYTES })).status).toBe(201);
            const move = await webdavRequest(email, 'MOVE', `${base}/scan.bin`, {
                headers: { Destination: `http://localhost${base}/scan.png` },
            });
            expect(move.status).toBe(201);
            const moved = await (await getHome(ownerId())).drive.resolvePath(
                aliceMountId,
                `/${runFolderName}/RenamedTypes/scan.png`,
            );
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
            const found = () => drive.search({ q: 'quokkaword', limit: 10 }).find((hit) => hit.path.id === file.id);
            await rename(file.id, 'notes.txt');
            const hit = await eventually(async () => found(), 'the text in the search index');
            expect(hit.path.name).toBe('notes.txt');
        });

        test('a rename stores the bare type, as an upload does', async () => {
            const file = await upload('plain.bin', 'application/octet-stream');
            await rename(file.id, 'plain.txt');
            expect((await read(file.id)).mimeType).toBe('text/plain');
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

    describe('SharedDrive.createSlides/createSheets on team drive', () => {
        let teamId: string;
        let teamOwner: string;
        let teamMountId: string;
        let teamRootId: string;

        beforeAll(async () => {
            const orgId = getPublicConfig().orgId;

            teamId = await createTeam(ctx, orgId, 'Slides Sheets Team');
            teamOwner = teamOwnerId(teamId);

            await addMember(ctx, teamId, ctx.alice.user.id);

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

    describe('Self-downgrade ACL preserves sharing', () => {
        // A fresh board at one step of the story: unshared, shared with Bob to write, or stepped down to read by Bob.
        async function stickiesAt(step: 'unshared' | 'shared' | 'downgraded'): Promise<string> {
            const data = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${await ownFolder()}/create/stickies`,
                { fileName: 'ACL Self Downgrade Test' },
            );
            if (step === 'unshared') return data.id;
            await aliceSetsAcl(data.id, { add: [{ id: BOB_EMAIL, read: true, write: true }] });
            if (step === 'downgraded') {
                await drivePut(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${data.id}/acl`, {
                    add: [{ id: ctx.bob.user.id, read: true, write: false }],
                });
            }
            return data.id;
        }

        test('Alice shares stickies with Bob (write)', async () => {
            const stickiesId = await stickiesAt('unshared');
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
            const stickiesId = await stickiesAt('shared');
            const res = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`);
            const data = await assertJson<DrivePath[]>(res);
            const shared = findOrFail(data, (item) => item.id === stickiesId);
            expect<unknown>(shared.acl).toEqual([{ id: ctx.bob.user.id, read: true, write: true }]);
        });

        test('Bob downgrades own ACL to read-only', async () => {
            const stickiesId = await stickiesAt('shared');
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
            const stickiesId = await stickiesAt('downgraded');
            const path = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${stickiesId}`,
            );
            expect<unknown>(path.acl).toEqual([{ id: ctx.bob.user.id, read: true, write: false }]);
        });

        test('Bob still has read access', async () => {
            const stickiesId = await stickiesAt('downgraded');
            const read = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                stickiesId,
            );
            expect(read.canRead).toBe(true);
        });

        test('Bob no longer has write access', async () => {
            const stickiesId = await stickiesAt('downgraded');
            const write = await driveGetPermission(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                stickiesId,
            );
            expect(write.canWrite).toBe(false);
        });

        test('Bob still sees stickies in shared-with-me with downgraded ACL', async () => {
            const stickiesId = await stickiesAt('downgraded');
            const res = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`);
            const data = await assertJson<DrivePath[]>(res);
            const shared = findOrFail(data, (item) => item.id === stickiesId);
            expect<unknown>(shared.acl).toEqual([{ id: ctx.bob.user.id, read: true, write: false }]);
        });

        test('propagated shared path has up-to-date metadata', async () => {
            const stickiesId = await stickiesAt('downgraded');
            const res = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`);
            const data = await assertJson<DrivePath[]>(res);
            const shared = findOrFail(data, (item) => item.id === stickiesId);
            expect(shared.name).toBe('ACL Self Downgrade Test.eigenstickies');
        });
    });

    describe('Recursive folder ACL deletion cleans shared.db', () => {
        // A fresh parent with a folder in it.
        async function parentAndChild() {
            const parentId = await ownFolder();
            return { parentId, childId: await ownFolder(parentId) };
        }

        test('share child with Bob, Bob sees it in shared-with-me', async () => {
            const { childId } = await parentAndChild();
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${childId}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: false }],
            });

            const res = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`);
            const data = await assertJson<DrivePath[]>(res);
            const child = findOrFail(data, (item) => item.id === childId);
            expect<unknown>(child.acl).toEqual([{ id: ctx.bob.user.id, read: true, write: false }]);
        });

        test('delete parent folder removes child from shared-with-me', async () => {
            const { parentId, childId } = await parentAndChild();
            await aliceSetsAcl(childId, { add: [{ id: BOB_EMAIL, read: true, write: false }] });
            await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [parentId]);

            const res = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`);
            const data = await assertJson<DrivePath[]>(res);
            expect(data.find((item) => item.id === childId)).toBeUndefined();
        });
    });

    describe('Trash', () => {
        // A fresh parent holding a folder with a subfolder and a file in it, and a file of its own; the step says
        // which of the two is in the trash already.
        async function trashTree(trashed: 'none' | 'file' | 'folder') {
            const parentId = await ownFolder();
            const trashFolderId = await ownFolder(parentId);
            const trashSubFolderId = await ownFolder(trashFolderId);
            const subFile = new File(['sub content'], 'sub-file.txt', { type: 'text/plain' });
            await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, trashSubFolderId, subFile);
            const file = new File(['trash me'], 'trash-file.txt', { type: 'text/plain' });
            const uploaded = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                parentId,
                file,
            );
            const trashFileId = uploaded.id;
            if (trashed !== 'none') {
                const id = trashed === 'file' ? trashFileId : trashFolderId;
                expect(
                    await bulkFailures(
                        await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [id]),
                    ),
                ).toEqual([]);
            }
            return { parentId, trashFolderId, trashSubFolderId, trashFileId };
        }

        test('a trash of a file goes through (soft-delete)', async () => {
            const { trashFileId } = await trashTree('none');
            const res = await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [trashFileId]);
            expect(await bulkFailures(res)).toEqual([]);
        });

        test('trashed file is not visible in folder listing', async () => {
            const { parentId, trashFileId } = await trashTree('file');
            const contents = await driveGetList(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${parentId}`,
            );
            const trashedFile = contents.find((item: DrivePath) => item.id === trashFileId);
            expect(trashedFile).toBeUndefined();
        });

        test('download trashed file returns 404', async () => {
            const { trashFileId } = await trashTree('file');
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${trashFileId}/download`,
            );
            expect(res.status).toBe(404);
        });

        test('a trash of a folder goes through and trashes descendants', async () => {
            const { parentId, trashFolderId, trashSubFolderId } = await trashTree('none');
            const res = await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [trashFolderId]);
            expect(await bulkFailures(res)).toEqual([]);

            // Folder no longer visible in its parent's listing
            const contents = await driveGetList(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${parentId}`,
            );
            const trashedFolder = contents.find((item: DrivePath) => item.id === trashFolderId);
            expect(trashedFolder).toBeUndefined();

            // Subfolder also inaccessible (trashed via cascade)
            const subRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${trashSubFolderId}`,
            );
            expect(subRes.status).toBe(404);
        });

        test('trashed file cannot be renamed', async () => {
            const { trashFileId } = await trashTree('file');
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
            const { trashFolderId } = await trashTree('folder');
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
        // A fresh file in a fresh folder.
        async function trashMgmtFile(): Promise<{ parentId: string; trashMgmtFileId: string }> {
            const parentId = await ownFolder();
            const file = new File(['trash mgmt content'], 'trash-mgmt-file.txt', { type: 'text/plain' });
            const uploaded = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                parentId,
                file,
            );
            return { parentId, trashMgmtFileId: uploaded.id };
        }

        test('GET /trash returns trashed items after soft-delete', async () => {
            const { trashMgmtFileId } = await trashMgmtFile();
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
            const trashList = await assertJson<DrivePath[]>(res);
            expect(trashList.filter((item) => item.id === trashMgmtFileId)).toHaveLength(1);
        });

        test('POST /trash/restore restores item to folder listing', async () => {
            const { parentId, trashMgmtFileId } = await trashMgmtFile();
            await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [trashMgmtFileId]);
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

            // File should be visible in its folder listing again
            const contents = await driveGetList(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${parentId}`,
            );
            const restored = findOrFail(contents, (item) => item.id === trashMgmtFileId);
            expect(restored.trashedAt).toBeNull();
        });

        test('POST /trash/delete permanently deletes item', async () => {
            const { trashMgmtFileId: permanentFileId } = await trashMgmtFile();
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
            const trashMgmtFolderId = await ownFolder();
            const { trashMgmtFileId } = await trashMgmtFile();
            // Trash the folder
            await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [trashMgmtFolderId]);

            // Also trash a file of its own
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
            expect(await assertJson<DrivePath[]>(trashRes)).toEqual([]);
        });

        test('non-owner cannot empty trash', async () => {
            const kept = await driveUpload(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                runFolderId,
                new File(['kept'], `kept-${crypto.randomUUID()}.txt`, { type: 'text/plain' }),
            );
            await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [kept.id]);

            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/trash/empty`,
                { method: 'POST' },
            );
            expect(res.status).toBe(403);
            expect(await res.text()).toBe('Only the drive owner can empty trash');
            const trash = await driveGetList(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, 'trash');
            expect(trash.filter((item) => item.id === kept.id).map((item) => item.id)).toEqual([kept.id]);
        });
    });

    describe('Mount-scoped MIME Filter', () => {
        let teamOwner: string;
        let teamMountId: string;

        beforeAll(async () => {
            const orgId = getPublicConfig().orgId;

            const teamId = await createTeam(ctx, orgId, 'Mount Mime Team');
            teamOwner = teamOwnerId(teamId);

            await addMember(ctx, teamId, ctx.alice.user.id);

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
            // A non-member must not enumerate a team's mounts: their ids, names, storage types and sizes.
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
        test('sends HTML mail with body and link, and names who it did not reach', async () => {
            await mailing(async ({ spy, to: mailsTo }) => {
                // The mail server takes the mail to Bob and refuses the copy to Alice herself.
                spy.mockImplementation(async ({ to }) => to.every(({ address }) => address !== ctx.alice.user.email));

                const doc = await drivePost(
                    ctx.alice.user.sessionToken,
                    ctx.alice.user.id,
                    aliceMountId,
                    `folder/${runFolderId}/create/doc`,
                    { fileName: 'collab-mail-test' },
                );

                await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${doc.id}/acl`, {
                    add: [{ id: ctx.bob.user.email, read: true, write: false }],
                    visibility: 'private',
                });

                const res = await authedRequest(
                    ctx.alice.user.sessionToken,
                    `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${doc.id}/email-collaborators`,
                    {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            subject: 'Custom subject',
                            // As long as the form lets a message be, in paragraphs of ten characters.
                            message: `<p>Take a look</p>${'<p>0123456789</p>'.repeat(SHARE_MESSAGE_MAX_LENGTH / 10 - 2)}`,
                            sendCopyToSelf: true,
                        }),
                    },
                );
                expect(await assertJson(res)).toEqual({ failedRecipients: [ctx.alice.user.email] });

                const calls = mailsTo(ctx.bob.user.email);
                expect(calls.length).toBe(1);
                const mail = calls[0];
                expect(mail.subject).toBe('Custom subject');
                expect(mail.html).toContain('Take a look');
                expect(mail.html).toContain('Open collab-mail-test');
                expect(mail.text).toContain('Take a look');
                // Plain-text fallback carries the path-derived URL.
                expect(mail.text).toMatch(/\/doc\//);
            });
        });

        test('fails when the mail reached nobody, so the form keeps the message', async () => {
            await mailing(async ({ spy }) => {
                spy.mockResolvedValue(false);
                const doc = await drivePost(
                    ctx.alice.user.sessionToken,
                    ctx.alice.user.id,
                    aliceMountId,
                    `folder/${runFolderId}/create/doc`,
                    { fileName: 'refused-mail-test' },
                );
                const res = await authedRequest(
                    ctx.alice.user.sessionToken,
                    `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${doc.id}/email-collaborators`,
                    {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ message: 'hello', sendCopyToSelf: true }),
                    },
                );
                expect(res.status).toBe(500);
                expect(await res.text()).toContain(`Delivery to ${ctx.alice.user.email} failed`);
            });
        });

        // A guest may not mail people through the server, as a guest may not share.
        test('refuses a guest editor', async () => {
            await mailing(async ({ sent }) => {
                const guest = await createTestGuest('Mail Guest');
                const doc = await drivePost(
                    ctx.alice.user.sessionToken,
                    ctx.alice.user.id,
                    aliceMountId,
                    `folder/${runFolderId}/create/doc`,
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
                expect(sent().some((mail) => mail.text?.includes('hello from a guest'))).toBe(false);
            });
        });
    });

    describe('copy to another owner (cross-mount/owner bridge)', () => {
        let teamOwner: string;
        let teamMountId: string;
        let teamRootId: string;

        beforeAll(async () => {
            const orgId = getPublicConfig().orgId;

            const teamId = await createTeam(ctx, orgId, 'Copy Bridge Team');
            teamOwner = teamOwnerId(teamId);

            await addMember(ctx, teamId, ctx.alice.user.id);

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
                runFolderId,
                file,
            );

            const actor = present(await getUserById(ctx.alice.user.id), 'Alice');
            const source = await getSharedDrive(ctx.alice.user.id, actor);
            const target = await getSharedDrive(teamOwner, actor);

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
                `folder/${runFolderId}/create/doc`,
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
            const orgId = getPublicConfig().orgId;

            const teamId = await createTeam(ctx, orgId, 'Path Copy Route Team');
            teamOwner = teamOwnerId(teamId);

            await addMember(ctx, teamId, ctx.alice.user.id);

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
                `folder/${runFolderId}`,
                { folderName: 'DedupSource' },
            );

            const to = { targetOwnerId: ctx.alice.user.id, targetMountId: aliceMountId, targetParentId: runFolderId };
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
                `folder/${runFolderId}`,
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
                runFolderId,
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

    describe('rename propagates to shared-with-me', () => {
        test("recipient's shared-with-me reflects the new name after a rename, without a further ACL change", async () => {
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${runFolderId}`,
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
                `folder/${runFolderId}`,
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

    describe('create into a trashed parent is rejected', () => {
        test('creating a doc inside a trashed folder returns 404 and leaks no live doc', async () => {
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${runFolderId}`,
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

    describe('SharedDrive.withDatabase enforces read permission', () => {
        test('a non-owner without read is rejected opening a container managed DB; a shared reader succeeds', async () => {
            // A doc container provisions data.db + comments.db synchronously on create.
            const doc = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${runFolderId}/create/doc`,
                { fileName: 'ACL-Gated DB' },
            );

            const aliceHome = await getHome(ctx.alice.user.id);
            const commentsDb = present(
                await aliceHome.drive.getChildByName(aliceMountId, doc.id, 'comments.db'),
                'the comments database',
            );

            const bob = present(await getUserById(ctx.bob.user.id), 'Bob');
            const bobShared = await getSharedDrive(ctx.alice.user.id, bob);

            // Bob holds no share on the doc. Opening its managed DB by pathId must be refused —
            // pre-fix the wrapper delegated with no ACL check, an arbitrary-DB-open hole on the seam.
            const open = () =>
                bobShared.withDatabase(aliceMountId, COMMENT_INDEX_DB_CONFIG, commentsDb.id, async (managed) =>
                    managed.db.select().from(comments).all(),
                );
            expect((await rejectionOf(open())).message).toBe('No read permission');

            // Granting read on the container (comments.db inherits it) lets the same open through.
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${doc.id}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: false }],
            });
            expect(await open()).toEqual([]);
        });

        // A reader through a link is not live, so the raw databases are closed to them, but the server still answers
        // them from the document's comments.
        test("a reader through a link opens a document's comments", async () => {
            const linksBefore = arePublicLinksEnabled();
            await updateServerSettings({ sharing: { publicLinks: true } });
            try {
                const folderId = await ownFolder();
                await aliceSetsAcl(folderId, { visibility: 'link' });
                const doc = await drivePost(
                    ctx.alice.user.sessionToken,
                    ctx.alice.user.id,
                    aliceMountId,
                    `folder/${folderId}/create/doc`,
                    { fileName: 'Linked comments' },
                );
                const aliceHome = await getHome(ctx.alice.user.id);
                const commentsDb = present(
                    await aliceHome.drive.getChildByName(aliceMountId, doc.id, 'comments.db'),
                    'the comments database',
                );
                const charlie = present(await getUserById(ctx.charlie.user.id), 'Charlie');
                const charlieShared = await getSharedDrive(ctx.alice.user.id, charlie);

                const rows = await charlieShared.withDatabase(
                    aliceMountId,
                    COMMENT_INDEX_DB_CONFIG,
                    commentsDb.id,
                    async (managed) => managed.db.select().from(comments).all(),
                );

                expect(rows).toEqual([]);
            } finally {
                await updateServerSettings({ sharing: { publicLinks: linksBefore } });
            }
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
                runFolderId,
            );
            expect(await bulkFailures(missingSource)).toEqual([]);

            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${runFolderId}`,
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
