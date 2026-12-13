import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COLLAB_SYNC_MESSAGE } from '@workspace/lib/constants/collab';
import { teamOwnerId } from '@workspace/lib/types';
import type { BackupEntry, BackupManifest } from '@workspace/lib/types/backup';
import type { CalendarItem } from '@workspace/lib/types/calendar';
import type { DrivePath } from '@workspace/lib/types/drive';
import { parseBackupArtifactName } from '@workspace/lib/validation';
import { inArray } from 'drizzle-orm';
import type { ServerWebSocket } from 'elysia/ws/bun';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { twoFactor as twoFactorScheme } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { treeBytes } from '../../lib/backup/file-tree';
import { buildHomeFolderName, freeArtifactName } from '../../lib/backup/paths';
import { snapshotHome } from '../../lib/backup/snapshot-home';
import { COLLAB_DB_CONFIG } from '../../lib/collab/db-config';
import { docUpdates } from '../../lib/collab/schema';
import { getAvatarsDir } from '../../lib/config/paths';
import { getDomain, getPublicConfig } from '../../lib/config/server-config';
import { avatarNameOf } from '../../lib/contacts/card-store';
import { getHome } from '../../lib/home/get-home';
import { createMountConfig } from '../../lib/mount';
import { saveThumbnail } from '../../lib/shared/thumbnails';
import type { TestContext, TestUser } from '../setup';
import {
    addMember,
    addTeamMount,
    assertJson,
    authedRequest,
    createTeam,
    createTestUser,
    driveGetList,
    drivePost,
    driveTrash,
    driveUpload,
    eventually,
    findOrFail,
    getTestContext,
    present,
    TEST_DATA_DIR,
    TEST_PNG_BYTES,
} from '../setup';

const LOCAL_MOUNT_ID = 'backup-local';
const PROBE_TEXT = 'backup-probe';
// A share to an address with no account is what writes a share_registry row (acl-propagation.ts).
const SHARE_TARGET = 'outsider@external.test';
// Names this run's fixture alone, so a rerun in the same process meets none of an earlier run's files.
const RUN = crypto.randomUUID().slice(0, 8);
// A user's own SQLite upload, in WAL mode — the file the archive must never rewrite.
const USER_DB_NAME = `user-upload-${RUN}.db`;
// Every run's upload, since alice's home keeps an earlier run's.
const isUserUpload = (path: string) => /\/user-upload-[^/]+\.db$/.test(path);
const DOC_NAME = `Backup Doc ${RUN}`;
// A thumbnail whose paths row is gone: nothing would ever serve it again, so it stays out.
const ORPHAN_THUMB_ID = 'backup-orphan-thumb';
// A folder named like one of the skipped ones but somewhere else in the home. The skips are paths.
const LOOKALIKE_DIR = 'eigen.calendar/mounts';
const LOOKALIKE_TEXT = 'not the drive mounts';
// A standard mailbox nothing is ever delivered to: its `new/` is empty, and MaildirStore.watch
// needs it on disk after a restore.
const EMPTY_MAILBOX_DIR = 'eigen.mail/Maildir/.Archive/new';

async function listArchiveFiles(root: string): Promise<string[]> {
    const found: string[] = [];
    for await (const file of new Bun.Glob('**/*').scan({ cwd: root, onlyFiles: true, dot: true })) {
        found.push(file.replaceAll('\\', '/'));
    }
    return found.sort();
}

async function sha256Of(filePath: string): Promise<string> {
    const hasher = new Bun.CryptoHasher('sha256');
    hasher.update(new Uint8Array(await Bun.file(filePath).arrayBuffer()));
    return hasher.digest('hex');
}

// A browser tab's socket, as handleMessage takes it. A close the document makes would show in its readyState.
function editorSocket(): ServerWebSocket<unknown> {
    const socket: { readyState: number; send(): void; close(): void } = {
        readyState: WebSocket.OPEN,
        send() {},
        close() {
            socket.readyState = WebSocket.CLOSED;
        },
    };
    return socket as unknown as ServerWebSocket<unknown>;
}

function syncUpdateMessage(doc: Y.Doc): Uint8Array {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, COLLAB_SYNC_MESSAGE);
    syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(doc));
    return encoding.toUint8Array(encoder);
}

describe('Backup snapshotHome', () => {
    let ctx: TestContext;
    let folder: string;
    let manifest: BackupManifest;
    let files: string[];
    let defaultMountId: string;
    let docId: string;
    let liveUpdateCount: number;
    let apiKeyId: string;
    let twoFactorId: string;
    let userDbBytes: ArrayBuffer;
    let keptFileId: string;
    let avatarName: string;
    let avatarPath: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        const alice = ctx.alice.user;
        const home = await getHome(alice.id);

        const mounts = await assertJson<{ id: string }[]>(
            await authedRequest(alice.sessionToken, `/drive/${alice.id}/mounts`),
        );
        defaultMountId = mounts[0].id;

        // A second mount on the other local backend, so the walk is exercised on both key shapes.
        const settings = await home.settings.set({
            mounts: { [LOCAL_MOUNT_ID]: { storageType: 'local', maxSizeMB: 100, enabled: true, name: 'Backup Local' } },
        });
        await home.drive.addMount(
            createMountConfig(LOCAL_MOUNT_ID, present(settings.mounts?.[LOCAL_MOUNT_ID], 'the local mount')),
        );

        const root = await assertJson<DrivePath>(
            await authedRequest(alice.sessionToken, `/drive/${alice.id}/${defaultMountId}/root`),
        );
        const localRoot = await assertJson<DrivePath>(
            await authedRequest(alice.sessionToken, `/drive/${alice.id}/${LOCAL_MOUNT_ID}/root`),
        );

        // Containers: a doc edited over a live collab connection, a sheet, a chat.
        const doc = await drivePost(alice.sessionToken, alice.id, defaultMountId, `folder/${root.id}/create/doc`, {
            fileName: DOC_NAME,
        });
        docId = doc.id;
        await drivePost(alice.sessionToken, alice.id, defaultMountId, `folder/${root.id}/create/sheets`, {
            fileName: `Backup Sheet ${RUN}`,
        });
        await drivePost(alice.sessionToken, alice.id, defaultMountId, `folder/${root.id}/create/chat`, {
            fileName: `Backup Chat ${RUN}`,
        });

        const collab = await home.drive.getCollabDocument(defaultMountId, docId);
        const edit = new Y.Doc();
        edit.getText('probe').insert(0, PROBE_TEXT);
        await collab.handleMessage(editorSocket(), syncUpdateMessage(edit), async () => true);

        liveUpdateCount = await home.drive.withDatabase(
            defaultMountId,
            COLLAB_DB_CONFIG,
            collab.dataDbPathId,
            async (liveDb) => liveDb.db.select().from(docUpdates).all().length,
        );

        // Two version snapshots of the doc container.
        for (const _ of [0, 1]) {
            const res = await authedRequest(
                alice.sessionToken,
                `/drive/${alice.id}/${defaultMountId}/file/${docId}/versions/save`,
                { method: 'POST' },
            );
            expect(res.status).toBe(200);
        }

        // A plain file on each mount; the one on the default mount goes to trash.
        const trashed = await driveUpload(
            alice.sessionToken,
            alice.id,
            defaultMountId,
            root.id,
            new File([TEST_PNG_BYTES], `trashed-${RUN}.png`, { type: 'image/png' }),
        );
        await driveTrash(alice.sessionToken, alice.id, defaultMountId, [trashed.id]);
        const kept = await driveUpload<DrivePath>(
            alice.sessionToken,
            alice.id,
            LOCAL_MOUNT_ID,
            localRoot.id,
            new File([TEST_PNG_BYTES], `kept-${RUN}.png`, { type: 'image/png' }),
        );
        keptFileId = kept.id;
        // The upload route generates the thumbnail in the background; written here so the snapshot
        // below finds one whatever the timing, exactly as saveThumbnail leaves it.
        const localMount = findOrFail(home.drive.getMounts(), (m) => m.id === LOCAL_MOUNT_ID);
        const thumbnail = await saveThumbnail(
            localMount.thumbsDir,
            kept.id,
            Buffer.from(TEST_PNG_BYTES),
            'image/png',
            `kept-${RUN}.png`,
            localMount.downloads.signal,
        );
        expect(thumbnail?.fileName).toBe(`${kept.id}.webp`);
        await Bun.write(join(localMount.thumbsDir, `${ORPHAN_THUMB_ID}.webp`), TEST_PNG_BYTES);

        // A share, so share_registry has a row from alice.
        const shared = await driveUpload(
            alice.sessionToken,
            alice.id,
            defaultMountId,
            root.id,
            new File([TEST_PNG_BYTES], `shared-${RUN}.png`, { type: 'image/png' }),
        );
        const aclRes = await authedRequest(
            alice.sessionToken,
            `/drive/${alice.id}/${defaultMountId}/path/${shared.id}/acl`,
            {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ add: [{ id: SHARE_TARGET, read: true, write: false }] }),
            },
        );
        expect(aclRes.status).toBe(200);

        // Mail in Maildir; the inbox sync also persists a mail:new notification.
        for (const subject of ['Backup One', 'Backup Two']) {
            const eml = [`From: sender@external.com`, `To: ${alice.email}`, `Subject: ${subject}`, '', 'body'].join(
                '\r\n',
            );
            const res = await ctx.app.handle(
                new Request(`http://localhost/mail/deliver/${alice.email}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'message/rfc822' },
                    body: eml,
                }),
            );
            expect(res.status).toBe(200);
        }
        await authedRequest(alice.sessionToken, `/mail/${alice.id}/mailbox/inbox`);

        // A contact card and a calendar event.
        const card = await authedRequest(alice.sessionToken, `/contacts/${alice.id}/contacts`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                firstName: 'Backup',
                lastName: `Contact ${RUN}`,
                email: ['backup@test.eigen.is'],
                phone: [],
            }),
        });
        expect(card.status).toBe(200);
        // A second card with a photo: its derived webp is the one thing contacts still keeps as a file.
        // Transparent on purpose — the served webp keeps the alpha, which is what makes it more than a cache.
        const sharp = (await import('sharp')).default;
        const alphaPng = await sharp({
            create: { width: 8, height: 8, channels: 4, background: { r: 10, g: 120, b: 200, alpha: 0.5 } },
        })
            .png()
            .toBuffer();
        const staged = await home.contacts.uploadAvatar(
            new File([new Uint8Array(alphaPng)], 'avatar.png', { type: 'image/png' }),
        );
        const photoContactId = await home.contacts.addContact({
            firstName: 'Photo',
            lastName: 'Contact',
            email: ['photo@test.eigen.is'],
            phone: [],
            avatar: staged,
        });
        const photoContact = await home.contacts.getContactById(photoContactId);
        avatarName = avatarNameOf(photoContact?.avatar ?? '');
        expect(avatarName).toEndWith('.webp');
        avatarPath = join(home.homeDir, 'eigen.contacts', 'avatars', avatarName);
        const calendars = await assertJson<CalendarItem[]>(
            await authedRequest(alice.sessionToken, `/calendar/${alice.id}/calendars`),
        );
        const calendarId = findOrFail(calendars, (c) => c.isDefault).id;
        const event = await authedRequest(alice.sessionToken, `/calendar/${alice.id}/calendars/${calendarId}/events`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: 'Backup Event',
                startTime: new Date('2026-09-10T10:00:00Z').toISOString(),
                endTime: new Date('2026-09-10T11:00:00Z').toISOString(),
                allDay: false,
            }),
        });
        expect(event.status).toBe(200);

        // A user's own database in drive. Journal mode and all, it must come out of the archive
        // byte-identical — the normalization only ever touches container-owned databases.
        const seedPath = join(mkdtempSync(join(TEST_DATA_DIR, 'user-db-')), USER_DB_NAME);
        const seedDb = new Database(seedPath, { create: true });
        seedDb.run('PRAGMA journal_mode = WAL;');
        seedDb.run('CREATE TABLE notes (body TEXT)');
        seedDb.run("INSERT INTO notes VALUES ('mine')");
        seedDb.run('PRAGMA wal_checkpoint(TRUNCATE);');
        seedDb.close(true);
        userDbBytes = await Bun.file(seedPath).arrayBuffer();
        await driveUpload(
            alice.sessionToken,
            alice.id,
            LOCAL_MOUNT_ID,
            localRoot.id,
            new File([userDbBytes], USER_DB_NAME, { type: 'application/x-sqlite3' }),
        );

        await Bun.write(join(getAvatarsDir(), `${alice.id}.webp`), TEST_PNG_BYTES);
        await Bun.write(join(home.homeDir, LOOKALIKE_DIR, 'note.txt'), LOOKALIKE_TEXT);

        // One row of every auth table the archive carries, for alice and for bob, so the queries are
        // pinned to their user. An app password goes through the real endpoint; a two_factor row is
        // inserted directly, because really enabling 2FA would gate every other test's sign-in.
        const cookie = (token: string) => ({ cookie: `better-auth.session_token=${token}` });
        apiKeyId = present(
            await auth.api.createApiKey({
                body: { name: 'backup-app-password' },
                headers: cookie(alice.sessionToken),
            }),
            'the app password',
        ).id;
        await auth.api.createApiKey({
            body: { name: 'backup-bob-password' },
            headers: cookie(ctx.bob.user.sessionToken),
        });
        twoFactorId = `backup-2fa-${Date.now()}`;
        getAuthDrizzleDb()
            .insert(twoFactorScheme)
            .values([
                { id: twoFactorId, secret: 'seeded', backupCodes: 'seeded', userId: alice.id },
                { id: `${twoFactorId}-bob`, secret: 'seeded', backupCodes: 'seeded', userId: ctx.bob.user.id },
            ])
            .run();
        const authTeamId = await createTeam(ctx, getPublicConfig().orgId, `Backup Auth Team ${Date.now()}`);
        await addMember(ctx, authTeamId, alice.id);
        await addMember(ctx, authTeamId, ctx.bob.user.id);

        const target = mkdtempSync(join(TEST_DATA_DIR, 'backup-'));
        manifest = await snapshotHome(home, target);
        folder = join(target, buildHomeFolderName(alice.id));
        files = await listArchiveFiles(folder);
    });

    // The planted avatar is the one byte this file writes outside its own temp dirs — the server-wide
    // avatars folder is shared, and a later file asking for alice's public avatar would be served it.
    // The 2FA rows go too: alice's home outlives this file in a rerun, and they would gate no sign-in but this one.
    afterAll(() => {
        rmSync(join(getAvatarsDir(), `${ctx.alice.user.id}.webp`), { force: true });
        getAuthDrizzleDb()
            .delete(twoFactorScheme)
            .where(inArray(twoFactorScheme.id, [twoFactorId, `${twoFactorId}-bob`]))
            .run();
    });

    test('writes the folder layout from the spec', () => {
        expect(existsSync(folder)).toBe(true);
        expect(files).toContain('manifest.json');
        expect(files).toContain('auth.json');
        expect(files).toContain('shares.json');
        expect(files).toContain(`avatar/${ctx.alice.user.id}.webp`);
        expect(files).toContain('home/settings.json');
        expect(files).toContain('home/mounts/shared.db');
        expect(files).toContain(`home/mounts/${defaultMountId}/metadata.db`);
        expect(files).toContain(`home/mounts/${LOCAL_MOUNT_ID}/metadata.db`);
        expect(files).toContain('home/eigen.mail/mail.db');
        expect(files).toContain('home/eigen.contacts/contacts.db');
        expect(files).toContain('home/eigen.calendar/calendar.db');
        expect(files).toContain('home/eigen.notifications/notifications.db');
        expect(files.filter((f) => f.startsWith('home/eigen.mail/Maildir/')).length).toBeGreaterThanOrEqual(2);
    });

    test('the archived contacts.db carries the card bytes, not just the projection', () => {
        // The vCard bytes are the truth, and they live in the database: an archive that carried only the
        // projected columns would restore a book that serves no card.
        const db = new Database(join(folder, 'home/eigen.contacts/contacts.db'), { readonly: true });
        try {
            const cards = db
                .query<{ vcard: Uint8Array }, []>('SELECT vcard FROM contacts')
                .all()
                .map((row) => new TextDecoder().decode(row.vcard));
            expect(cards.filter((card) => card.includes(`FN:Backup Contact ${RUN}`))).toHaveLength(1);
            expect(cards.filter((card) => !card.startsWith('BEGIN:VCARD'))).toEqual([]);
        } finally {
            db.close();
        }
    });

    test('the derived contact photo rides along, byte for byte', async () => {
        // The cache is derived at the write alone, from the pristine upload — nothing re-derives it on a
        // read, and the card's Apple-safe PHOTO is a lesser image — so the archive carries it verbatim.
        const entry = `home/eigen.contacts/avatars/${avatarName}`;
        expect(files).toContain(entry);
        const archived = new Uint8Array(await Bun.file(join(folder, entry)).arrayBuffer());
        expect(archived).toEqual(new Uint8Array(await Bun.file(avatarPath).arrayBuffer()));
        const sharp = (await import('sharp')).default;
        const meta = await sharp(Buffer.from(archived)).metadata();
        expect(meta.format).toBe('webp');
        expect(meta.hasAlpha).toBe(true);
    });

    test('manifest describes the home', () => {
        const config = getPublicConfig();
        expect(manifest.formatVersion).toBe(1);
        expect(manifest.kind).toBe('user');
        expect(manifest.ownerId).toBe(ctx.alice.user.id);
        expect(manifest.email).toBe(ctx.alice.user.email);
        expect(manifest.name).toBe(ctx.alice.user.name);
        expect(manifest.appVersion).toBe(config.version);
        expect(manifest.server).toEqual({ domain: getDomain(), orgId: config.orgId });
        expect(new Date(manifest.createdAt).toISOString()).toBe(manifest.createdAt);
        expect(manifest.mounts.map((m) => m.id)).toEqual(expect.arrayContaining([LOCAL_MOUNT_ID, defaultMountId]));
        expect(findOrFail(manifest.mounts, (m) => m.id === LOCAL_MOUNT_ID).storageType).toBe('local');
    });

    test('entries cover every file except the manifest, with matching size and sha256', async () => {
        const expected = files.filter((f) => f !== 'manifest.json');
        expect(manifest.entries.map((e) => e.path).sort()).toEqual(expected);

        for (const entry of manifest.entries) {
            const abs = join(folder, entry.path);
            expect(Bun.file(abs).size).toBe(entry.bytes);
            expect(await sha256Of(abs)).toBe(entry.sha256);
        }
    });

    test('counts add up, and count Eigen databases only', () => {
        // A user's own upload called `user-upload.db` is a file: verify never opens it, and the
        // manifest must not call it a database either.
        const dbEntries = manifest.entries.filter((e: BackupEntry) => e.path.endsWith('.db') && !isUserUpload(e.path));
        expect(manifest.entries.some((e) => e.path.endsWith(`/${USER_DB_NAME}`))).toBe(true);
        expect(manifest.counts.databases).toBe(dbEntries.length);
        expect(manifest.counts.files).toBe(manifest.entries.length - dbEntries.length);
        expect(manifest.counts.bytes).toBe(manifest.entries.reduce((sum, e) => sum + e.bytes, 0));
    });

    test('every copied database passes quick_check', () => {
        // Eigen's own databases. A user's SQLite upload is copied verbatim, so its journal mode is
        // whatever they uploaded and a read-only open of it may refuse — see the round-trip test.
        const dbs = files.filter((f) => f.endsWith('.db') && !isUserUpload(f));
        expect(dbs.length).toBeGreaterThan(4);
        for (const rel of dbs) {
            let db: Database;
            try {
                db = new Database(join(folder, rel), { readonly: true });
            } catch (e) {
                throw new Error(`open ${rel}: ${e}`);
            }
            try {
                const row = db.query<{ quick_check: string }, []>('PRAGMA quick_check').get();
                expect(`${rel}: ${row?.quick_check}`).toBe(`${rel}: ok`);
            } finally {
                db.close();
            }
        }
    });

    test('the live collab edit is in the copied data.db', () => {
        const dataDb = findOrFail(
            files,
            (f) => f.startsWith(`home/mounts/${defaultMountId}/data/${DOC_NAME}.eigendoc/`) && f.endsWith('data.db'),
        );
        const db = new Database(join(folder, dataDb), { readonly: true });
        try {
            const rows = db.query<{ updateData: Uint8Array }, []>('SELECT updateData FROM doc_updates').all();
            expect(rows.length).toBeGreaterThanOrEqual(liveUpdateCount);
            const replay = new Y.Doc();
            for (const row of rows) Y.applyUpdate(replay, new Uint8Array(row.updateData));
            expect(replay.getText('probe').toString()).toContain(PROBE_TEXT);
        } finally {
            db.close();
        }
    });

    test('version history and trash are included, caches are not', () => {
        // Scoped to the seeded doc: the suite shares one home, so other files leave versions too.
        const versions = files.filter((f) => f.includes(`/${DOC_NAME}.eigendoc/versions/`));
        expect(versions.length).toBe(2);
        expect(files.some((f) => f.includes('/data/.trash/'))).toBe(true);
        // The mount cache dirs and the Maildir spool, by path — a user folder may legitimately be
        // called `tmp`. `thumbs/` is not a cache: nothing regenerates a thumbnail (see below).
        expect(files.filter((f) => /^home\/mounts\/[^/]+\/(tmp|staging)\//.test(f))).toEqual([]);
        expect(files.filter((f) => f.startsWith('home/eigen.mail/Maildir') && f.includes('/tmp/'))).toEqual([]);
    });

    test('thumbnails ride along, orphans do not', () => {
        // A thumbnail is written once at upload and never regenerated, so an archive without them
        // loses every thumbnail the home had. Keyed by path id, which a restore preserves.
        const thumbEntry = `home/mounts/${LOCAL_MOUNT_ID}/thumbs/${keptFileId}.webp`;
        expect(files).toContain(thumbEntry);
        expect(manifest.entries.map((e) => e.path)).toContain(thumbEntry);
        // A thumbnail whose row is gone is one no mount would ever serve again.
        expect(files.some((f) => f.includes(`/thumbs/${ORPHAN_THUMB_ID}.webp`))).toBe(false);
    });

    test('a home file the archive skips by name is kept when it is somebody else', async () => {
        // The skips are paths, not names: `mounts` and a Maildir `tmp/` spool. A folder deeper in
        // the home that happens to share one of those names is a user's.
        expect(files).toContain(`home/${LOOKALIKE_DIR}/note.txt`);
        expect(await Bun.file(join(folder, 'home', LOOKALIKE_DIR, 'note.txt')).text()).toBe(LOOKALIKE_TEXT);
    });

    test('an empty home directory is materialized so the tar can carry it', () => {
        // A Maildir `new/` nobody has delivered to has no file to imply it, and a restored mailbox
        // without one gets no fs.watch — mail then stops syncing in silence.
        expect(existsSync(join(folder, 'home', EMPTY_MAILBOX_DIR))).toBe(true);
    });

    test('auth.json carries this user rows only', async () => {
        const rows: {
            user: { id: string }[];
            account: { userId: string }[];
            apikey: { id: string; referenceId: string }[];
            two_factor: { id: string; userId: string }[];
            member: { userId: string }[];
            team_member: { userId: string }[];
        } = await Bun.file(join(folder, 'auth.json')).json();
        expect(Object.keys(rows).sort()).toEqual(
            ['account', 'apikey', 'member', 'team_member', 'two_factor', 'user'].sort(),
        );
        const alice = ctx.alice.user;
        const bob = ctx.bob.user;

        expect(rows.user.map((r) => r.id)).toEqual([alice.id]);
        expect(rows.account.length).toBeGreaterThanOrEqual(1);
        expect(rows.account.every((r) => r.userId === alice.id)).toBe(true);

        expect(rows.apikey.map((r) => r.id)).toContain(apiKeyId);
        expect(rows.apikey.every((r) => r.referenceId === alice.id)).toBe(true);
        expect(rows.two_factor.map((r) => r.id)).toEqual([twoFactorId]);
        expect(rows.two_factor.every((r) => r.userId === alice.id)).toBe(true);

        expect(rows.member.length).toBeGreaterThanOrEqual(1);
        expect(rows.member.every((r) => r.userId === alice.id)).toBe(true);
        expect(rows.team_member.length).toBeGreaterThanOrEqual(1);
        expect(rows.team_member.every((r) => r.userId === alice.id)).toBe(true);

        // Bob has a row of his own in each of these tables; none of them may be here.
        expect(JSON.stringify(rows)).not.toContain(bob.id);
    });

    test('shares.json holds the seeded registry row', async () => {
        const shares: { fromUserId: string; targetIdentifier: string }[] = await Bun.file(
            join(folder, 'shares.json'),
        ).json();
        expect(shares.some((s) => s.targetIdentifier === SHARE_TARGET)).toBe(true);
        expect(shares.every((s) => s.fromUserId === ctx.alice.user.id)).toBe(true);
    });

    test("a user's own SQLite upload round-trips byte-identical", () => {
        const entry = findOrFail(manifest.entries, (e) => e.path.endsWith(`/${USER_DB_NAME}`));
        const hasher = new Bun.CryptoHasher('sha256');
        hasher.update(new Uint8Array(userDbBytes));
        expect(entry.bytes).toBe(userDbBytes.byteLength);
        expect(entry.sha256).toBe(hasher.digest('hex'));
    });

    test('the snapshot leaves the live drive intact', async () => {
        const contents = await driveGetList(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            defaultMountId,
            `folder/${(await assertJson<DrivePath>(await authedRequest(ctx.alice.user.sessionToken, `/drive/${ctx.alice.user.id}/${defaultMountId}/root`))).id}`,
        );
        expect(contents.some((c) => c.id === docId)).toBe(true);
    });
});

describe('Backup snapshotHome under contention', () => {
    let owner: TestUser;
    let home: Awaited<ReturnType<typeof getHome>>;
    let mountId: string;

    const UPDATE_COUNT = 10;

    beforeAll(async () => {
        await getTestContext();
        // A home of its own: each test here takes a full snapshot, and alice's home holds what every
        // earlier test file left in it — seconds per walk by the time CI reaches this file.
        owner = await createTestUser(
            `backup-contention-${crypto.randomUUID()}@test.eigen.is`,
            'testpassword123',
            'Backup Contention',
        );
        home = await getHome(owner.id);
        const mounts = await assertJson<{ id: string }[]>(
            await authedRequest(owner.sessionToken, `/drive/${owner.id}/mounts`),
        );
        mountId = mounts[0].id;
    });

    // The regression: falling back to a raw read of an open container's main file drops every commit
    // still sitting in the WAL, and the journal-mode reset then makes that loss permanent.
    test('waits out a held container lock and keeps WAL-resident commits', async () => {
        const alice = owner;
        const root = await assertJson<DrivePath>(
            await authedRequest(alice.sessionToken, `/drive/${alice.id}/${mountId}/root`),
        );
        const docName = `Backup Race ${Date.now()}`;
        const doc = await drivePost(alice.sessionToken, alice.id, mountId, `folder/${root.id}/create/doc`, {
            fileName: docName,
        });

        // Written through the live handle and never checkpointed: only a VACUUM INTO of that handle
        // sees them, a copy of the main file does not.
        const collab = await home.drive.getCollabDocument(mountId, doc.id);
        const conn = editorSocket();
        for (let i = 0; i < UPDATE_COUNT; i++) {
            const edit = new Y.Doc();
            edit.getText(`probe-${i}`).insert(0, `${PROBE_TEXT}-${i}`);
            await collab.handleMessage(conn, syncUpdateMessage(edit), async () => true);
        }

        const mount = findOrFail(home.drive.getMounts(), (m) => m.id === mountId);
        let release!: () => void;
        const held = new Promise<void>((resolve) => {
            release = resolve;
        });
        const lockHolder = mount.withPathLock(doc.id, () => held);

        // The snapshot asks for the held lock; until it is let go, it has not settled.
        const lockCalls = spyOn(mount, 'withPathLock');
        const target = mkdtempSync(join(TEST_DATA_DIR, 'backup-race-'));
        let settled = false;
        const running = snapshotHome(home, target).then((m) => {
            settled = true;
            return m;
        });
        try {
            await eventually(
                async () => lockCalls.mock.calls.some(([pathId]) => pathId === doc.id) || undefined,
                'the snapshot to wait on the held container lock',
            );
        } finally {
            lockCalls.mockRestore();
        }
        expect(settled).toBe(false);
        release();
        const manifest = await running;
        await lockHolder;

        const folder = join(target, buildHomeFolderName(alice.id));
        const entry = findOrFail(
            manifest.entries,
            (e) => e.path === `home/mounts/${mountId}/data/${docName}.eigendoc/data.db`,
        );
        const db = new Database(join(folder, entry.path), { readonly: true });
        try {
            const rows = db.query<{ updateData: Uint8Array }, []>('SELECT updateData FROM doc_updates').all();
            const replay = new Y.Doc();
            for (const row of rows) Y.applyUpdate(replay, new Uint8Array(row.updateData));
            for (let i = 0; i < UPDATE_COUNT; i++) {
                expect(replay.getText(`probe-${i}`).toString()).toBe(`${PROBE_TEXT}-${i}`);
            }
        } finally {
            db.close();
        }
    });

    test('skips a container deleted between the tree read and its copy, and finishes the snapshot', async () => {
        const alice = owner;
        const root = await assertJson<DrivePath>(
            await authedRequest(alice.sessionToken, `/drive/${alice.id}/${mountId}/root`),
        );
        const docName = `Backup Deleted ${Date.now()}`;
        const doc = await drivePost(alice.sessionToken, alice.id, mountId, `folder/${root.id}/create/doc`, {
            fileName: docName,
        });

        const mount = findOrFail(home.drive.getMounts(), (m) => m.id === mountId);
        // The container goes when the backup first locks it, after the tree read.
        const withPathLock = mount.withPathLock.bind(mount);
        const spy = spyOn(mount, 'withPathLock').mockImplementation(async (pathId, fn) => {
            if (pathId === doc.id) await mount.deletePath(doc.id);
            return withPathLock(pathId, fn);
        });
        try {
            const manifest = await snapshotHome(home, mkdtempSync(join(TEST_DATA_DIR, 'backup-deleted-')));
            const prefix = `home/mounts/${mountId}/data/${docName}.eigendoc/`;
            expect(manifest.entries.some((e) => e.path.startsWith(prefix))).toBe(false);
        } finally {
            spy.mockRestore();
        }
    });

    test('tolerates a home file that vanishes between the listing and the read', async () => {
        // Stands in for a Maildir new/→cur/ move or a card rewrite landing mid-walk.
        const raceDir = join(home.homeDir, 'backup-vanish');
        mkdirSync(raceDir, { recursive: true });
        for (let i = 0; i < 20; i++) await Bun.write(join(raceDir, `vanish-${i}.txt`), `payload ${i}`);

        const target = mkdtempSync(join(TEST_DATA_DIR, 'backup-vanish-'));
        try {
            const manifest = await snapshotHome(home, target, {
                onProgress: (step) => {
                    if (step === 'home files') rmSync(raceDir, { recursive: true, force: true });
                },
            });
            const folder = join(target, buildHomeFolderName(owner.id));
            expect(manifest.entries.filter((e) => e.path.startsWith('home/backup-vanish/')).length).toBeLessThan(20);
            for (const entry of manifest.entries) expect(existsSync(join(folder, entry.path))).toBe(true);
        } finally {
            rmSync(raceDir, { recursive: true, force: true });
        }
    });
});

describe('Backup snapshotHome for a team', () => {
    let folder: string;
    let manifest: BackupManifest;
    let files: string[];

    beforeAll(async () => {
        const ctx = await getTestContext();
        const orgId = getPublicConfig().orgId;
        const teamId = await createTeam(ctx, orgId, `Backup Team ${Date.now()}`);
        await addTeamMount(ctx, teamId, 'Team Files');

        const home = await getHome(teamOwnerId(teamId));
        const target = mkdtempSync(join(TEST_DATA_DIR, 'backup-team-'));
        manifest = await snapshotHome(home, target);
        folder = join(target, buildHomeFolderName(teamOwnerId(teamId)));
        files = await listArchiveFiles(folder);
    });

    test('has no user-only surfaces', () => {
        expect(manifest.kind).toBe('team');
        expect(manifest.email).toBeUndefined();
        expect(files).toContain('manifest.json');
        expect(files).toContain('home/settings.json');
        expect(files).toContain('home/eigen.calendar/calendar.db');
        expect(files).not.toContain('auth.json');
        expect(files).not.toContain('shares.json');
        expect(files.some((f) => f.startsWith('avatar/'))).toBe(false);
        expect(files.some((f) => f.startsWith('home/eigen.mail/'))).toBe(false);
        expect(files.some((f) => f.startsWith('home/eigen.contacts/'))).toBe(false);
        expect(files.some((f) => f.startsWith('home/eigen.notifications/'))).toBe(false);
    });
});

describe('Backup artifact names', () => {
    test('round-trips a user and a team ownerId', () => {
        const at = new Date('2026-09-09T14:03:07Z');
        for (const ownerId of ['a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d', 'team_abc123']) {
            const name = freeArtifactName(ownerId, at);
            expect(name).toBe(`home-${ownerId}-20260909-140307.tar.zst`);
            expect(parseBackupArtifactName(name)).toEqual({ ownerId, at });
        }
    });

    test('rejects anything that is not an artifact name', () => {
        for (const bad of [
            'home-../../etc/passwd-20260909-140307.tar.zst',
            'home-abc-20260909-140307.tar',
            'home--20260909-140307.tar.zst',
            'nothome-abc-20260909-140307.tar.zst',
            'home-abc-2026099-140307.tar.zst',
            'home-abc-20261309-140307.tar.zst',
        ]) {
            expect(parseBackupArtifactName(bad)).toBeNull();
        }
    });
});

describe('Backup treeBytes', () => {
    test('counts the files of every folder, and a folder that is gone counts nothing', async () => {
        const root = mkdtempSync(join(TEST_DATA_DIR, 'tree-bytes-'));
        try {
            for (const dir of ['kept', 'kept/inner']) {
                mkdirSync(join(root, dir));
                writeFileSync(join(root, dir, 'file'), 'four');
            }
            expect(await treeBytes(root)).toBe(8);
            expect(await treeBytes(join(root, 'gone'))).toBe(0);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});
