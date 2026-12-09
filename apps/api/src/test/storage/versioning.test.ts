import { Database } from 'bun:sqlite';
import { beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { Snapshot } from '@workspace/lib/types/versioning';
import { sql } from 'drizzle-orm';
import * as Y from 'yjs';
import type { Mount } from '../../lib/mount/mount';
import type { RetentionPolicy } from '../../lib/versioning/retention';
import { DAY_MS, DEFAULT_RETENTION, HOUR_MS, selectSnapshotsToPrune } from '../../lib/versioning/retention';
import { formatSnapshotTimestamp, parseSnapshotTimestamp } from '../../lib/versioning/timestamp';
import { flushContentReindex } from '../mount-test-helpers';
import type { TestContext } from '../setup';
import {
    authedRequest,
    chatGet,
    chatPost,
    driveGet,
    drivePost,
    firstMountId,
    getTestContext,
    listVersions,
    rejectionOf,
    restoreVersion,
} from '../setup';

describe('snapshot timestamp', () => {
    test('formats Date to filename-safe ISO with .db extension', () => {
        expect(formatSnapshotTimestamp(new Date('2026-05-31T13:45:00.123Z'))).toBe('2026-05-31T13-45-00-123Z.db');
    });
    test('round-trips', () => {
        const d = new Date('2026-05-31T13:45:00.123Z');
        expect(parseSnapshotTimestamp(formatSnapshotTimestamp(d))?.toISOString()).toBe(d.toISOString());
    });
    test('returns null for non-snapshot names', () => {
        expect(parseSnapshotTimestamp('data.db')).toBeNull();
        expect(parseSnapshotTimestamp('2026-05-31T13-45-00-123Z')).toBeNull();
    });
});

describe('retention pruning (absolute time buckets)', () => {
    // Absolute bucketing is now-independent, so tests use concrete timestamps.
    const at = (iso: string, id: string) => ({ id, name: formatSnapshotTimestamp(new Date(iso)) });
    const prune = (items: { id: string; name: string }[], policy: RetentionPolicy) =>
        selectSnapshotsToPrune(items, policy)
            .map((s) => s.id)
            .sort();

    test('same hour bucket: keep only the newest', () => {
        const items = [
            at('2026-05-31T10:05:00.000Z', 'a'),
            at('2026-05-31T10:35:00.000Z', 'b'),
            at('2026-05-31T10:55:00.000Z', 'c'),
        ];
        const policy: RetentionPolicy = { buckets: [{ intervalMs: HOUR_MS, count: 24 }] };
        expect(prune(items, policy)).toEqual(['a', 'b']); // keep c
    });

    test('distinct hour buckets: keep the newest of each', () => {
        const items = [
            at('2026-05-31T08:30:00.000Z', 'a'),
            at('2026-05-31T08:50:00.000Z', 'b'),
            at('2026-05-31T09:10:00.000Z', 'c'),
            at('2026-05-31T09:40:00.000Z', 'd'),
        ];
        const policy: RetentionPolicy = { buckets: [{ intervalMs: HOUR_MS, count: 24 }] };
        expect(prune(items, policy)).toEqual(['a', 'c']); // keep b (08:00), d (09:00)
    });

    test('keeps only the `count` most recent buckets', () => {
        const items = [
            at('2026-05-31T08:30:00.000Z', 'a'),
            at('2026-05-31T09:30:00.000Z', 'b'),
            at('2026-05-31T10:30:00.000Z', 'c'),
        ];
        const policy: RetentionPolicy = { buckets: [{ intervalMs: HOUR_MS, count: 2 }] };
        expect(prune(items, policy)).toEqual(['a']); // keep the two newest hours (b, c)
    });

    test('rolls off beyond the `count` most recent buckets', () => {
        const base = Date.parse('2026-05-31T00:00:00.000Z');
        const items = Array.from({ length: 13 }, (_, i) => at(new Date(base + i * HOUR_MS).toISOString(), `h${i}`));
        const policy: RetentionPolicy = { buckets: [{ intervalMs: HOUR_MS, count: 12 }] };
        expect(selectSnapshotsToPrune(items, policy).map((p) => p.id)).toEqual(['h0']); // oldest hour drops
    });

    test('multi-tier union: daily keeps what the hourly window dropped', () => {
        const items = [
            at('2026-05-30T12:00:00.000Z', 'yesterday'),
            at('2026-05-31T09:00:00.000Z', 'today-am'),
            at('2026-05-31T10:00:00.000Z', 'today-late'),
        ];
        // hourly keeps only the most recent hour (today-late); daily keeps the newest
        // of each day (today-late + yesterday). Union drops today-am.
        const policy: RetentionPolicy = {
            buckets: [
                { intervalMs: HOUR_MS, count: 1 },
                { intervalMs: DAY_MS, count: 7 },
            ],
        };
        expect(prune(items, policy)).toEqual(['today-am']);
    });

    test('default policy: a dense hour collapses to one snapshot', () => {
        const base = Date.parse('2026-05-31T10:00:00.000Z');
        const items = Array.from({ length: 50 }, (_, i) => at(new Date(base + i * 60_000).toISOString(), `s${i}`));
        const pruned = selectSnapshotsToPrune(items, DEFAULT_RETENTION);
        expect(pruned).toHaveLength(49);
        expect(pruned.map((p) => p.id)).not.toContain('s49'); // s49 (newest) is kept
    });

    test('ignores names that are not snapshots', () => {
        const items = [
            at('2026-05-31T10:05:00.000Z', 'a'),
            { id: 'junk', name: 'garbage.db' },
            at('2026-05-31T10:55:00.000Z', 'b'),
        ];
        const policy: RetentionPolicy = { buckets: [{ intervalMs: HOUR_MS, count: 24 }] };
        expect(prune(items, policy)).toEqual(['a']); // junk ignored; keep b (newest)
    });
});

async function saveVersion(token: string, ownerId: string, mountId: string, pathId: string): Promise<Snapshot> {
    const res = await authedRequest(token, `/drive/${ownerId}/${mountId}/file/${pathId}/versions/save`, {
        method: 'POST',
    });
    if (res.status !== 200) throw new Error(`saveVersion failed: ${res.status} ${await res.text()}`);
    return (await res.json()) as Snapshot;
}

describe('versions HTTP routes', () => {
    let ctx: TestContext;
    let aliceMountId: string;
    let aliceRootId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        aliceMountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
        const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, 'root');
        aliceRootId = root.id;
    });

    test('chat: save → restore round-trips messages', async () => {
        const token = ctx.alice.user.sessionToken;
        const ownerId = ctx.alice.user.id;

        const chat = await drivePost<DrivePath>(token, ownerId, aliceMountId, `folder/${aliceRootId}/create/chat`, {
            fileName: 'versions-roundtrip',
        });

        // Post v1.
        await chatPost(token, ownerId, aliceMountId, `${chat.id}/messages`, { content: 'v1' });

        // No versions yet — single write is well under writesPerSnapshot (100).
        expect(await listVersions(token, ownerId, aliceMountId, chat.id)).toEqual([]);

        // Save explicitly.
        const saved = await saveVersion(token, ownerId, aliceMountId, chat.id);
        expect(saved.name).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.db$/);

        // Post v2 after the snapshot.
        await chatPost(token, ownerId, aliceMountId, `${chat.id}/messages`, { content: 'v2' });

        // Restore the saved version.
        await restoreVersion(token, ownerId, aliceMountId, chat.id, saved.name);

        // After restore: only v1 visible.
        const messages = await chatGet<{ content: string }[]>(token, ownerId, aliceMountId, `${chat.id}/messages`);
        expect(messages.map((m) => m.content)).toEqual(['v1']);

        // Two versions now: the manual save + the pre-restore auto-snapshot.
        const after = await listVersions(token, ownerId, aliceMountId, chat.id);
        expect(after.length).toBe(2);

        // The restored data.db row's hash must be the sha256 of the restored snapshot's bytes —
        // pins the hasher in replaceContainerDataDb (opening the chat above updates size, never hash).
        const { getHome } = await import('../../lib/home');
        const home = await getHome(ownerId);
        const mount = (home.drive as unknown as { getMount(id: string): Mount }).getMount(aliceMountId);
        const versionsFolder = await mount.getChildByName(chat.id, 'versions');
        const versionFile = await mount.getChildByName(versionsFolder!.id, saved.name);
        const snapshotBytes = await (await mount.readFile(versionFile!.id))!.arrayBuffer();
        const expectedHash = new Bun.CryptoHasher('sha256').update(new Uint8Array(snapshotBytes)).digest('hex');
        const dataDb = await mount.getChildByName(chat.id, 'data.db');
        expect(dataDb?.hash).toBe(expectedHash);
    });

    // A sync writes new bytes without hashing them, so the hash the restore stored no longer names them.
    test('chat: a sync after a restore drops the restored hash', async () => {
        const token = ctx.alice.user.sessionToken;
        const ownerId = ctx.alice.user.id;
        const chat = await drivePost<DrivePath>(token, ownerId, aliceMountId, `folder/${aliceRootId}/create/chat`, {
            fileName: 'versions-sync-hash',
        });
        await chatPost(token, ownerId, aliceMountId, `${chat.id}/messages`, { content: 'v1' });
        const saved = await saveVersion(token, ownerId, aliceMountId, chat.id);
        await restoreVersion(token, ownerId, aliceMountId, chat.id, saved.name);

        const { getHome } = await import('../../lib/home');
        const home = await getHome(ownerId);
        const mount = (home.drive as unknown as { getMount(id: string): Mount }).getMount(aliceMountId);
        const restored = await mount.getChildByName(chat.id, 'data.db');
        const restoredBytes = (await (await mount.readFile(restored?.id ?? ''))?.arrayBuffer()) ?? new ArrayBuffer(0);
        expect(restored?.hash).toBe(new Bun.CryptoHasher('sha256').update(new Uint8Array(restoredBytes)).digest('hex'));

        await chatPost(token, ownerId, aliceMountId, `${chat.id}/messages`, { content: 'v2' });
        await home.drive.flushContainerDb(aliceMountId, chat.id);
        expect((await mount.getChildByName(chat.id, 'data.db'))?.hash).toBeNull();
    });

    // replaceContainerDataDb writes data.db without an onSync, so the chat restore must mark the
    // container contentDirty itself — otherwise body search serves pre-restore content until the
    // next write. (The Yjs restore path converges via DbProvider → sync → onSync; chat has no Y.Doc.)
    test('chat: restore marks the container for content reindex (body search follows the restore)', async () => {
        const token = ctx.alice.user.sessionToken;
        const ownerId = ctx.alice.user.id;

        const chat = await drivePost<DrivePath>(token, ownerId, aliceMountId, `folder/${aliceRootId}/create/chat`, {
            fileName: 'versions-restore-reindex',
        });
        await chatPost(token, ownerId, aliceMountId, `${chat.id}/messages`, { content: 'grobblev1 body' });
        const saved = await saveVersion(token, ownerId, aliceMountId, chat.id);

        const { getHome } = await import('../../lib/home');
        const home = await getHome(ownerId);
        // The save's flush auto-indexed v1; the 2-min cap would defer every later re-extract, so
        // age the index stamp before each drain. Settle the in-flight drain first so it can't
        // overwrite the aged stamp mid-test.
        const mount = (home.drive as unknown as { getMount(id: string): Mount }).getMount(aliceMountId);
        const ageIndexStamp = () => mount.db.run(sql`UPDATE paths SET contentIndexedAt = 0 WHERE id = ${chat.id}`);
        await flushContentReindex(home.drive);

        // Index the pre-restore body (v1 + v2).
        await chatPost(token, ownerId, aliceMountId, `${chat.id}/messages`, { content: 'grobblev2 body' });
        ageIndexStamp();
        await home.drive.flushContainerDb(aliceMountId, chat.id);
        await flushContentReindex(home.drive);
        expect(home.drive.search({ q: 'grobblev2', limit: 20 }).some((h) => h.id === chat.id)).toBe(true);

        await restoreVersion(token, ownerId, aliceMountId, chat.id, saved.name);

        ageIndexStamp();
        await flushContentReindex(home.drive);
        expect(home.drive.search({ q: 'grobblev2', limit: 20 }).some((h) => h.id === chat.id)).toBe(false);
        expect(home.drive.search({ q: 'grobblev1', limit: 20 }).some((h) => h.id === chat.id)).toBe(true);
    });

    test('eigendoc: save + list returns parsed snapshot metadata', async () => {
        const token = ctx.alice.user.sessionToken;
        const ownerId = ctx.alice.user.id;

        const doc = await drivePost<DrivePath>(token, ownerId, aliceMountId, `folder/${aliceRootId}/create/doc`, {
            fileName: 'versions-eigendoc',
        });

        const saved = await saveVersion(token, ownerId, aliceMountId, doc.id);
        expect(saved.name).toMatch(/\.db$/);
        expect(saved.size).toBeGreaterThan(0);

        const list = await listVersions(token, ownerId, aliceMountId, doc.id);
        expect(list.length).toBe(1);
        expect(list[0].name).toBe(saved.name);
        // Raw res.json() leaves `createdAt` as the ISO string the server sent; Date wrapping
        // tolerates either string (here) or Date (Eden Treaty's reviver) at runtime.
        expect(new Date(list[0].createdAt).getTime()).toBeGreaterThan(0);
    });

    test('eigendoc: restoring an older snapshot when a newer one shares its retention slot', async () => {
        // Regression: with default retention every snapshot taken within the same
        // hour falls in slot 0, so the pre-restore snapshot taken during restore
        // becomes the newest entry and prunes the older snapshot the user clicked.
        // restoreContainer reads the target's content out up front (before the
        // pre-restore snapshot), so the restore still succeeds even though that
        // prune removes the target from versions/.
        const token = ctx.alice.user.sessionToken;
        const ownerId = ctx.alice.user.id;

        const doc = await drivePost<DrivePath>(token, ownerId, aliceMountId, `folder/${aliceRootId}/create/sheets`, {
            fileName: 'versions-restore-older',
        });

        const older = await saveVersion(token, ownerId, aliceMountId, doc.id);
        // A second save survives the first one's prune (the freshly-written one is
        // excluded) but puts both snapshots in slot 0 — the configuration that
        // would otherwise sacrifice `older` on the next snapshot.
        const newer = await saveVersion(token, ownerId, aliceMountId, doc.id);

        const res = await authedRequest(
            token,
            `/drive/${ownerId}/${aliceMountId}/file/${doc.id}/versions/${encodeURIComponent(older.name)}/restore`,
            { method: 'POST' },
        );
        expect(res.status).toBe(200);
        // The pre-restore snapshot pruned the version the restore read, as the regression needs.
        const names = (await listVersions(token, ownerId, aliceMountId, doc.id)).map((version) => version.name);
        expect(names.includes(older.name)).toBe(false);
        expect(names).toContain(newer.name);
    });

    test('eigendoc: restore applies snapshot to the live Y.Doc — no data.db swap', async () => {
        // Yjs restore should NOT replace data.db (that approach loses to CRDT merge
        // when clients reconnect). Instead the server reads the snapshot's Yjs
        // state and applies it to the live CollabDocument's Y.Doc — the
        // transaction's single update broadcasts to all connected WebSockets
        // and persists via DbProvider. This test drives Drive directly (no WS)
        // and asserts that:
        //   1. The live Y.Doc's state matches the snapshot's content after restore.
        //   2. data.db retains its identity (same path id) — only doc_updates grows.
        const { getHome } = await import('../../lib/home');
        const home = await getHome(ctx.alice.user.id);
        const drive = home.drive;

        const boardPath = await drive.create(aliceMountId, aliceRootId, 'versions-yjs-surgery', 'vector', home.user);

        const collab = await drive.getCollabDocument(aliceMountId, boardPath.id);
        collab.doc.getMap('meta').set('marker', 'V1');

        const savedV1 = await drive.saveVersion(aliceMountId, boardPath.id);
        const dataDbBefore = await drive.getChildByName(aliceMountId, boardPath.id, 'data.db');

        collab.doc.getMap('meta').set('marker', 'V2');
        expect(collab.doc.getMap('meta').get('marker')).toBe('V2');

        await drive.restoreContainer(aliceMountId, boardPath.id, savedV1.name, home.user);

        // Same live Y.Doc instance, now with V1's content — no eviction.
        expect(collab.doc.getMap('meta').get('marker')).toBe('V1');

        // data.db row identity preserved (no file swap).
        const dataDbAfter = await drive.getChildByName(aliceMountId, boardPath.id, 'data.db');
        expect(dataDbAfter?.id).toBe(dataDbBefore?.id);
    });

    test('eigendoc: restore from a corrupt snapshot fails 422 and leaves the live doc untouched', async () => {
        // Seam F (PROPOSAL_DATA_INTEGRITY; collab/Yjs audit #6): materializeYjsState
        // skips unreadable blobs, so a restore from a corrupt version file used to
        // "succeed" into a half-empty doc. The restore path must fail loud instead:
        // a clean 422 before any state touches the live Y.Doc.
        const { getHome } = await import('../../lib/home');
        const home = await getHome(ctx.alice.user.id);
        const drive = home.drive;

        const boardPath = await drive.create(aliceMountId, aliceRootId, 'versions-corrupt-blob', 'vector', home.user);
        const collab = await drive.getCollabDocument(aliceMountId, boardPath.id);
        collab.doc.getMap('meta').set('marker', 'V1');
        const saved = await drive.saveVersion(aliceMountId, boardPath.id);
        collab.doc.getMap('meta').set('marker', 'V2');

        // Corrupt every Yjs blob inside the saved version file on storage.
        const mount = (drive as unknown as { getMount(id: string): Mount }).getMount(aliceMountId);
        const versionsFolder = await mount.getChildByName(boardPath.id, 'versions');
        const versionFile = await mount.getChildByName(versionsFolder!.id, saved.name);
        const versionLocalPath = join(mount.dataDir, await mount.getStorageKey(versionFile!.id));
        const rawDb = new Database(versionLocalPath);
        try {
            rawDb.run(`UPDATE doc_updates SET updateData = X'DEADBEEF'`);
            rawDb.run(`UPDATE doc_snapshots SET stateData = X'DEADBEEF'`);
        } finally {
            rawDb.close();
        }

        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${boardPath.id}/versions/${encodeURIComponent(saved.name)}/restore`,
            { method: 'POST' },
        );
        expect(res.status).toBe(422);

        // The live doc must be untouched — not half-emptied by a "successful" restore.
        expect(collab.doc.getMap('meta').get('marker')).toBe('V2');
    });

    test('eigendoc: concurrent restores of the same snapshot do not share a temp file', async () => {
        // P3-1 of the collab/Yjs audit: restore used to key its temp download by the
        // snapshot's path id, so two concurrent restores of the same snapshot shared one
        // temp file — the first's cleanup deleted it under the second's read, which then
        // materialised an empty db and failed with "no such table". Unique per-invocation
        // temp ids make concurrent restores independent: both must succeed. One round
        // only: each restore's pre-restore snapshot prunes the same-hour target (the
        // documented retention behavior), so the saved name doesn't survive a second one.
        const { getHome } = await import('../../lib/home');
        const home = await getHome(ctx.alice.user.id);
        const drive = home.drive;

        const boardPath = await drive.create(
            aliceMountId,
            aliceRootId,
            'versions-concurrent-restore',
            'vector',
            home.user,
        );
        // Hold the doc open for the whole test so restores never open/close it themselves.
        const collab = await drive.getCollabDocument(aliceMountId, boardPath.id);
        collab.doc.getMap('meta').set('marker', 'V1');
        const saved = await drive.saveVersion(aliceMountId, boardPath.id);

        collab.doc.getMap('meta').set('marker', 'V2');
        const results = await Promise.allSettled([
            drive.restoreContainer(aliceMountId, boardPath.id, saved.name, home.user),
            drive.restoreContainer(aliceMountId, boardPath.id, saved.name, home.user),
        ]);
        expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
        expect(collab.doc.getMap('meta').get('marker')).toBe('V1');
    });

    test('eigendoc: restore from the file list does not leak an open collab doc', async () => {
        // Restoring from the drive file list (editor closed) opens the
        // CollabDocument singleton purely to run the surgery. With no subscriber,
        // nothing calls unsubscribe → closeCollabDocument, so the doc + its
        // data.db would leak in Drive.documents until the Home is destructed.
        // restoreYjsContainer must close the doc it opened.
        const { getHome } = await import('../../lib/home');
        const drive = (await getHome(ctx.alice.user.id)).drive;

        // Create + save through the HTTP surface so no CollabDocument is opened
        // in-process before the restore — restore is the first (and only) opener.
        const token = ctx.alice.user.sessionToken;
        const ownerId = ctx.alice.user.id;
        const sheets = await drivePost<DrivePath>(token, ownerId, aliceMountId, `folder/${aliceRootId}/create/sheets`, {
            fileName: 'versions-no-leak',
        });
        const saved = await saveVersion(token, ownerId, aliceMountId, sheets.id);

        expect(drive.hasCollabDocument(aliceMountId, sheets.id)).toBe(false);

        await restoreVersion(token, ownerId, aliceMountId, sheets.id, saved.name);

        expect(drive.hasCollabDocument(aliceMountId, sheets.id)).toBe(false);
    });

    test('eigendoc: doc (Tiptap XmlFragment) restore applies to the live Y.Doc', async () => {
        // The headline "docs no longer reload" path: a doc restores by replaying
        // the snapshot into the live Y.Doc's XmlFragment root, not a data.db swap.
        // Sheets (Y.Map) is covered above; this exercises the XmlFragment root —
        // the type the pre-surgery restore couldn't handle — end to end.
        const { getHome } = await import('../../lib/home');
        const home = await getHome(ctx.alice.user.id);
        const drive = home.drive;

        const docPath = await drive.create(aliceMountId, aliceRootId, 'versions-doc-surgery', 'doc', home.user);
        const collab = await drive.getCollabDocument(aliceMountId, docPath.id);

        const fragment = () => collab.doc.getXmlFragment('default');
        const paragraph = (text: string) => {
            const p = new Y.XmlElement('paragraph');
            p.insert(0, [new Y.XmlText(text)]);
            return p;
        };

        fragment().insert(0, [paragraph('V1')]);
        const savedV1 = await drive.saveVersion(aliceMountId, docPath.id);

        fragment().insert(fragment().length, [paragraph('V2')]);
        expect(fragment().toString()).toContain('V2');

        await drive.restoreContainer(aliceMountId, docPath.id, savedV1.name, home.user);

        // Same live Y.Doc instance, back to V1's XML, V2 gone — no reload.
        const restored = fragment().toString();
        expect(restored).toContain('V1');
        expect(restored).not.toContain('V2');
    });

    test('doc: a document whose data.db file is gone answers 410 and a restore brings the version back', async () => {
        const token = ctx.alice.user.sessionToken;
        const ownerId = ctx.alice.user.id;
        const { getHome } = await import('../../lib/home');
        const home = await getHome(ownerId);
        const drive = home.drive;

        const docPath = await drive.create(aliceMountId, aliceRootId, 'versions-gone', 'doc', home.user);
        const collab = await drive.getCollabDocument(aliceMountId, docPath.id);
        collab.doc.getMap('probe').set('kept', 'v1');
        const saved = await saveVersion(token, ownerId, aliceMountId, docPath.id);
        await drive.closeCollabDocument(aliceMountId, docPath.id);

        const { mount } = await drive.resolveFile(aliceMountId, docPath.id);
        const dataDb = await mount.getChildByName(docPath.id, 'data.db');
        // The reindex saveVersion kicked can capture after the close and leave data.db cached, and a
        // cached db reopens without looking at storage.
        await mount.reindexQueue?.drain();
        await mount.closeDatabase(dataDb!.id);
        await mount.storage.delete(await mount.getStorageKey(dataDb!.id));
        expect(await rejectionOf(drive.getCollabDocument(aliceMountId, docPath.id))).toMatchObject({ status: 410 });

        await restoreVersion(token, ownerId, aliceMountId, docPath.id, saved.name);
        const reopened = await drive.getCollabDocument(aliceMountId, docPath.id);
        expect(reopened.doc.getMap('probe').get('kept')).toBe('v1');
        await drive.closeCollabDocument(aliceMountId, docPath.id);
    });

    test('chat: restore survives the close-time snapshot fire during evict', async () => {
        // Regression: a chat restore overwrites data.db's bytes from the snapshot.
        // replaceContainerDataDb closes the live db with skipFinalSnapshot — without
        // it ManagedDatabase.close would take a close-time snapshot during eviction
        // which, sharing replaceContainerDataDb's container lock, would deadlock.
        //
        // The close-time snapshot only fires when there are unsnapshotted writes, so
        // the trailing chatPost provides them; save + save puts the target in the same
        // hourly slot as a newer snapshot, so retention would prune it if that
        // eviction snapshot reached the prune step.
        const token = ctx.alice.user.sessionToken;
        const ownerId = ctx.alice.user.id;

        const chat = await drivePost<DrivePath>(token, ownerId, aliceMountId, `folder/${aliceRootId}/create/chat`, {
            fileName: 'versions-restore-evict-race',
        });

        await chatPost(token, ownerId, aliceMountId, `${chat.id}/messages`, { content: 'v1' });
        const target = await saveVersion(token, ownerId, aliceMountId, chat.id);
        await chatPost(token, ownerId, aliceMountId, `${chat.id}/messages`, { content: 'v2' });
        await saveVersion(token, ownerId, aliceMountId, chat.id);
        await chatPost(token, ownerId, aliceMountId, `${chat.id}/messages`, { content: 'v3' });

        await restoreVersion(token, ownerId, aliceMountId, chat.id, target.name);

        // Container must still hold a data.db row and the restored content.
        const contents = await driveGet<DrivePath[]>(token, ownerId, aliceMountId, `folder/${chat.id}`);
        expect(contents.filter((c) => c.name === 'data.db')).toHaveLength(1);
        const messages = await chatGet<{ content: string }[]>(token, ownerId, aliceMountId, `${chat.id}/messages`);
        expect(messages.map((m) => m.content)).toEqual(['v1']);
    });

    test('versions list is empty for a brand-new container with no save', async () => {
        const token = ctx.alice.user.sessionToken;
        const ownerId = ctx.alice.user.id;

        const doc = await drivePost<DrivePath>(token, ownerId, aliceMountId, `folder/${aliceRootId}/create/doc`, {
            fileName: 'versions-empty',
        });

        expect(await listVersions(token, ownerId, aliceMountId, doc.id)).toEqual([]);
    });

    test('unauthorized cross-owner save is denied', async () => {
        const aliceToken = ctx.alice.user.sessionToken;
        const bobToken = ctx.bob.user.sessionToken;
        const aliceId = ctx.alice.user.id;

        const chat = await drivePost<DrivePath>(
            aliceToken,
            aliceId,
            aliceMountId,
            `folder/${aliceRootId}/create/chat`,
            { fileName: 'versions-acl' },
        );

        // Bob has no permission to alice's chat.
        const res = await authedRequest(bobToken, `/drive/${aliceId}/${aliceMountId}/file/${chat.id}/versions/save`, {
            method: 'POST',
        });
        expect(res.status).toBe(403);
    });

    test('restore rejects a malformed snapshot name', async () => {
        const token = ctx.alice.user.sessionToken;
        const ownerId = ctx.alice.user.id;
        const doc = await drivePost<DrivePath>(token, ownerId, aliceMountId, `folder/${aliceRootId}/create/doc`, {
            fileName: 'versions-badname',
        });
        // Not a snapshot filename → rejected by the route's param schema, not a deep 404.
        const res = await authedRequest(
            token,
            `/drive/${ownerId}/${aliceMountId}/file/${doc.id}/versions/not-a-snapshot/restore`,
            { method: 'POST' },
        );
        expect(res.status).toBe(422);
    });
});
