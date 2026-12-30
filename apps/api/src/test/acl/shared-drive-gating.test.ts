import { beforeAll, describe, expect, test } from 'bun:test';
import { CHAT_ROOM_DB_CONFIG } from '../../lib/chat/db-config';
import { ApiError } from '../../lib/core';
import { SharedDrive } from '../../lib/drive/shared-drive';
import type { Home } from '../../lib/home';
import { getHome } from '../../lib/home';
import type { User } from '../../lib/user';
import { getUserById } from '../../lib/user';
import { refusal, statusOf } from '../rejection-test-helpers';
import type { TestContext } from '../setup';
import { driveGet, driveGetList, drivePost, drivePut, driveUpload, firstMountId, getTestContext } from '../setup';
import { findOrFail, present } from '../wait-test-helpers';

// Every SharedDrive prototype member must appear in the classification map below. The
// exhaustiveness test fails when a method ships unclassified, forcing every new Drive/
// SharedDrive method to make an explicit ACL decision here before it lands.
type Gate =
    | 'denies' // stranger gets ApiError 403 — the default for anything path/ACL-scoped
    | 'denies-each' // a bulk call: each refused id is a failure, and the call itself answers
    | 'denies-null' // ACL-checked inside, denies by returning null instead of throwing
    | 'denies-empty' // self-filtering: stranger gets an empty array, never a leak
    | 'returns-false' // permission predicate — the honest answer for a stranger IS false
    | 'ungated-by-design' // documented as safe without a gate; must not throw for a stranger
    | 'private-helper'; // TS-private (runtime-visible on the prototype), unreachable from routes

type Call = (sd: SharedDrive, caller: User) => Promise<unknown>;

// `reader` is what someone who may read the folder and not write it gets: the refusal, or nothing for an answer.
type Entry =
    | { gate: 'private-helper'; reason: string }
    | { gate: Exclude<Gate, 'private-helper'>; reason: string; reader?: string; call: Call };

const NO_READ = '403 No read permission';
const NO_WRITE = '403 No write permission';

// What a call answered: `allowed`, or how it said no.
async function answerOf(answer: Promise<unknown>): Promise<string> {
    try {
        const value = await answer;
        if (value === false || value === null) return `${value}`;
        if (typeof value !== 'object' || !('failed' in value) || !Array.isArray(value.failed)) return 'allowed';
        return value.failed.length > 0 ? `failed: ${value.failed[0].message}` : 'allowed';
    } catch (error) {
        if (error instanceof ApiError) return `${error.status} ${error.message}`;
        throw error;
    }
}

describe('SharedDrive gating enumeration', () => {
    let ctx: TestContext;
    let sd: SharedDrive; // alice's drive wrapped for charlie — a stranger with no ACL anywhere
    let bob: User; // may read the folder, and not write it
    let charlie: User;
    let home: Home;
    let mountId: string;
    const folderName = `Gating Probe ${crypto.randomUUID()}`;
    let folderId: string;
    let fileId: string;
    let docId: string;
    let chatId: string;
    let chatDbId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        mountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
        const token = ctx.alice.user.sessionToken;
        const aliceId = ctx.alice.user.id;
        const root = await driveGet(token, aliceId, mountId, 'root');
        const folder = await drivePost(token, aliceId, mountId, `folder/${root.id}`, {
            folderName,
        });
        folderId = folder.id;
        const file = await driveUpload(
            token,
            aliceId,
            mountId,
            folderId,
            new File(['secret'], 'secret.txt', { type: 'text/plain' }),
        );
        fileId = file.id;
        const doc = await drivePost(token, aliceId, mountId, `folder/${folderId}/create/doc`, {
            fileName: `Gating Doc ${crypto.randomUUID()}`,
        });
        docId = doc.id;
        const chat = await drivePost(token, aliceId, mountId, `folder/${folderId}/create/chat`, {
            fileName: 'Gating Chat',
        });
        chatId = chat.id;
        const chatParts = await driveGetList(token, aliceId, mountId, `folder/${chatId}`);
        chatDbId = findOrFail(chatParts, ({ name }) => name === 'data.db').id;

        await drivePut(token, aliceId, mountId, `path/${folderId}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: false }],
        });
        bob = present(await getUserById(ctx.bob.user.id), 'bob');
        charlie = present(await getUserById(ctx.charlie.user.id), 'charlie');
        home = await getHome(aliceId);
        sd = new SharedDrive(home, charlie);
    });

    const classification: Record<string, Entry> = {
        // TS-private helpers — on the prototype at runtime, not callable from routes.
        requireRead: { gate: 'private-helper', reason: 'the read gate itself' },
        requireWrite: { gate: 'private-helper', reason: 'the write gate itself' },
        requireDriveOwner: { gate: 'private-helper', reason: 'the drive-wide listing and trash gate' },
        requireMove: { gate: 'private-helper', reason: 'the write gates of a move, on the item, source and target' },
        isEffectiveOwner: { gate: 'private-helper', reason: 'team co-owner check feeding the gates' },
        sharingRestrictedFor: { gate: 'private-helper', reason: 'the sharingRestricted gate for ACL changes' },
        requireWriteByName: { gate: 'private-helper', reason: 'write held by name, for sharing and moving' },
        requireShare: { gate: 'private-helper', reason: 'the gate for ACL changes: write held by name' },
        requireCopy: {
            gate: 'private-helper',
            reason: 'the read gate of a copy, and the raw-database check it hands the copy for a reader not live',
        },

        // Drive-wide listings — gated on team membership of the owner; alice is a user, so 403.
        listMounts: { gate: 'denies', reason: 'team-membership gated', reader: NO_READ, call: (sd) => sd.listMounts() },
        getMimeTypeContents: {
            gate: 'denies',
            reason: 'team-membership gated',
            reader: NO_READ,
            call: (sd) => sd.getMimeTypeContents('application/eigendoc'),
        },
        getMountMimeTypeContents: {
            gate: 'denies',
            reason: 'team-membership gated',
            reader: NO_READ,
            call: (sd) => sd.getMountMimeTypeContents(mountId, 'application/eigendoc'),
        },

        // Permission predicates — asking IS the point; the stranger's answer is false.
        canRead: {
            gate: 'returns-false',
            reason: 'permission predicate',
            call: (sd, caller) => sd.canRead(mountId, fileId, caller),
        },
        canWrite: {
            gate: 'returns-false',
            reason: 'permission predicate',
            reader: 'false',
            call: (sd, caller) => sd.canWrite(mountId, fileId, caller),
        },
        readerAccess: {
            gate: 'returns-false',
            reason: 'permission predicate',
            call: async (sd, caller) => {
                const { canRead, canWrite, live } = await sd.readerAccess(mountId, fileId, caller);
                return canRead || canWrite || live;
            },
        },

        // Deny-by-shape rather than throw — routes treat the result as absent/filtered.
        getRootFolder: {
            gate: 'denies-null',
            reason: 'ACL-checked, denies by returning null',
            reader: 'null',
            call: (sd) => sd.getRootFolder(mountId),
        },
        breadCrumb: {
            gate: 'denies-empty',
            reason: 'returns only the readable suffix of the chain — [] for a stranger',
            call: (sd) => sd.breadCrumb(mountId, fileId),
        },

        // Ungated by design — must keep working after a share is revoked / are self-filtering.
        lockManager: {
            gate: 'ungated-by-design',
            reason: 'lock state is per-user; path ACL already checked in the WebDAV route',
            call: async (sd) => expect(sd.lockManager).toBe((await getHome(ctx.alice.user.id)).drive.lockManager),
        },
        holdHome: {
            gate: 'ungated-by-design',
            reason: 'lifecycle only, no data; getSharedDrive has already opened that Home',
            call: async (sd) => sd.holdHome()(),
        },
        withHomeHeld: {
            gate: 'ungated-by-design',
            reason: 'lifecycle only, no data; getSharedDrive has already opened that Home',
            call: (sd) => sd.withHomeHeld(async () => {}),
        },
        unwatchPath: {
            gate: 'ungated-by-design',
            reason: "removing one's own watch must work after a share is revoked",
            call: (sd) => sd.unwatchPath(mountId, fileId),
        },
        getWatchStatus: {
            gate: 'ungated-by-design',
            reason: "reads only the caller's own watch rows",
            call: async (sd) => expect((await sd.getWatchStatus(mountId, fileId)).direct).toBe(false),
        },
        getWatches: {
            gate: 'ungated-by-design',
            // Pins no-throw + empty-for-a-stranger only; the read-revoke filtering itself is
            // pinned by file-watch.test.ts (a stranger has no rows either way).
            reason: 'per-caller listing; safe to call with no permissions',
            call: async (sd) => {
                const paths = await sd.getWatches();
                expect(paths.map((p) => p.id)).not.toContain(fileId);
            },
        },

        // Read-gated.
        getFolderContents: {
            gate: 'denies',
            reason: 'read-gated',
            call: (sd) => sd.getFolderContents(mountId, folderId),
        },
        getPath: { gate: 'denies', reason: 'read-gated', call: (sd) => sd.getPath(mountId, fileId) },
        resolvePath: {
            gate: 'denies-null',
            reason: 'an unreadable path resolves like a missing one, so no name leaks',
            call: (sd) => sd.resolvePath(mountId, `${folderName}/secret.txt`),
        },
        downloadFile: { gate: 'denies', reason: 'read-gated', call: (sd) => sd.downloadFile(mountId, fileId) },
        flushContainerDb: { gate: 'denies', reason: 'read-gated', call: (sd) => sd.flushContainerDb(mountId, docId) },
        readRange: { gate: 'denies', reason: 'read-gated', call: (sd) => sd.readRange(mountId, fileId, 0, 1) },
        resolveFile: { gate: 'denies', reason: 'read-gated', call: (sd) => sd.resolveFile(mountId, fileId) },
        getCollabDocument: { gate: 'denies', reason: 'read-gated', call: (sd) => sd.getCollabDocument(mountId, docId) },
        getChat: { gate: 'denies', reason: 'read-gated', call: (sd) => sd.getChat(mountId, chatId) },
        getChildByName: {
            gate: 'denies',
            reason: 'read-gated on the parent',
            call: (sd) => sd.getChildByName(mountId, folderId, 'secret.txt'),
        },
        getEffectiveMembers: {
            gate: 'denies',
            reason: 'read-gated',
            call: (sd) => sd.getEffectiveMembers(mountId, fileId),
        },
        checkAccessForEmails: {
            gate: 'denies',
            reason: 'read-gated (403 unless the caller can read the path)',
            call: (sd) => sd.checkAccessForEmails(mountId, fileId, ['probe@example.com']),
        },
        withDatabase: {
            gate: 'denies',
            reason: 'read-gated on the container whose db it opens',
            call: (sd) => sd.withDatabase(mountId, CHAT_ROOM_DB_CONFIG, chatDbId, async () => {}),
        },
        listVersions: { gate: 'denies', reason: 'read-gated', call: (sd) => sd.listVersions(mountId, docId) },
        getFileHistory: { gate: 'denies', reason: 'read-gated', call: (sd) => sd.getFileHistory(mountId, fileId) },
        watchPath: { gate: 'denies', reason: 'read-gated', call: (sd) => sd.watchPath(mountId, fileId) },

        // Write-gated.
        copyPaths: {
            gate: 'denies-each',
            reason: 'read-gated on source, write-gated on target',
            reader: 'failed: No write permission on target folder',
            call: (sd) => sd.copyPaths(mountId, [fileId], { drive: sd, mountId, parentId: folderId }),
        },
        copyPathOver: {
            gate: 'denies',
            reason: 'read-gated on source, write-gated on target',
            reader: '403 No write permission on target folder',
            call: (sd) => sd.copyPathOver(mountId, fileId, folderId, 'copy.txt', null),
        },
        writeFileContent: {
            gate: 'denies',
            reason: 'write-gated',
            reader: NO_WRITE,
            call: (sd) => sd.writeFileContent(mountId, fileId, Buffer.from('x'), { user: charlie }),
        },
        createFolder: {
            gate: 'denies',
            reason: 'write-gated on the parent',
            reader: NO_WRITE,
            call: (sd) => sd.createFolder(mountId, folderId, 'intruder'),
        },
        uploadFiles: {
            gate: 'denies',
            reason: 'write-gated on the parent, before the body is parsed',
            reader: NO_WRITE,
            call: (sd) =>
                sd.uploadFiles(
                    mountId,
                    folderId,
                    new Request('http://localhost/x', { method: 'POST', body: 'x' }),
                    1024,
                ),
        },
        createFileFromData: {
            gate: 'denies',
            reason: 'write-gated on the parent',
            reader: NO_WRITE,
            call: (sd) => sd.createFileFromData(mountId, folderId, 'intruder.txt', 'text/plain', Buffer.from('x')),
        },
        createNamedFile: {
            gate: 'denies',
            reason: 'write-gated on the parent',
            reader: NO_WRITE,
            call: (sd) => sd.createNamedFile(mountId, folderId, 'intruder.txt', 'text/plain', Buffer.from('x')),
        },
        create: {
            gate: 'denies',
            reason: 'write-gated on the parent',
            reader: NO_WRITE,
            call: (sd) => sd.create(mountId, folderId, 'intruder', 'doc'),
        },
        receiveCopy: {
            gate: 'denies',
            reason: 'write-gated on the destination folder',
            reader: '403 No write permission on target folder',
            call: async (sd) => {
                const { drive } = await getHome(ctx.alice.user.id);
                const { mount, path } = await drive.resolveFile(mountId, fileId);
                return sd.receiveCopy(mountId, folderId, mount, path, charlie, undefined, { spent: 0 });
            },
        },
        emailCollaborators: {
            gate: 'denies',
            reason: 'write-gated',
            reader: '403 No permission to email collaborators',
            call: (sd) => sd.emailCollaborators(mountId, fileId, null, 'hi', false),
        },
        inviteToChat: {
            gate: 'denies',
            reason: 'gated on write held by name, as it shares the document',
            reader: NO_WRITE,
            call: (sd) => sd.inviteToChat(mountId, chatId, charlie.email),
        },
        updateACLDelta: {
            gate: 'denies',
            reason: 'gated on write held by name (blocks self-escalation)',
            reader: '403 No permission to change sharing',
            call: (sd) => sd.updateACLDelta(mountId, fileId, { add: [{ id: charlie.email, read: true, write: true }] }),
        },
        deletePath: {
            gate: 'denies',
            reason: 'write-gated',
            reader: NO_WRITE,
            call: (sd) => sd.deletePath(mountId, fileId),
        },
        deletePaths: {
            gate: 'denies-each',
            reason: 'write-gated',
            reader: 'failed: No write permission',
            call: (sd) => sd.deletePaths(mountId, [fileId]),
        },
        ancestorIds: {
            gate: 'denies',
            reason: 'read-gated on the path: it gives the ids of every folder above it',
            call: (sd) => sd.ancestorIds(mountId, fileId),
        },
        lockedIdsUnder: {
            gate: 'denies',
            reason: 'read-gated: it names the locked paths under a folder',
            call: (sd) => sd.lockedIdsUnder(mountId, folderId),
        },
        renamePath: {
            gate: 'denies',
            reason: 'write-gated on the parent',
            reader: NO_WRITE,
            call: (sd) => sd.renamePath(mountId, fileId, 'renamed.txt'),
        },
        movePaths: {
            gate: 'denies-each',
            reason: 'write-gated on source and target',
            reader: 'failed: No permission to move this item',
            call: (sd) => sd.movePaths(mountId, [fileId], folderId),
        },
        movePathOver: {
            gate: 'denies',
            reason: 'write-gated on source and target',
            reader: NO_WRITE,
            call: (sd) => sd.movePathOver(mountId, fileId, folderId, 'moved.txt', null),
        },
        saveVersion: {
            gate: 'denies',
            reason: 'write-gated',
            reader: NO_WRITE,
            call: (sd) => sd.saveVersion(mountId, docId),
        },
        restoreContainer: {
            gate: 'denies',
            reason: 'write-gated',
            reader: NO_WRITE,
            call: (sd) => sd.restoreContainer(mountId, docId, '2026-01-01T00:00:00.000Z.db'),
        },
        recordClientFileEvent: {
            gate: 'denies',
            reason: 'write-gated',
            reader: NO_WRITE,
            call: (sd) =>
                sd.recordClientFileEvent(mountId, docId, charlie, {
                    eventType: 'card-added',
                    details: { card: 'x', toColumn: 'y', cardId: 'c' },
                }),
        },
        assignComment: {
            gate: 'denies',
            reason: 'write-gated',
            reader: NO_WRITE,
            call: (sd) => sd.assignComment(mountId, docId, 'x.eigenchat', charlie.email, charlie),
        },
        setCommentStatus: {
            gate: 'denies',
            reason: 'write-gated',
            reader: NO_WRITE,
            call: (sd) => sd.setCommentStatus(mountId, docId, 'x.eigenchat', 'resolved', charlie),
        },
        updatePathDetails: {
            gate: 'denies',
            reason: 'write-gated',
            reader: NO_WRITE,
            call: (sd) => sd.updatePathDetails(mountId, fileId, { originalName: 'x' }),
        },

        // Owner-only (trash surface).
        restorePaths: {
            gate: 'denies',
            reason: 'owner-only',
            reader: '403 Only the drive owner can restore from trash',
            call: (sd) => sd.restorePaths(mountId, [fileId]),
        },
        listTrash: {
            gate: 'denies',
            reason: 'owner-only',
            reader: '403 Only the drive owner can view trash',
            call: (sd) => sd.listTrash(mountId),
        },
        permanentlyDeletePaths: {
            gate: 'denies',
            reason: 'owner-only',
            reader: '403 Only the drive owner can permanently delete from trash',
            call: (sd) => sd.permanentlyDeletePaths(mountId, [fileId]),
        },
        emptyTrash: {
            gate: 'denies',
            reason: 'owner-only',
            reader: '403 Only the drive owner can empty trash',
            call: (sd) => sd.emptyTrash(mountId),
        },
        deleteVersions: {
            gate: 'denies',
            reason: 'owner-only',
            reader: '403 Only the drive owner can delete version history',
            call: (sd) => sd.deleteVersions(mountId, docId),
        },
    };

    test('every SharedDrive prototype member is classified', () => {
        const members = Object.getOwnPropertyNames(SharedDrive.prototype).filter((n) => n !== 'constructor');
        expect(members.toSorted()).toEqual(Object.keys(classification).toSorted());
    });

    for (const [name, entry] of Object.entries(classification)) {
        if (entry.gate === 'private-helper') continue;
        test(`${name} — ${entry.gate}`, async () => {
            switch (entry.gate) {
                case 'denies':
                    expect(await statusOf(entry.call(sd, charlie))).toBe(403);
                    break;
                case 'denies-each':
                    expect(await entry.call(sd, charlie)).toMatchObject({ failed: [{ id: fileId }] });
                    break;
                case 'denies-null':
                    expect(await entry.call(sd, charlie)).toBeNull();
                    break;
                case 'denies-empty':
                    expect(await entry.call(sd, charlie)).toEqual([]);
                    break;
                case 'returns-false':
                    expect(await entry.call(sd, charlie)).toBe(false);
                    break;
                case 'ungated-by-design':
                    await entry.call(sd, charlie); // must not throw for a stranger
                    break;
            }
        });
    }

    test('someone who may only read gets what they may read, is refused every change, and nothing changes', async () => {
        const { drive } = home;
        const contents = async () => ({
            folder: await drive.getFolderContents(mountId, folderId),
            history: await drive.getFileHistory(mountId, docId),
            trash: await drive.listTrash(mountId),
            versions: await drive.listVersions(mountId, docId),
        });
        const before = await contents();
        const answers: Record<string, string> = {};
        const expected: Record<string, string> = {};
        for (const [name, entry] of Object.entries(classification)) {
            if (entry.gate === 'private-helper') continue;
            answers[name] = await answerOf(entry.call(new SharedDrive(home, bob), bob));
            expected[name] = entry.reader ?? 'allowed';
        }
        expect(answers).toEqual(expected);
        expect(await contents()).toEqual(before);
    });

    test('a copy into a folder the caller may only read is a 403 and writes nothing', async () => {
        const folder = await home.drive.createFolder(
            mountId,
            folderId,
            `Read Only Probe ${crypto.randomUUID()}`,
            home.user,
        );
        const file = await home.drive.createFileFromData(
            mountId,
            folder.id,
            'readable.txt',
            'text/plain',
            Buffer.from('x'),
            home.user,
        );
        const share = { add: [{ id: bob.email, read: true, write: false }] };
        await home.drive.updateACLDelta(mountId, folder.id, share, home.user);
        const reader = new SharedDrive(home, bob);
        expect((await reader.resolveFile(mountId, file.id)).path.id).toBe(file.id);

        const to = { drive: reader, mountId, parentId: folder.id };
        expect((await reader.copyPaths(mountId, [file.id], to)).failed).toEqual([
            { id: file.id, message: 'No write permission on target folder' },
        ]);
        expect(await refusal(reader.copyPathOver(mountId, file.id, folder.id, 'copy.txt', null))).toEqual({
            status: 403,
            message: 'No write permission on target folder',
        });
        expect((await home.drive.getFolderContents(mountId, folder.id)).map((path) => path.name)).toEqual([
            'readable.txt',
        ]);
    });

    test('a copy of a path the caller may not read into their own drive is a 403 and writes nothing', async () => {
        const { drive } = await getHome(charlie.id);
        const [mount] = drive.getMounts();
        const root = await present(mount, "charlie's drive").getRootFolder();

        const to = { drive, mountId: mount.id, parentId: root.id };
        expect((await sd.copyPaths(mountId, [fileId], to)).failed).toEqual([
            { id: fileId, message: 'No read permission on source' },
        ]);
        expect(await drive.getChildByName(mount.id, root.id, 'secret.txt')).toBeNull();
    });
});
