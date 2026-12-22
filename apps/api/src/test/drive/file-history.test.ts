import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { DriveACLDelta } from '@workspace/lib/types/drive-access';
import type { FileEvent, SharingChange } from '@workspace/lib/types/file-history';
import { describeFileEvent, peopleNamedIn, toFileEventType } from '@workspace/lib/types/file-history';
import type { FileEditorContent } from '@workspace/lib/types/file-kinds';
import type { Notification } from '@workspace/lib/types/notification';
import { UNRESOLVED_TEAM_LABEL } from '@workspace/lib/types/owner';
import type { SSEvent } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { eq } from 'drizzle-orm';
import type { DatabaseConfig, SchemaType } from '../../lib/core';
import { ManagedDatabase } from '../../lib/core';
import { getHome } from '../../lib/home';
import { Mount } from '../../lib/mount/mount';
import { fileEvents } from '../../lib/mount/schema';
import { getUserById, makeSyntheticUser } from '../../lib/user';
import { createTestMountConfig } from '../mount-test-helpers';
import { testRef } from '../reference-test-helpers';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    collectSSE,
    driveGet,
    driveMove,
    drivePost,
    drivePut,
    driveRestore,
    driveTrash,
    driveUpload,
    getTestContext,
} from '../setup';
import { TEST_DATA_DIR } from '../test-env';
import { eventually, findOrFail, present } from '../wait-test-helpers';

// A member with an id of the right shape, for the rows a mount writes on its own.
const testActor = (name: string) => makeSyntheticUser(name.padEnd(32, '0'), name, `${name}@test`);
const actorRef = (name: string) => testRef(name.padEnd(32, '0'));

const TEST_DIR = join(TEST_DATA_DIR, 'file-history');
const OWNER_ID = 'test-owner-id';
const MOUNT_ID = 'test-mount';

function createGetLocalDatabase(baseDir: string) {
    const captured = new Map<string, ManagedDatabase<SchemaType>>();
    const getter = async <S extends SchemaType>(
        config: DatabaseConfig<S>,
        relativePath: string,
    ): Promise<ManagedDatabase<S>> => {
        const fullPath = join(baseDir, relativePath);
        const db = new ManagedDatabase(config, fullPath);
        await db.open(0);
        captured.set(relativePath, db as ManagedDatabase<SchemaType>);
        return db;
    };
    return { getter, captured };
}

beforeAll(() => {
    mkdirSync(TEST_DIR, { recursive: true });
});

afterEach(() => setSystemTime());

afterAll(() => {
    try {
        rmSync(TEST_DIR, { recursive: true, force: true });
    } catch {}
});

describe('file event phrasing', () => {
    test('known event types resolve to their phrase via describeFileEvent', () => {
        const file = { pathName: 'x.txt', pathType: 'file' } as const;
        expect(describeFileEvent({ ...file, eventType: 'edited', details: null }, 'own').action).toBe('edited');
        expect(describeFileEvent({ ...file, eventType: 'renamed', details: null }, 'own').action).toBe('renamed');
    });

    test('known event types pass through toFileEventType unchanged', () => {
        expect(toFileEventType('renamed')).toBe('renamed');
        expect(toFileEventType('commented')).toBe('commented');
    });

    // A row can hold a verb outside the union, such as the deferred slide and sheet structural
    // verbs. toFileEventType coerces those at the read seam, so FileEvent stays honestly typed.
    test('unknown/deferred event types coerce to edited at the read seam', () => {
        expect(toFileEventType('sheet-rows-inserted')).toBe('edited');
        expect(toFileEventType('slide-removed')).toBe('edited');
        expect(toFileEventType('totally-made-up')).toBe('edited');
    });
});

describe('describeFileEvent', () => {
    const base = { pathName: 'Roadmap.eigenstickies', pathType: 'stickies' } as const;
    test('card-moved, container ctx', () => {
        expect(
            describeFileEvent(
                { ...base, eventType: 'card-moved', details: { card: 'Fix flaky test', toColumn: 'Done' } },
                'container',
            ),
        ).toEqual({ action: 'moved a card in "Roadmap"', primary: 'Fix flaky test → Done' });
    });
    test('card-added, own ctx keeps column in action', () => {
        expect(
            describeFileEvent(
                { ...base, eventType: 'card-added', details: { card: 'Welcome', toColumn: 'To Do' } },
                'own',
            ),
        ).toEqual({ action: 'added a card to To Do', primary: 'Welcome' });
    });
    test('renamed shows old → new as primary in both ctx', () => {
        const e = { ...base, eventType: 'renamed', details: { oldName: 'a.txt', newName: 'b.txt' } } as const;
        expect(describeFileEvent(e, 'own').primary).toBe('a.txt → b.txt');
        expect(describeFileEvent(e, 'container').primary).toBe('a.txt → b.txt');
    });
    test('versions-deleted says the version history went, and names the doc in container ctx', () => {
        const e = { ...base, eventType: 'versions-deleted', details: null } as const;
        expect(describeFileEvent(e, 'own')).toEqual({ action: 'deleted the version history' });
        expect(describeFileEvent(e, 'container')).toEqual({
            action: 'deleted the version history',
            primary: 'Roadmap',
        });
    });
    test('assigned, resolved and reopened say a card on a board and a comment in other documents', () => {
        const assigned = { eventType: 'assigned', details: { assignee: 'bob@x.test', card: 'Ship it' } } as const;
        const resolved = { eventType: 'resolved', details: { chatName: 'c1', card: 'Ship it' } } as const;
        const doc = { pathName: 'Plan.eigendoc', pathType: 'doc' } as const;
        expect(describeFileEvent({ ...base, ...assigned }, 'own').action).toBe('assigned a card');
        expect(describeFileEvent({ ...base, ...resolved }, 'container').action).toBe('resolved a card in "Roadmap"');
        expect(describeFileEvent({ ...base, ...resolved, eventType: 'reopened' }, 'own').action).toBe(
            'reopened a card',
        );
        expect(describeFileEvent({ ...doc, ...assigned }, 'own').action).toBe('assigned a comment');
        expect(describeFileEvent({ ...doc, ...resolved }, 'own').action).toBe('resolved a comment');
    });
    test('created: names the item in the own-ctx action, name as primary in container ctx', () => {
        const e = { pathName: 'notes.txt', pathType: 'file', eventType: 'created', details: null } as const;
        expect(describeFileEvent(e, 'own')).toEqual({ action: 'created "notes.txt"' });
        expect(describeFileEvent(e, 'container')).toEqual({ action: 'created', primary: 'notes.txt' });
    });
    test('commented quotes the preview and names the doc in container ctx', () => {
        const e = { ...base, eventType: 'commented', details: { preview: 'looks good' } } as const;
        expect(describeFileEvent(e, 'container')).toEqual({
            action: 'commented on "Roadmap"',
            primary: '“looks good”',
        });
    });
    test('a commented preview names its tokens, and an emote at the viewer reads you by reference', () => {
        const anna = testRef('Anna0123456789abcdefABCDEFghijkl');
        const preview = (text: string) => ({ ...base, eventType: 'commented' as const, details: { preview: text } });
        const names = { nameOf: (ref: string) => (ref === anna ? 'Anna Jansen' : undefined) };
        expect(peopleNamedIn(preview(`thanks <@${anna}>`).details)).toEqual([anna]);
        expect(peopleNamedIn(preview(`$wave:${anna}`).details)).toEqual([anna]);
        expect(describeFileEvent(preview(`thanks <@${anna}>`), 'own', names).primary).toBe('“thanks @Anna Jansen”');
        expect(describeFileEvent(preview(`$wave:${anna}`), 'own', { ...names, viewer: anna }).primary).toBe(
            '“waves at you.”',
        );
        // An old emote at old Anna's address reads you to no member, whatever address they hold now.
        expect(describeFileEvent(preview('$wave:anna@acme.com'), 'own', { ...names, viewer: anna }).primary).toBe(
            '“waves at @anna@acme.com.”',
        );
    });
    test('acl-changed secondary joins the diff', () => {
        const e = {
            ...base,
            eventType: 'acl-changed' as const,
            details: { added: [testRef('a@x.nl')], removed: [testRef('b@x.nl')] },
        };
        expect(describeFileEvent(e, 'own').secondary).toBe('Added a@x.nl · Removed b@x.nl');
    });
    test('acl-changed names team entries instead of leaking the owner id', () => {
        const teamId = 'fjw1r9uihrwboyveczhbuowyegp4vaeg';
        const e = {
            ...base,
            eventType: 'acl-changed' as const,
            details: { added: [testRef(`team_${teamId}`)], removed: [] },
        };
        expect(describeFileEvent(e, 'own', { nameOf: () => 'Design' }).secondary).toBe('Added Design');
        // A team the viewer can't resolve stays unnamed rather than showing team_<id>.
        expect(describeFileEvent(e, 'own').secondary).toBe(`Added ${UNRESOLVED_TEAM_LABEL}`);
    });
    test('acl-changed says what happened to a role, General access and Editors can share', () => {
        const said = (change: Partial<SharingChange>, lastDayOf?: (expiresAt: number) => string) =>
            describeFileEvent(
                { ...base, eventType: 'acl-changed', details: { added: [], removed: [], ...change } },
                'own',
                { lastDayOf },
            ).secondary;
        expect(said({ editors: [testRef('a@x.nl')], viewers: [testRef('b@x.nl')] })).toBe(
            'Changed a@x.nl to editor · Changed b@x.nl to viewer',
        );
        expect(said({ generalAccess: { visibility: 'private', expiresAt: null } })).toBe('General access: Restricted');
        expect(said({ generalAccess: { visibility: 'link', expiresAt: null } })).toBe('Anyone with the link can view');
        expect(said({ generalAccess: { visibility: 'public-write', expiresAt: null } })).toBe(
            'Anyone signed in with the link can edit',
        );
        // Only the browser knows the viewer's time zone, so a stored notification names no day.
        const dated = { generalAccess: { visibility: 'link' as const, expiresAt: 5 } };
        expect(said(dated, (expiresAt) => `day ${expiresAt}`)).toBe('Anyone with the link can view until day 5');
        expect(said(dated)).toBe('Anyone with the link can view, with an expiry date');
        // Who opened the link is another row, so a save of only its end does not read as opening it.
        expect(said({ generalAccess: { expiresAt: 5 } }, (expiresAt) => `day ${expiresAt}`)).toBe(
            'Access expires day 5',
        );
        expect(said({ generalAccess: { expiresAt: 5 } })).toBe('Access has an expiry date');
        expect(said({ generalAccess: { expiresAt: null } })).toBe('Access no longer expires');
        expect(said({ editorsCanShare: false })).toBe('Editors can no longer share');
        expect(said({ added: [testRef('a@x.nl')], editorsCanShare: true })).toBe('Editors can share · Added a@x.nl');
        expect(said({ added: [testRef('a@x.nl')], generalAccess: { visibility: 'link', expiresAt: null } })).toBe(
            'Anyone with the link can view · Added a@x.nl',
        );
        const [ann, bob] = [testRef('a@x.nl'), testRef('b@x.nl')];
        expect(said({ added: [ann, bob], editors: [ann], viewers: [bob] })).toBe(
            'Added a@x.nl as editor · Added b@x.nl as viewer',
        );
        expect(said({})).toBeUndefined();
    });
    test('peopleNamedIn finds the people whose role changed', () => {
        const [added, editor, viewer] = [testRef('a@x.nl'), testRef('b@x.nl'), testRef('c@x.nl')];
        expect(peopleNamedIn({ added: [added], removed: [], editors: [editor], viewers: [viewer] })).toEqual([
            added,
            editor,
            viewer,
        ]);
    });
});

describe('FileHistory', () => {
    let mount: Mount;
    let rootId: string;
    let metaDb: ManagedDatabase<SchemaType>;

    beforeAll(async () => {
        const config = createTestMountConfig(MOUNT_ID, 'local-key');
        const { getter, captured } = createGetLocalDatabase(TEST_DIR);
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, getter);
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
        metaDb = captured.get(`mounts/${MOUNT_ID}/metadata.db`)!;
    });

    test('record and list a renamed event', async () => {
        const fileId = await mount.touchFile(rootId, 'a.txt', 'text/plain');
        mount.history.record({
            pathId: fileId,
            eventType: 'renamed',
            actor: testActor('u1'),
            details: { oldName: 'a.txt', newName: 'b.txt' },
        });
        const events = mount.history.list(fileId);
        expect(events).toHaveLength(1);
        expect(events[0].eventType).toBe('renamed');
        expect(events[0].details).toEqual({ oldName: 'a.txt', newName: 'b.txt' });
        expect(events[0].pathName).toBe('a.txt');
        expect(events[0].actor).toBe(actorRef('u1'));
        expect(events[0].createdAt).toBeInstanceOf(Date);
    });

    test('folder timeline includes descendant events, ordered desc, limit respected', async () => {
        const folderId = await mount.createFolder(rootId, 'parent-folder');
        const subFolderId = await mount.createFolder(folderId, 'sub-folder');
        const fileId = await mount.touchFile(subFolderId, 'deep.txt', 'text/plain');

        // Record two events on the file so we can verify ordering + limit
        mount.history.record({
            pathId: fileId,
            eventType: 'created',
            actor: testActor('u2'),
        });
        mount.history.record({
            pathId: fileId,
            eventType: 'edited',
            actor: testActor('u2'),
        });

        const events = mount.history.list(folderId);
        expect(events.map((e) => [e.pathId, e.pathName, e.eventType])).toEqual([
            [fileId, 'deep.txt', 'edited'],
            [fileId, 'deep.txt', 'created'],
        ]);

        const limited = mount.history.list(folderId, { limit: 1 });
        expect(limited.map((e) => e.eventType)).toEqual(['edited']);
    });

    test('lists two events of one second newest first', async () => {
        const fileId = await mount.touchFile(rootId, 'same-second.txt', 'text/plain');
        setSystemTime(new Date());
        const actor = testActor('u1');
        mount.history.record({ pathId: fileId, eventType: 'created', actor });
        mount.history.record({ pathId: fileId, eventType: 'edited', actor });
        expect(mount.history.list(fileId).map((event) => event.eventType)).toEqual(['edited', 'created']);
    });

    test('deleting a path cascades its file_events rows', async () => {
        const fileId = await mount.touchFile(rootId, 'cascade-test.txt', 'text/plain');
        mount.history.record({
            pathId: fileId,
            eventType: 'created',
            actor: testActor('u3'),
        });

        const before = mount.history.list(fileId);
        expect(before).toHaveLength(1);

        await mount.trashPath(fileId);
        await mount.permanentlyDeleteFromTrash(fileId);

        // Raw select proves the FK cascade actually deleted the file_events rows —
        // list() would also return [] via the CTE even if the rows survived (path is gone).
        const surviving = metaDb.db.select().from(fileEvents).where(eq(fileEvents.pathId, fileId)).all();
        expect(surviving).toHaveLength(0);

        const after = mount.history.list(fileId);
        expect(after).toHaveLength(0);
    });

    test('record dedupes identical events within dedupeWindowMs', async () => {
        const fileId = await mount.touchFile(rootId, 'dedupe-test.txt', 'text/plain');

        const input = {
            pathId: fileId,
            eventType: 'edited' as const,
            actor: testActor('u4'),
        };
        const opts = { dedupeWindowMs: 30_000 };

        mount.history.record(input, opts);
        mount.history.record(input, opts);

        const events = mount.history.list(fileId);
        expect(events).toHaveLength(1);
    });

    test('record does not dedupe when details differ', async () => {
        const fileId = await mount.touchFile(rootId, 'dedupe-details-test.txt', 'text/plain');

        const opts = { dedupeWindowMs: 30_000 };
        mount.history.record(
            {
                pathId: fileId,
                eventType: 'renamed',
                actor: testActor('u5'),
                details: { oldName: 'a.txt', newName: 'b.txt' },
            },
            opts,
        );
        mount.history.record(
            {
                pathId: fileId,
                eventType: 'renamed',
                actor: testActor('u5'),
                details: { oldName: 'b.txt', newName: 'c.txt' },
            },
            opts,
        );

        const events = mount.history.list(fileId);
        expect(events).toHaveLength(2);
    });

    test('a recorded event trims its path to the newest 500 rows', async () => {
        const fileId = await mount.touchFile(rootId, 'prune-test.txt', 'text/plain');

        // Seeded past the limit, as rows an older build left.
        for (let i = 0; i < 502; i++) {
            metaDb.db
                .insert(fileEvents)
                .values({
                    id: crypto.randomUUID(),
                    pathId: fileId,
                    eventType: 'renamed',
                    actor: actorRef('u6'),
                    details: null,
                    createdAt: new Date(Date.now() - 60_000),
                })
                .run();
        }
        expect(mount.history.list(fileId, { limit: 600 })).toHaveLength(502);

        mount.history.record({ pathId: fileId, eventType: 'restored', actor: testActor('u6') });

        const trimmed = mount.history.list(fileId, { limit: 600 });
        expect(trimmed).toHaveLength(500);
        expect(trimmed[0].eventType).toBe('restored');
    });

    test('recording alone never lets a path grow past 500 rows', async () => {
        const fileId = await mount.touchFile(rootId, 'record-only.txt', 'text/plain');
        const otherId = await mount.touchFile(rootId, 'record-other.txt', 'text/plain');
        mount.history.record({ pathId: otherId, eventType: 'restored', actor: testActor('u6') });

        for (let i = 0; i < 510; i++) {
            mount.history.record({ pathId: fileId, eventType: 'restored', actor: testActor('u6') });
        }

        expect(mount.history.list(fileId, { limit: 600 })).toHaveLength(500);
        expect(mount.history.list(otherId, { limit: 600 })).toHaveLength(1);
    });
});

describe('FileHistory edited-row prune', () => {
    let mount: Mount;
    let rootId: string;
    let metaDb: ManagedDatabase<SchemaType>;

    beforeAll(async () => {
        const config = createTestMountConfig('test-prune-old', 'local-key');
        const { getter, captured } = createGetLocalDatabase(TEST_DIR);
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, getter);
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
        metaDb = captured.get('mounts/test-prune-old/metadata.db')!;
    });

    test('a recorded edit trims edited rows beyond 100 but keeps an older structural row', async () => {
        const fileId = await mount.touchFile(rootId, 'edited-events.txt', 'text/plain');

        // Backdated so it is the oldest row: an age cap or a naive trim would drop it first.
        const oldDate = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
        metaDb.db
            .insert(fileEvents)
            .values({
                id: crypto.randomUUID(),
                pathId: fileId,
                eventType: 'created',
                actor: actorRef('u7'),
                details: null,
                createdAt: oldDate,
            })
            .run();
        for (let i = 0; i < 150; i++) {
            metaDb.db
                .insert(fileEvents)
                .values({
                    id: crypto.randomUUID(),
                    pathId: fileId,
                    eventType: 'edited',
                    actor: actorRef('u7'),
                    details: null,
                    createdAt: new Date(),
                })
                .run();
        }

        expect(mount.history.list(fileId, { limit: 600 })).toHaveLength(151);

        mount.history.record({ pathId: fileId, eventType: 'edited', actor: testActor('u7') });

        const trimmed = mount.history.list(fileId, { limit: 600 });
        expect(trimmed).toHaveLength(101);
        expect(trimmed.at(-1)?.eventType).toBe('created');
    });
});

describe('Drive history recording', () => {
    let ctx: TestContext;
    let aliceToken: string;
    let aliceOwnerId: string;
    let aliceMountId: string;
    // A fresh folder per run, so a rerun finds none of the names below taken.
    let parentId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        aliceToken = ctx.alice.user.sessionToken;
        aliceOwnerId = ctx.alice.user.id;

        const mountsRes = await authedRequest(aliceToken, `/drive/${aliceOwnerId}/mounts`);
        const mountsData = (await mountsRes.json()) as { id: string }[];
        aliceMountId = mountsData[0].id;

        const rootRes = await authedRequest(aliceToken, `/drive/${aliceOwnerId}/${aliceMountId}/root`);
        const root = (await rootRes.json()) as { id: string };
        const parent = await drivePost(aliceToken, aliceOwnerId, aliceMountId, `folder/${root.id}`, {
            folderName: `history-${crypto.randomUUID()}`,
        });
        parentId = parent.id;
    });

    test('create folder records created', async () => {
        const folder = await drivePost(aliceToken, aliceOwnerId, aliceMountId, `folder/${parentId}`, {
            folderName: 'HistFolder',
        });
        const res = await authedRequest(aliceToken, `/drive/${aliceOwnerId}/${aliceMountId}/path/${folder.id}/history`);
        expect(res.status).toBe(200);
        const events = (await res.json()) as FileEvent[];
        expect(events.some((e) => e.eventType === 'created')).toBe(true);
        const created = events.find((e) => e.eventType === 'created')!;
        expect(created.actor).toBe(testRef(aliceOwnerId));
    });

    test('rename records renamed with old/new names', async () => {
        const folder = await drivePost(aliceToken, aliceOwnerId, aliceMountId, `folder/${parentId}`, {
            folderName: 'RenameMe',
        });
        await drivePut(aliceToken, aliceOwnerId, aliceMountId, `path/${folder.id}/rename`, { newName: 'Renamed' });
        const res = await authedRequest(aliceToken, `/drive/${aliceOwnerId}/${aliceMountId}/path/${folder.id}/history`);
        const events = (await res.json()) as FileEvent[];
        const renamed = events.filter((e) => e.eventType === 'renamed').map((e) => e.details);
        expect(renamed).toEqual([{ oldName: 'RenameMe', newName: 'Renamed' }]);
    });

    test('upload records uploaded with size', async () => {
        const folder = await drivePost(aliceToken, aliceOwnerId, aliceMountId, `folder/${parentId}`, {
            folderName: 'UploadFolder',
        });
        const content = 'hello world';
        const file = new File([content], 'test.txt', { type: 'text/plain' });
        const uploaded = await driveUpload(aliceToken, aliceOwnerId, aliceMountId, folder.id, file);
        const res = await authedRequest(
            aliceToken,
            `/drive/${aliceOwnerId}/${aliceMountId}/path/${uploaded.id}/history`,
        );
        const events = (await res.json()) as FileEvent[];
        const uploadedEvents = events.filter((e) => e.eventType === 'uploaded').map((e) => e.details);
        expect(uploadedEvents).toEqual([{ size: content.length }]);
    });

    test('an inline save records edited, not a second uploaded', async () => {
        const file = new File(['draft'], 'inline-save.txt', { type: 'text/plain' });
        const uploaded = await driveUpload(aliceToken, aliceOwnerId, aliceMountId, parentId, file);
        const contentUrl = `/editor/${aliceOwnerId}/${aliceMountId}/${uploaded.id}/content`;
        const { etag } = await assertJson<FileEditorContent>(await authedRequest(aliceToken, contentUrl));
        const save = await authedRequest(aliceToken, contentUrl, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: 'final', expectedEtag: etag }),
        });
        expect(save.status).toBe(200);

        const events = await assertJson<FileEvent[]>(
            await authedRequest(aliceToken, `/drive/${aliceOwnerId}/${aliceMountId}/path/${uploaded.id}/history`),
        );
        expect(events.filter((e) => e.eventType === 'edited')).toHaveLength(1);
        expect(events.filter((e) => e.eventType === 'uploaded')).toHaveLength(1);
    });

    test('move records moved with parent ids', async () => {
        const folder1 = await drivePost(aliceToken, aliceOwnerId, aliceMountId, `folder/${parentId}`, {
            folderName: 'MoveSource',
        });
        const folder2 = await drivePost(aliceToken, aliceOwnerId, aliceMountId, `folder/${parentId}`, {
            folderName: 'MoveDest',
        });
        const file = new File(['content'], 'moveme.txt', { type: 'text/plain' });
        const uploaded = await driveUpload(aliceToken, aliceOwnerId, aliceMountId, folder1.id, file);

        await driveMove(aliceToken, aliceOwnerId, aliceMountId, [uploaded.id], folder2.id);
        const res = await authedRequest(
            aliceToken,
            `/drive/${aliceOwnerId}/${aliceMountId}/path/${uploaded.id}/history`,
        );
        const events = (await res.json()) as FileEvent[];
        const moved = events.filter((e) => e.eventType === 'moved').map((e) => e.details);
        expect(moved).toEqual([{ oldParentId: folder1.id, newParentId: folder2.id }]);
    });

    test('acl PUT records acl-changed with the added references', async () => {
        const folder = await drivePost(aliceToken, aliceOwnerId, aliceMountId, `folder/${parentId}`, {
            folderName: 'ShareMe',
        });
        await drivePut(aliceToken, aliceOwnerId, aliceMountId, `path/${folder.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: false }],
        });
        const res = await authedRequest(aliceToken, `/drive/${aliceOwnerId}/${aliceMountId}/path/${folder.id}/history`);
        const events = (await res.json()) as FileEvent[];
        const aclChanged = events.filter((e) => e.eventType === 'acl-changed').map((e) => e.details);
        expect<unknown[]>(aclChanged).toEqual([{ added: [ctx.bob.user.id], removed: [], viewers: [ctx.bob.user.id] }]);
    });

    test('acl PUT records a changed role, General access, its expiry and Editors can share, and nothing else', async () => {
        const folder = await drivePost(aliceToken, aliceOwnerId, aliceMountId, `folder/${parentId}`, {
            folderName: 'ShareSettings',
        });
        const bob = ctx.bob.user.id;
        const nobody = { added: [], removed: [] };
        const end = new Date('2099-01-21T00:00:00Z');
        // The newest history row after this save, or null when the save added none.
        let seen = 0;
        const saved = async (delta: DriveACLDelta) => {
            await drivePut(aliceToken, aliceOwnerId, aliceMountId, `path/${folder.id}/acl`, delta);
            const url = `/drive/${aliceOwnerId}/${aliceMountId}/path/${folder.id}/history`;
            const events = await assertJson<FileEvent[]>(await authedRequest(aliceToken, url));
            const changes = events.filter((e) => e.eventType === 'acl-changed');
            const isNew = changes.length > seen;
            seen = changes.length;
            return isNew ? changes[0]?.details : null;
        };

        await saved({ add: [{ id: bob, read: true, write: false }] });
        expect<unknown>(await saved({ add: [{ id: bob, read: true, write: true }] })).toEqual({
            ...nobody,
            editors: [bob],
        });
        expect<unknown>(await saved({ add: [{ id: bob, read: true, write: false }] })).toEqual({
            ...nobody,
            viewers: [bob],
        });
        expect(await saved({ add: [{ id: bob, read: true, write: false }] })).toBeNull();

        // An entry that grants nothing takes the access away.
        expect<unknown>(await saved({ add: [{ id: bob, read: false, write: false }] })).toEqual({
            added: [],
            removed: [bob],
        });

        expect<unknown>(await saved({ visibility: 'link' })).toEqual({
            ...nobody,
            generalAccess: { visibility: 'link', expiresAt: null },
        });
        expect<unknown>(await saved({ visibility: 'link', visibilityExpiresAt: end })).toEqual({
            ...nobody,
            generalAccess: { expiresAt: end.getTime() },
        });
        expect(await saved({ visibility: 'link', visibilityExpiresAt: end })).toBeNull();
        expect<unknown>(await saved({ visibility: 'public-write', visibilityExpiresAt: end })).toEqual({
            ...nobody,
            generalAccess: { visibility: 'public-write', expiresAt: end.getTime() },
        });
        expect<unknown>(await saved({ visibility: 'public-write' })).toEqual({
            ...nobody,
            generalAccess: { expiresAt: null },
        });
        expect<unknown>(await saved({ visibility: 'private' })).toEqual({
            ...nobody,
            generalAccess: { visibility: 'private', expiresAt: null },
        });

        expect<unknown>(await saved({ sharingRestricted: true })).toEqual({ ...nobody, editorsCanShare: false });
        expect(await saved({ sharingRestricted: true })).toBeNull();
        expect<unknown>(await saved({ sharingRestricted: false })).toEqual({ ...nobody, editorsCanShare: true });

        // An access that expired is closed already, so closing it by hand is no change.
        const soon = new Date(Date.now() + 60_000);
        await saved({ visibility: 'link', visibilityExpiresAt: soon });
        setSystemTime(soon.getTime() + 60_000);
        expect(await saved({ visibility: 'private' })).toBeNull();
    });

    test('trash records trashed; restore records restored', async () => {
        const file = new File(['content'], 'trashme.txt', { type: 'text/plain' });
        const uploaded = await driveUpload(aliceToken, aliceOwnerId, aliceMountId, parentId, file);

        await driveTrash(aliceToken, aliceOwnerId, aliceMountId, [uploaded.id]);

        const restoreRes = await driveRestore(aliceToken, aliceOwnerId, aliceMountId, [uploaded.id]);
        expect(restoreRes.status).toBe(200);

        const res = await authedRequest(
            aliceToken,
            `/drive/${aliceOwnerId}/${aliceMountId}/path/${uploaded.id}/history`,
        );
        const events = (await res.json()) as FileEvent[];
        expect(events.some((e) => e.eventType === 'trashed')).toBe(true);
        expect(events.some((e) => e.eventType === 'restored')).toBe(true);
    });

    test('copy records copied on root and descendants', async () => {
        const home = await getHome(aliceOwnerId);

        const folder = await drivePost(aliceToken, aliceOwnerId, aliceMountId, `folder/${parentId}`, {
            folderName: 'CopySource',
        });
        const subFile = new File(['content'], 'subfile.txt', { type: 'text/plain' });
        const sourceChild = await driveUpload(aliceToken, aliceOwnerId, aliceMountId, folder.id, subFile);

        const destFolder = await drivePost(aliceToken, aliceOwnerId, aliceMountId, `folder/${parentId}`, {
            folderName: 'CopyDest',
        });

        const actor = await getUserById(ctx.alice.user.id);
        expect(actor).not.toBeNull();
        const copied = (
            await home.drive.copyPaths(
                aliceMountId,
                [folder.id],
                { drive: home.drive, mountId: aliceMountId, parentId: destFolder.id },
                actor!,
            )
        ).copies[0];

        // Root folder copy records 'copied'
        const res = await authedRequest(aliceToken, `/drive/${aliceOwnerId}/${aliceMountId}/path/${copied.id}/history`);
        const events = (await res.json()) as FileEvent[];
        expect(events.find((e) => e.pathId === copied.id && e.eventType === 'copied')?.details).toBeNull();

        // Descendant in the copied folder also records 'copied', and no event names the source it came from
        const copiedChildren = await driveGet<{ id: string; name: string }[]>(
            aliceToken,
            aliceOwnerId,
            aliceMountId,
            `folder/${copied.id}`,
        );
        const copiedChild = findOrFail(copiedChildren, (c) => c.name === 'subfile.txt');

        const childHistoryRes = await authedRequest(
            aliceToken,
            `/drive/${aliceOwnerId}/${aliceMountId}/path/${copiedChild.id}/history`,
        );
        const childEvents = (await childHistoryRes.json()) as FileEvent[];
        const childCopied = childEvents.filter((e) => e.eventType === 'copied');
        expect(childCopied).toHaveLength(1);
        expect(childCopied[0].details).toBeNull();
        expect(JSON.stringify([...events, ...childEvents])).not.toContain(sourceChild.id);
        expect(JSON.stringify([...events, ...childEvents])).not.toContain(folder.id);
    });

    test('folder history endpoint includes descendant events', async () => {
        const folder = await drivePost(aliceToken, aliceOwnerId, aliceMountId, `folder/${parentId}`, {
            folderName: 'ParentFolder',
        });
        const file = new File(['content'], 'child.txt', { type: 'text/plain' });
        const uploaded = await driveUpload(aliceToken, aliceOwnerId, aliceMountId, folder.id, file);

        await drivePut(aliceToken, aliceOwnerId, aliceMountId, `path/${uploaded.id}/rename`, {
            newName: 'renamed.txt',
        });

        const res = await authedRequest(aliceToken, `/drive/${aliceOwnerId}/${aliceMountId}/path/${folder.id}/history`);
        const events = (await res.json()) as FileEvent[];
        expect(events.some((e) => e.pathId === uploaded.id)).toBe(true);
    });

    test('403 for bob without access', async () => {
        const folder = await drivePost(aliceToken, aliceOwnerId, aliceMountId, `folder/${parentId}`, {
            folderName: 'NoAccessFolder',
        });
        const res = await authedRequest(
            ctx.bob.user.sessionToken,
            `/drive/${aliceOwnerId}/${aliceMountId}/path/${folder.id}/history`,
        );
        expect(res.status).toBe(403);
    });

    test('200 with read share', async () => {
        const folder = await drivePost(aliceToken, aliceOwnerId, aliceMountId, `folder/${parentId}`, {
            folderName: 'SharedForHistory',
        });
        await drivePut(aliceToken, aliceOwnerId, aliceMountId, `path/${folder.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: false }],
        });
        const res = await authedRequest(
            ctx.bob.user.sessionToken,
            `/drive/${aliceOwnerId}/${aliceMountId}/path/${folder.id}/history`,
        );
        expect(res.status).toBe(200);
    });

    test('version-restored after save+restore', async () => {
        const home = await getHome(aliceOwnerId);

        const alice = present(await getUserById(ctx.alice.user.id), 'Alice');
        const newPath = await home.drive.create(aliceMountId, parentId, 'VersionTestDoc', 'doc', alice);
        const version = await home.drive.saveVersion(aliceMountId, newPath.id);
        await home.drive.restoreContainer(aliceMountId, newPath.id, version.name, alice);

        const res = await authedRequest(
            aliceToken,
            `/drive/${aliceOwnerId}/${aliceMountId}/path/${newPath.id}/history`,
        );
        const events = (await res.json()) as FileEvent[];
        const versionRestored = events.filter((e) => e.eventType === 'version-restored').map((e) => e.details);
        expect(versionRestored).toEqual([{ versionName: version.name }]);
    });

    test('versions-deleted after Delete history', async () => {
        const doc = await drivePost(aliceToken, aliceOwnerId, aliceMountId, `folder/${parentId}/create/doc`, {
            fileName: 'DeleteHistoryDoc',
        });
        const home = await getHome(aliceOwnerId);
        await home.drive.saveVersion(aliceMountId, doc.id);
        const deleted = await authedRequest(
            aliceToken,
            `/drive/${aliceOwnerId}/${aliceMountId}/file/${doc.id}/versions`,
            { method: 'DELETE' },
        );
        expect(deleted.status).toBe(200);

        const res = await authedRequest(aliceToken, `/drive/${aliceOwnerId}/${aliceMountId}/path/${doc.id}/history`);
        const events = (await res.json()) as FileEvent[];
        const entry = events.find((e) => e.eventType === 'versions-deleted');
        expect(entry?.actor).toBe(testRef(ctx.alice.user.id));
    });

    test('recording a file event broadcasts drive:file-history-updated to owner + shared members', async () => {
        const folder = await drivePost(aliceToken, aliceOwnerId, aliceMountId, `folder/${parentId}`, {
            folderName: 'BroadcastMe',
        });
        // Share with bob so he is an effective member of the file-history fan-out.
        await drivePut(aliceToken, aliceOwnerId, aliceMountId, `path/${folder.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: false }],
        });

        const aliceSse = await collectSSE(aliceOwnerId);
        const bobSse = await collectSSE(ctx.bob.user.id);

        await drivePut(aliceToken, aliceOwnerId, aliceMountId, `path/${folder.id}/rename`, { newName: 'Broadcasted' });

        const isHistoryEvent = (e: SSEvent): boolean =>
            e.type === SSEventType.DRIVE_FILE_HISTORY_UPDATED && 'path' in e && e.path.id === folder.id;
        await aliceSse.next(isHistoryEvent);
        await bobSse.next(isHistoryEvent);
        aliceSse.stop();
        bobSse.stop();
        const counts = [aliceSse.events, bobSse.events].map((events) => events.filter(isHistoryEvent).length);
        expect(counts).toEqual([1, 1]);
    });

    test('moving an item broadcasts drive:file-history-updated to owner + destination members', async () => {
        // Move records history inline (no recordFileEvent) — it must still fan the broadcast out.
        const src = await drivePost(aliceToken, aliceOwnerId, aliceMountId, `folder/${parentId}`, {
            folderName: 'MoveBroadcastSrc',
        });
        const dest = await drivePost(aliceToken, aliceOwnerId, aliceMountId, `folder/${parentId}`, {
            folderName: 'MoveBroadcastDest',
        });
        // Share the destination with bob so he is an effective member of the moved item's new chain.
        await drivePut(aliceToken, aliceOwnerId, aliceMountId, `path/${dest.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: false }],
        });
        const file = new File(['content'], 'movebroadcast.txt', { type: 'text/plain' });
        const uploaded = await driveUpload(aliceToken, aliceOwnerId, aliceMountId, src.id, file);

        const aliceSse = await collectSSE(aliceOwnerId);
        const bobSse = await collectSSE(ctx.bob.user.id);

        await driveMove(aliceToken, aliceOwnerId, aliceMountId, [uploaded.id], dest.id);

        const isHistoryEvent = (e: SSEvent): boolean =>
            e.type === SSEventType.DRIVE_FILE_HISTORY_UPDATED && 'path' in e && e.path.id === uploaded.id;
        await aliceSse.next(isHistoryEvent);
        await bobSse.next(isHistoryEvent);
        aliceSse.stop();
        bobSse.stop();
        const counts = [aliceSse.events, bobSse.events].map((events) => events.filter(isHistoryEvent).length);
        expect(counts).toEqual([1, 1]);
    });
});

// The file-event notification now carries the whole event: title = action line, body = primary
// content, details = { secondary, cardId, chatName, pathType } — composed through describeFileEvent,
// the same phrasing the activity panel renders with.
describe('file-event notifications carry the event details', () => {
    let ctx: TestContext;
    let aliceToken: string;
    let bobToken: string;
    let aliceOwnerId: string;
    let mountId: string;
    // A fresh folder per run, so a rerun finds the board's name free.
    let parentId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        aliceToken = ctx.alice.user.sessionToken;
        bobToken = ctx.bob.user.sessionToken;
        aliceOwnerId = ctx.alice.user.id;

        const mounts = await assertJson<{ id: string }[]>(
            await authedRequest(aliceToken, `/drive/${aliceOwnerId}/mounts`),
        );
        mountId = mounts[0].id;
        const root = await assertJson<{ id: string }>(
            await authedRequest(aliceToken, `/drive/${aliceOwnerId}/${mountId}/root`),
        );
        const parent = await drivePost(aliceToken, aliceOwnerId, mountId, `folder/${root.id}`, {
            folderName: `notifications-${crypto.randomUUID()}`,
        });
        parentId = parent.id;
    });

    async function notificationsFor(userId: string): Promise<Notification[]> {
        const home = await getHome(userId);
        return home.notifications.list();
    }

    // The watcher delivery runs after the request answers, so wait until the row has the title the test expects.
    async function rowsWithTitle(userId: string, pathId: string, title: string): Promise<Notification[]> {
        return eventually(async () => {
            const rows = (await notificationsFor(userId)).filter((n) => n.tag === fileEventTag(pathId));
            return rows.some((n) => n.title === title) ? rows : undefined;
        }, `the "${title}" notification`);
    }

    function fileEventTag(pathId: string): string {
        return `file-event:${aliceOwnerId}:${mountId}:${pathId}`;
    }

    function postCardEvent(pathId: string, body: Record<string, unknown>): Promise<Response> {
        return authedRequest(aliceToken, `/drive/${aliceOwnerId}/${mountId}/path/${pathId}/history`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }

    test('a card-added event reaches the watcher with body + card details, and coalesces to the latest', async () => {
        const board = await drivePost<DrivePath>(
            aliceToken,
            aliceOwnerId,
            mountId,
            `folder/${parentId}/create/stickies`,
            {
                fileName: 'DetailBoard',
            },
        );
        await drivePut(aliceToken, aliceOwnerId, mountId, `path/${board.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: false }],
        });
        await authedRequest(bobToken, `/drive/${aliceOwnerId}/${mountId}/path/${board.id}/watch`, { method: 'POST' });

        const added = await postCardEvent(board.id, {
            eventType: 'card-added',
            details: { card: 'Hello', toColumn: 'To Do', cardId: 'c1' },
        });
        expect(added.status).toBe(200);

        const [row] = await rowsWithTitle(ctx.bob.user.id, board.id, 'Alice Test added a card to "DetailBoard"');
        expect<unknown[]>([row.title, row.body, row.details]).toEqual([
            'Alice Test added a card to "DetailBoard"',
            'Hello',
            { cardId: 'c1', secondary: 'in To Do', pathType: 'stickies' },
        ]);

        // A second, different event on the same board upserts the ONE tagged row to the latest change
        const moved = await postCardEvent(board.id, {
            eventType: 'card-moved',
            details: { card: 'Hello', toColumn: 'Done', cardId: 'c1' },
        });
        expect(moved.status).toBe(200);

        const rows = await rowsWithTitle(ctx.bob.user.id, board.id, 'Alice Test moved a card in "DetailBoard"');
        expect(rows).toHaveLength(1);
        expect(rows[0].title).toBe('Alice Test moved a card in "DetailBoard"');
        expect(rows[0].body).toBe('Hello → Done');
        expect(rows[0].details).toEqual({ cardId: 'c1', pathType: 'stickies' });
    });
});
