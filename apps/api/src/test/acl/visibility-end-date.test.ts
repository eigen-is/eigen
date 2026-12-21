import { beforeAll, describe, expect, test } from 'bun:test';
import type { DriveCopyResult, DrivePath } from '@workspace/lib/types/drive';
import type { DriveACLDelta, DriveVisibility } from '@workspace/lib/types/drive-access';
import { getHome } from '../../lib/home';
import type { TestContext } from '../setup';
import {
    app,
    assertJson,
    call,
    driveCopy,
    driveGet,
    driveGetPermission,
    drivePost,
    driveRestore,
    driveTrash,
    driveUpload,
    firstMountId,
    getTestContext,
} from '../setup';
import { findOrFail, present } from '../wait-test-helpers';

// Whole seconds, as the row stores them.
const PAST = new Date('2020-01-21T00:00:00Z');
const FUTURE = new Date('2099-01-21T00:00:00Z');
const LATER = new Date('2099-02-01T00:00:00Z');

type GeneralAccess = Pick<DrivePath, 'visibility' | 'visibilityExpiresAt' | 'endedVisibility'>;

describe('An end date on General access', () => {
    let ctx: TestContext;
    let mountId: string;
    let rootId: string;

    function aliceToken(): string {
        return ctx.alice.user.sessionToken;
    }

    function newFile(): Promise<DrivePath> {
        const upload = new File(['hi'], `${crypto.randomUUID()}.txt`, { type: 'text/plain' });
        return driveUpload(aliceToken(), ctx.alice.user.id, mountId, rootId, upload);
    }

    function putACL(pathId: string, delta: DriveACLDelta): Promise<Response> {
        return call(ctx.alice.user, 'PUT', `/drive/${ctx.alice.user.id}/${mountId}/path/${pathId}/acl`, delta);
    }

    async function save(pathId: string, delta: DriveACLDelta): Promise<DrivePath> {
        await assertJson(await putACL(pathId, delta));
        return stored(pathId);
    }

    function stored(pathId: string): Promise<DrivePath> {
        return driveGet(aliceToken(), ctx.alice.user.id, mountId, `path/${pathId}`);
    }

    function general(path: DrivePath): GeneralAccess {
        return {
            visibility: path.visibility,
            visibilityExpiresAt: path.visibilityExpiresAt,
            endedVisibility: path.endedVisibility,
        };
    }

    // Straight into the row, for what the route refuses to write, such as a past date.
    async function writeRow(
        pathId: string,
        change: Partial<Pick<DrivePath, 'visibility' | 'visibilityExpiresAt'>>,
    ): Promise<void> {
        const { drive } = await getHome(ctx.alice.user.id);
        const mount = findOrFail(drive.getMounts(), (m) => m.id === mountId);
        await mount.updatePath(pathId, change);
    }

    function endNow(pathId: string): Promise<void> {
        return writeRow(pathId, { visibilityExpiresAt: PAST });
    }

    async function endLink(file: DrivePath): Promise<void> {
        await save(file.id, { visibility: 'link', visibilityExpiresAt: FUTURE });
        await endNow(file.id);
    }

    async function ended(
        visibility: Exclude<DriveVisibility, 'private'>,
        delta: DriveACLDelta = {},
    ): Promise<DrivePath> {
        const file = await newFile();
        await save(file.id, { ...delta, visibility, visibilityExpiresAt: FUTURE });
        await endNow(file.id);
        return file;
    }

    beforeAll(async () => {
        ctx = await getTestContext();
        mountId = await firstMountId(aliceToken(), ctx.alice.user.id);
        rootId = (await driveGet(aliceToken(), ctx.alice.user.id, mountId, 'root')).id;
    });

    describe('a change to the access list', () => {
        test('a visibility with a date stores both, and a delta with neither keeps them', async () => {
            const file = await newFile();
            const live: GeneralAccess = { visibility: 'link', visibilityExpiresAt: FUTURE, endedVisibility: null };
            expect(general(await save(file.id, { visibility: 'link', visibilityExpiresAt: FUTURE }))).toEqual(live);
            const added = await save(file.id, { add: [{ id: ctx.bob.user.email, read: true, write: false }] });
            expect(general(added)).toEqual(live);
        });

        test('a date alone changes the date of the access in effect, and null removes it', async () => {
            const file = await newFile();
            await save(file.id, { visibility: 'public-read', visibilityExpiresAt: FUTURE });
            expect(general(await save(file.id, { visibilityExpiresAt: LATER }))).toEqual({
                visibility: 'public-read',
                visibilityExpiresAt: LATER,
                endedVisibility: null,
            });
            expect(general(await save(file.id, { visibilityExpiresAt: null }))).toEqual({
                visibility: 'public-read',
                visibilityExpiresAt: null,
                endedVisibility: null,
            });
        });

        test('a role switch sent with the date keeps it, and a visibility without one clears it', async () => {
            const file = await newFile();
            await save(file.id, { visibility: 'public-read', visibilityExpiresAt: FUTURE });
            const kept = await save(file.id, { visibility: 'public-write', visibilityExpiresAt: FUTURE });
            expect(general(kept)).toEqual({
                visibility: 'public-write',
                visibilityExpiresAt: FUTURE,
                endedVisibility: null,
            });
            expect(general(await save(file.id, { visibility: 'public-read' }))).toEqual({
                visibility: 'public-read',
                visibilityExpiresAt: null,
                endedVisibility: null,
            });
        });

        test('Restricted takes the date with it', async () => {
            const file = await newFile();
            await save(file.id, { visibility: 'link', visibilityExpiresAt: FUTURE });
            expect(general(await save(file.id, { visibility: 'private' }))).toEqual({
                visibility: 'private',
                visibilityExpiresAt: null,
                endedVisibility: null,
            });
        });

        test.each<[string, (file: DrivePath) => Promise<unknown>, DriveACLDelta]>([
            ['a past date', () => Promise.resolve(), { visibility: 'link', visibilityExpiresAt: PAST }],
            ['a past date alone', (file) => save(file.id, { visibility: 'link' }), { visibilityExpiresAt: PAST }],
            ['a date with Restricted', () => Promise.resolve(), { visibility: 'private', visibilityExpiresAt: FUTURE }],
            ['a date alone on a Restricted item', () => Promise.resolve(), { visibilityExpiresAt: FUTURE }],
            ['a date alone on an ended access', endLink, { visibilityExpiresAt: LATER }],
            ['the removal of the date alone on an ended access', endLink, { visibilityExpiresAt: null }],
        ])('%s answers 400 and changes nothing', async (_name, arrange, delta) => {
            const file = await newFile();
            await arrange(file);
            const before = await stored(file.id);
            expect((await putACL(file.id, delta)).status).toBe(400);
            expect(general(await stored(file.id))).toEqual(general(before));
        });

        test('an editor who is not the owner sets an end date, and the restriction they send is dropped', async () => {
            const file = await newFile();
            await save(file.id, {
                add: [{ id: ctx.bob.user.email, read: true, write: true }],
                visibility: 'public-read',
            });
            const path = `/drive/${ctx.alice.user.id}/${mountId}/path/${file.id}/acl`;
            const delta: DriveACLDelta = { visibilityExpiresAt: FUTURE, sharingRestricted: true };
            await assertJson(await call(ctx.bob.user, 'PUT', path, delta));
            const after = await stored(file.id);
            expect(general(after)).toEqual({
                visibility: 'public-read',
                visibilityExpiresAt: FUTURE,
                endedVisibility: null,
            });
            expect(after.sharingRestricted).toBe(false);
        });

        test('a date alone on a part of a document that holds an access is stored, as it grants no one', async () => {
            const doc = await drivePost(aliceToken(), ctx.alice.user.id, mountId, `folder/${rootId}/create/doc`, {
                fileName: crypto.randomUUID(),
            });
            const parts = await driveGet<DrivePath[]>(aliceToken(), ctx.alice.user.id, mountId, `folder/${doc.id}`);
            const media = findOrFail(parts, (part) => part.name === 'media');
            await writeRow(media.id, { visibility: 'public-read' });
            expect(general(await save(media.id, { visibilityExpiresAt: FUTURE }))).toEqual({
                visibility: 'public-read',
                visibilityExpiresAt: FUTURE,
                endedVisibility: null,
            });
        });
    });

    describe('an ended access', () => {
        test('reads as Restricted with the access it was, and stays so through a change to the people', async () => {
            const file = await ended('link');
            const closed: GeneralAccess = { visibility: 'private', visibilityExpiresAt: PAST, endedVisibility: 'link' };
            expect(general(await stored(file.id))).toEqual(closed);
            const added = await save(file.id, { add: [{ id: ctx.bob.user.email, read: true, write: false }] });
            expect(general(added)).toEqual(closed);
        });

        test('picked again starts without a date', async () => {
            const file = await ended('link');
            expect(general(await save(file.id, { visibility: 'link' }))).toEqual({
                visibility: 'link',
                visibilityExpiresAt: null,
                endedVisibility: null,
            });
        });

        test('a link opens to a visitor until its date, and not after', async () => {
            const live = await newFile();
            await save(live.id, { visibility: 'link', visibilityExpiresAt: FUTURE });
            const closed = await ended('link');
            const visit = (pathId: string) =>
                app.handle(new Request(`http://localhost/drive/${ctx.alice.user.id}/${mountId}/path/${pathId}`));
            expect((await visit(live.id)).status).toBe(200);
            expect((await visit(closed.id)).status).toBe(403);
        });

        test.each<[Exclude<DriveVisibility, 'private'>, boolean]>([
            ['public-read', false],
            ['public-write', true],
        ])('%s lets a signed-in non-member in until its date, and not after', async (visibility, canWrite) => {
            const live = await newFile();
            await save(live.id, { visibility, visibilityExpiresAt: FUTURE });
            const closed = await ended(visibility);
            const charlie = ctx.charlie.user;
            expect(await driveGetPermission(charlie.sessionToken, ctx.alice.user.id, mountId, live.id)).toEqual({
                canRead: true,
                canWrite,
            });
            expect(await driveGetPermission(charlie.sessionToken, ctx.alice.user.id, mountId, closed.id)).toEqual({
                canRead: false,
                canWrite: false,
            });
            const read = await call(charlie, 'GET', `/drive/${ctx.alice.user.id}/${mountId}/path/${closed.id}`);
            expect(read.status).toBe(403);
        });

        test('the owner and a person on the list keep their access', async () => {
            const file = await ended('public-write', { add: [{ id: ctx.bob.user.email, read: true, write: true }] });
            for (const user of [ctx.alice.user, ctx.bob.user]) {
                expect(await driveGetPermission(user.sessionToken, ctx.alice.user.id, mountId, file.id)).toEqual({
                    canRead: true,
                    canWrite: true,
                });
            }
        });
    });

    describe('the life of the row', () => {
        test('a trash and a restore keep the date', async () => {
            const file = await newFile();
            await save(file.id, { visibility: 'public-read', visibilityExpiresAt: FUTURE });
            expect((await driveTrash(aliceToken(), ctx.alice.user.id, mountId, [file.id])).status).toBe(200);
            await assertJson(await driveRestore(aliceToken(), ctx.alice.user.id, mountId, [file.id]));
            expect(general(await stored(file.id))).toEqual({
                visibility: 'public-read',
                visibilityExpiresAt: FUTURE,
                endedVisibility: null,
            });
        });

        test('a copy starts Restricted with no date', async () => {
            const file = await newFile();
            await save(file.id, { visibility: 'link', visibilityExpiresAt: FUTURE });
            const target = { targetOwnerId: ctx.alice.user.id, targetMountId: mountId, targetParentId: rootId };
            const res = await driveCopy(aliceToken(), ctx.alice.user.id, mountId, [file.id], target);
            const [copy] = (await assertJson<DriveCopyResult>(res)).copies;
            expect(general(await stored(present(copy, 'the copy').id))).toEqual({
                visibility: 'private',
                visibilityExpiresAt: null,
                endedVisibility: null,
            });
        });
    });
});
