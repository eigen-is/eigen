import type { Mock } from 'bun:test';
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import {
    COLLAB_ACCESS_LOST_CLOSE,
    COLLAB_ACCESS_LOST_REASON,
    COLLAB_STORAGE_UNAVAILABLE_CLOSE,
    COLLAB_STORAGE_UNAVAILABLE_REASON,
    COLLAB_SYNC_MESSAGE,
} from '@workspace/lib/constants/collab';
import type { DrivePath } from '@workspace/lib/types/drive';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { eq } from 'drizzle-orm';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { member, session as sessionTable, teamMember, user as userTable } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { CollabDocument } from '../../lib/collab/collab-document';
import { getPublicConfig } from '../../lib/config/server-config';
import { Drive } from '../../lib/drive';
import { SharedDrive } from '../../lib/drive/shared-drive';
import { getHome } from '../../lib/home/get-home';
import { syncFrame, syncUpdateMessage } from '../collab-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    addMember,
    addTeamMount,
    authedRequest,
    createTeam,
    createTestGuest,
    createTestUser,
    driveGet,
    drivePost,
    extractSessionToken,
    firstMountId,
    getTestContext,
    listenOnPort,
    removeMember,
    removeTeam,
    stopListening,
} from '../setup';
import { eventually } from '../wait-test-helpers';

// A collab socket closes at its next 15 s tick when its reader lost read or got write, or their session ended,
// whichever way the row changed. The tests run a tick by hand: the callback each socket gave setInterval, the real one,
// with no wait. Needs a real listening server.

const REVOKED = { code: COLLAB_ACCESS_LOST_CLOSE, reason: COLLAB_ACCESS_LOST_REASON };
// What a close without a code reads as in the tab, which then reconnects by itself.
const RECONNECT = { code: 1000, reason: '' };

let ctx: TestContext;
let orgId: string;
let port: number | undefined;
const sockets = new Set<WebSocket>();
let intervals: Mock<typeof setInterval>;

beforeAll(async () => {
    intervals = spyOn(globalThis, 'setInterval');
    ctx = await getTestContext();
    orgId = getPublicConfig().orgId;
    port = listenOnPort();
});

afterEach(() => {
    for (const ws of sockets) ws.close();
    sockets.clear();
    intervals.mockClear();
});

afterAll(async () => {
    await stopListening();
    intervals.mockRestore();
});

// Runs every keepalive once and waits for its checks.
async function tick(): Promise<void> {
    await Promise.all(intervals.mock.calls.filter(([, ms]) => ms === 15_000).map(([keepalive]) => keepalive()));
}

function deleteUser(userId: string): Promise<Response> {
    return authedRequest(ctx.alice.user.sessionToken, `/settings/user/${userId}`, { method: 'DELETE' });
}

async function newUser(name: string): Promise<TestUser> {
    return createTestUser(`${name}-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', name);
}

async function newTeamWith(...users: TestUser[]): Promise<string> {
    const teamId = await createTeam(ctx, orgId, `Revoke ${crypto.randomUUID()}`);
    for (const user of users) await addMember(ctx, teamId, user.id);
    return teamId;
}

async function newDoc(owner: TestUser): Promise<{ mountId: string; docId: string }> {
    const mountId = await firstMountId(owner.sessionToken, owner.id);
    const root = await driveGet<DrivePath>(owner.sessionToken, owner.id, mountId, 'root');
    const doc = await drivePost<DrivePath>(owner.sessionToken, owner.id, mountId, `folder/${root.id}/create/doc`, {
        fileName: `Revoke probe ${crypto.randomUUID()}`,
    });
    return { mountId, docId: doc.id };
}

// A doc in the owner's Home, shared with the team and with whoever else is named.
async function docSharedWith(owner: TestUser, teamId: string, ...direct: TestUser[]) {
    const { mountId, docId } = await newDoc(owner);
    const acl = [teamOwnerId(teamId), ...direct.map((user) => user.email)].map((id) => ({
        id,
        read: true,
        write: false,
    }));
    await (await getHome(owner.id)).drive.updateACLDelta(mountId, docId, { add: acl });
    return { mountId, docId };
}

// A doc in the owner's Home that names each user in its ACL, as one who may edit it or only view it.
async function docNaming(owner: TestUser, access: 'read' | 'write', ...direct: TestUser[]) {
    const { mountId, docId } = await newDoc(owner);
    const acl = direct.map((user) => ({ id: user.email, read: true, write: access === 'write' }));
    await (await getHome(owner.id)).drive.updateACLDelta(mountId, docId, { add: acl });
    return { mountId, docId };
}

function giveWrite(drive: Drive, { mountId, docId }: Doc, user: TestUser): Promise<void> {
    return drive.updateACLDelta(mountId, docId, { add: [{ id: user.id, read: true, write: true }] });
}

function connect(user: TestUser, ownerId: string, mountId: string, docId: string) {
    // Bun's WebSocket takes headers, which the DOM type the compiler sees does not know.
    const ws: WebSocket = Reflect.construct(WebSocket, [
        `ws://localhost:${port}/ws/collab/${ownerId}/${mountId}/${docId}`,
        { headers: { cookie: `better-auth.session_token=${user.sessionToken}` } },
    ]);
    ws.binaryType = 'arraybuffer';
    sockets.add(ws);
    let frames = 0;
    // The kind of each sync frame: only a step 2 or an update carries document content.
    const syncFrames: number[] = [];
    const received = new Y.Doc();
    ws.onmessage = ({ data }) => {
        if (!(data instanceof ArrayBuffer)) return;
        frames++;
        const decoder = decoding.createDecoder(new Uint8Array(data));
        if (decoding.readVarUint(decoder) !== COLLAB_SYNC_MESSAGE) return;
        const kind = decoding.readVarUint(decoder);
        syncFrames.push(kind);
        if (kind !== syncProtocol.messageYjsSyncStep1) Y.applyUpdate(received, decoding.readVarUint8Array(decoder));
    };
    const closed = new Promise<{ code: number; reason: string }>((resolve) => {
        ws.onclose = ({ code, reason }) => resolve({ code, reason });
    });
    return { ws, closed, syncFrames, received, frames: () => frames };
}

type Socket = ReturnType<typeof connect>;
type Doc = Awaited<ReturnType<typeof newDoc>>;

// Resolves once the server's sync step 1 arrived, so the socket is subscribed.
async function openSocket(user: TestUser, ownerId: string, mountId: string, docId: string): Promise<Socket> {
    const socket = connect(user, ownerId, mountId, docId);
    await eventually(() => socket.syncFrames.includes(syncProtocol.messageYjsSyncStep1), 'the sync step 1', 10_000);
    return socket;
}

// An edit reaches every connection the document still has.
async function expectStillReceiving(socket: Socket, ownerId: string, mountId: string, docId: string): Promise<void> {
    expect(socket.ws.readyState).toBe(WebSocket.OPEN);
    const before = socket.frames();
    const document = await (await getHome(ownerId)).drive.getCollabDocument(mountId, docId);
    document.doc.getMap('probe').set('edit', crypto.randomUUID());
    await eventually(() => socket.frames() > before, 'the edit to reach the socket', 5_000);
}

// Resolves once the document has handled the frame, its write check included.
async function sendHandled(document: CollabDocument, socket: Socket, frame: Uint8Array<ArrayBuffer>): Promise<void> {
    const handled = spyOn(document, 'handleMessage');
    try {
        socket.ws.send(frame);
        await eventually(() => handled.mock.calls.length === 1, 'the frame to reach the document');
        await handled.mock.results[0]?.value;
    } finally {
        handled.mockRestore();
    }
}

describe('a membership that goes closes the sockets that lost read at the next tick', () => {
    test("removal from a team, on a doc shared with the team in another owner's Home", async () => {
        const [removed, stays, direct] = await Promise.all([newUser('removed'), newUser('stays'), newUser('direct')]);
        const owner = ctx.alice.user;
        const teamId = await newTeamWith(removed, stays, direct);
        const { mountId, docId } = await docSharedWith(owner, teamId, direct);
        const removedSocket = await openSocket(removed, owner.id, mountId, docId);
        const staysSocket = await openSocket(stays, owner.id, mountId, docId);
        const directSocket = await openSocket(direct, owner.id, mountId, docId);

        await removeMember(ctx, teamId, removed.id);
        await tick();
        expect(await removedSocket.closed).toEqual(REVOKED);
        await expectStillReceiving(staysSocket, owner.id, mountId, docId);

        // Still read through the entry that names them.
        await removeMember(ctx, teamId, direct.id);
        await tick();
        await expectStillReceiving(directSocket, owner.id, mountId, docId);
        await expectStillReceiving(staysSocket, owner.id, mountId, docId);
    });

    test("removal from a team, on a doc in the team's own drive", async () => {
        const [removed, stays] = await Promise.all([newUser('removed'), newUser('stays')]);
        const teamId = await newTeamWith(ctx.alice.user, removed, stays);
        await addTeamMount(ctx, teamId, 'Revoke drive');
        const ownerId = teamOwnerId(teamId);
        const token = ctx.alice.user.sessionToken;
        const mountId = await firstMountId(token, ownerId);
        const root = await driveGet<DrivePath>(token, ownerId, mountId, 'root');
        const doc = await drivePost<DrivePath>(token, ownerId, mountId, `folder/${root.id}/create/doc`, {
            fileName: 'Team drive probe',
        });
        const removedSocket = await openSocket(removed, ownerId, mountId, doc.id);
        const staysSocket = await openSocket(stays, ownerId, mountId, doc.id);

        await removeMember(ctx, teamId, removed.id);
        await tick();

        expect(await removedSocket.closed).toEqual(REVOKED);
        await expectStillReceiving(staysSocket, ownerId, mountId, doc.id);
    });

    // No route removes a membership, so the rows go as an orphan's are gone.
    test('removal from the org', async () => {
        const [removed, stays] = await Promise.all([newUser('removed'), newUser('stays')]);
        const owner = ctx.alice.user;
        const teamId = await newTeamWith(removed, stays);
        const { mountId, docId } = await docSharedWith(owner, teamId);
        const removedSocket = await openSocket(removed, owner.id, mountId, docId);
        const staysSocket = await openSocket(stays, owner.id, mountId, docId);

        getAuthDrizzleDb().delete(member).where(eq(member.userId, removed.id)).run();
        getAuthDrizzleDb().delete(teamMember).where(eq(teamMember.userId, removed.id)).run();

        await tick();
        expect(await removedSocket.closed).toEqual(REVOKED);
        await expectStillReceiving(staysSocket, owner.id, mountId, docId);
    });

    test('deletion of the team', async () => {
        const [member, direct] = await Promise.all([newUser('member'), newUser('direct')]);
        const owner = ctx.alice.user;
        const teamId = await newTeamWith(member);
        const { mountId, docId } = await docSharedWith(owner, teamId, direct);
        const memberSocket = await openSocket(member, owner.id, mountId, docId);
        const directSocket = await openSocket(direct, owner.id, mountId, docId);

        await removeTeam(ctx, teamId);
        await tick();
        expect(await memberSocket.closed).toEqual(REVOKED);
        await expectStillReceiving(directSocket, owner.id, mountId, docId);
    });

    test('deletion of the user', async () => {
        const [removed, stays] = await Promise.all([newUser('removed'), newUser('stays')]);
        const owner = ctx.alice.user;
        const teamId = await newTeamWith(removed, stays);
        const { mountId, docId } = await docSharedWith(owner, teamId);
        const removedSocket = await openSocket(removed, owner.id, mountId, docId);
        const staysSocket = await openSocket(stays, owner.id, mountId, docId);

        const res = await deleteUser(removed.id);

        expect(res.status).toBe(200);
        await tick();
        expect(await removedSocket.closed).toEqual(REVOKED);
        await expectStillReceiving(staysSocket, owner.id, mountId, docId);
    });

    test('deletion of a user the ACL names, whose entry stays', async () => {
        const [removed, sibling] = await Promise.all([newUser('removed'), newUser('sibling')]);
        const owner = ctx.alice.user;
        const { mountId, docId } = await docNaming(owner, 'write', removed, sibling);
        const removedSocket = await openSocket(removed, owner.id, mountId, docId);
        const siblingSocket = await openSocket(sibling, owner.id, mountId, docId);

        const res = await deleteUser(removed.id);

        expect(res.status).toBe(200);
        await tick();
        expect(await removedSocket.closed).toEqual(REVOKED);
        await expectStillReceiving(siblingSocket, owner.id, mountId, docId);
    });

    test('deletion of a guest the ACL names, and the guest beside them stays', async () => {
        const [removed, stays] = await Promise.all([createTestGuest('Removed'), createTestGuest('Stays')]);
        const owner = ctx.alice.user;
        const { mountId, docId } = await docNaming(owner, 'write', removed, stays);
        const removedSocket = await openSocket(removed, owner.id, mountId, docId);
        const staysSocket = await openSocket(stays, owner.id, mountId, docId);

        const res = await deleteUser(removed.id);

        expect(res.status).toBe(200);
        await tick();
        expect(await removedSocket.closed).toEqual(REVOKED);
        await expectStillReceiving(staysSocket, owner.id, mountId, docId);
    });

    test("removal from a team whose grant sits on the doc's folder, and the owner's own socket stays", async () => {
        const removed = await newUser('removed');
        const owner = ctx.alice.user;
        const teamId = await newTeamWith(removed);
        const mountId = await firstMountId(owner.sessionToken, owner.id);
        const root = await driveGet<DrivePath>(owner.sessionToken, owner.id, mountId, 'root');
        const home = await getHome(owner.id);
        const drive = home.drive;
        const folder = await drive.createFolder(mountId, root.id, `Revoke folder ${crypto.randomUUID()}`, home.user);
        await drive.updateACLDelta(mountId, folder.id, {
            add: [{ id: teamOwnerId(teamId), read: true, write: false }],
        });
        const doc = await drivePost<DrivePath>(
            owner.sessionToken,
            owner.id,
            mountId,
            `folder/${folder.id}/create/doc`,
            {
                fileName: 'Inherited probe',
            },
        );
        const removedSocket = await openSocket(removed, owner.id, mountId, doc.id);
        const ownerSocket = await openSocket(owner, owner.id, mountId, doc.id);

        await removeMember(ctx, teamId, removed.id);
        await tick();

        expect(await removedSocket.closed).toEqual(REVOKED);
        await expectStillReceiving(ownerSocket, owner.id, mountId, doc.id);
    });
});

describe('a session that ends closes the sockets it opened at the next tick', () => {
    // Two sessions of one user, as on a laptop and a phone, each with a socket on a doc the user may read.
    async function twoSessionsOnOwnDoc() {
        const email = `sessions-${crypto.randomUUID()}@test.eigen.is`;
        const first = await createTestUser(email, 'testpassword123', 'Sessions');
        const second = await createTestUser(email, 'testpassword123', 'Sessions');
        const doc = await newDoc(first);
        const firstSocket = await openSocket(first, first.id, doc.mountId, doc.docId);
        const secondSocket = await openSocket(second, first.id, doc.mountId, doc.docId);
        return { first, second, doc, firstSocket, secondSocket };
    }

    function asUser(token: string, path: string, body: Record<string, unknown> = {}): Promise<Response> {
        return authedRequest(token, path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }

    test("an admin's password reset closes them whether or not the user may still read, and no one else's", async () => {
        const [locked, stays] = await Promise.all([newUser('locked'), newUser('stays')]);
        const owner = ctx.alice.user;
        const shared = await docNaming(owner, 'write', locked, stays);
        const own = await newDoc(locked);
        const sharedSocket = await openSocket(locked, owner.id, shared.mountId, shared.docId);
        const ownSocket = await openSocket(locked, locked.id, own.mountId, own.docId);
        const staysSocket = await openSocket(stays, owner.id, shared.mountId, shared.docId);

        const res = await authedRequest(owner.sessionToken, `/settings/user/${locked.id}/password`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password: 'a-new-password-1' }),
        });
        await tick();

        expect(res.status).toBe(200);
        expect(await sharedSocket.closed).toEqual(REVOKED);
        expect(await ownSocket.closed).toEqual(REVOKED);
        await expectStillReceiving(staysSocket, owner.id, shared.mountId, shared.docId);
    });

    test('a password change that revokes the other sessions closes all of them, and the new session opens', async () => {
        const { first, doc, firstSocket, secondSocket } = await twoSessionsOnOwnDoc();

        const res = await asUser(first.sessionToken, '/auth/change-password', {
            currentPassword: 'testpassword123',
            newPassword: 'a-new-password-1',
            revokeOtherSessions: true,
        });
        expect(res.status).toBe(200);
        await tick();

        expect(await firstSocket.closed).toEqual(REVOKED);
        expect(await secondSocket.closed).toEqual(REVOKED);

        // The reload of the tab that changed it carries the new cookie, and that socket stays through a tick.
        const reloaded = { ...first, sessionToken: extractSessionToken(res.headers) };
        const socket = await openSocket(reloaded, first.id, doc.mountId, doc.docId);
        await tick();
        await expectStillReceiving(socket, first.id, doc.mountId, doc.docId);
    });

    test('a password change that keeps the sessions closes nothing', async () => {
        const { first, doc, firstSocket, secondSocket } = await twoSessionsOnOwnDoc();

        const res = await asUser(first.sessionToken, '/auth/change-password', {
            currentPassword: 'testpassword123',
            newPassword: 'a-new-password-1',
        });
        expect(res.status).toBe(200);
        await tick();

        await expectStillReceiving(firstSocket, first.id, doc.mountId, doc.docId);
        await expectStillReceiving(secondSocket, first.id, doc.mountId, doc.docId);
    });

    test('/auth/revoke-sessions closes every session, its own included', async () => {
        const { first, firstSocket, secondSocket } = await twoSessionsOnOwnDoc();

        expect((await asUser(first.sessionToken, '/auth/revoke-sessions')).status).toBe(200);
        await tick();

        expect(await firstSocket.closed).toEqual(REVOKED);
        expect(await secondSocket.closed).toEqual(REVOKED);
    });

    test('/auth/revoke-other-sessions closes the others and keeps its own', async () => {
        const { first, doc, firstSocket, secondSocket } = await twoSessionsOnOwnDoc();

        expect((await asUser(first.sessionToken, '/auth/revoke-other-sessions')).status).toBe(200);
        await tick();

        expect(await secondSocket.closed).toEqual(REVOKED);
        await expectStillReceiving(firstSocket, first.id, doc.mountId, doc.docId);
    });

    test('a sign-out closes that session and keeps the other', async () => {
        const { first, doc, firstSocket, secondSocket } = await twoSessionsOnOwnDoc();

        expect((await asUser(first.sessionToken, '/auth/sign-out')).status).toBe(200);
        await tick();

        expect(await firstSocket.closed).toEqual(REVOKED);
        await expectStillReceiving(secondSocket, first.id, doc.mountId, doc.docId);
    });

    test('a session past its expiry closes though its row is still there', async () => {
        const { first, doc, firstSocket, secondSocket } = await twoSessionsOnOwnDoc();
        const token = decodeURIComponent(first.sessionToken).split('.')[0] ?? '';

        // Signed in an hour ago and expired a second ago, as a real expired session is: its expiry after its creation.
        const signedIn = new Date(Date.now() - 60 * 60 * 1000);
        await getAuthDrizzleDb()
            .update(sessionTable)
            .set({ createdAt: signedIn, updatedAt: signedIn, expiresAt: new Date(Date.now() - 1000) })
            .where(eq(sessionTable.token, token));
        await tick();

        expect(await firstSocket.closed).toEqual(REVOKED);
        await expectStillReceiving(secondSocket, first.id, doc.mountId, doc.docId);
    });
});

describe('a share that goes', () => {
    // A frame that sets one key, as an editor would.
    function editFrame(key: string): Uint8Array<ArrayBuffer> {
        const edit = new Y.Doc();
        edit.getMap('probe').set(key, 'typed');
        return syncUpdateMessage(edit);
    }

    // Nothing but the close tells the tab: the share may be back before the next tick, and a viewer keeps the socket.
    test.each([
        ['a share that goes and comes back', null],
        ['a writer made a viewer', { read: true, write: false }],
    ])('%s: the edit in between is refused and closes the socket at once', async (_label, left) => {
        const sharee = await newUser('sharee');
        const owner = ctx.alice.user;
        const { mountId, docId } = await docNaming(owner, 'write', sharee);
        const shareeSocket = await openSocket(sharee, owner.id, mountId, docId);
        const ownerSocket = await openSocket(owner, owner.id, mountId, docId);
        const drive = (await getHome(owner.id)).drive;
        const document = await drive.getCollabDocument(mountId, docId);
        const probe = document.doc.getMap('probe');
        shareeSocket.ws.send(editFrame('while shared'));
        await eventually(() => probe.has('while shared'), 'the edit while shared', 5_000);

        await drive.updateACLDelta(
            mountId,
            docId,
            left ? { add: [{ id: sharee.id, ...left }] } : { remove: [sharee.id] },
        );
        await sendHandled(document, shareeSocket, editFrame('refused'));
        await giveWrite(drive, { mountId, docId }, sharee);

        expect(await shareeSocket.closed).toEqual(REVOKED);
        expect(probe.has('refused')).toBe(false);
        await expectStillReceiving(ownerSocket, owner.id, mountId, docId);
    });

    test('the tick leaves the readers of another document, and a writer who keeps read', async () => {
        const [revoked, demoted] = await Promise.all([newUser('revoked'), newUser('demoted')]);
        const owner = ctx.alice.user;
        const untouched = await docNaming(owner, 'write', revoked);
        const changed = await docNaming(owner, 'write', revoked, demoted);
        const drive = (await getHome(owner.id)).drive;
        const untouchedSocket = await openSocket(revoked, owner.id, untouched.mountId, untouched.docId);
        const revokedSocket = await openSocket(revoked, owner.id, changed.mountId, changed.docId);
        const demotedSocket = await openSocket(demoted, owner.id, changed.mountId, changed.docId);

        await drive.updateACLDelta(changed.mountId, changed.docId, {
            add: [{ id: demoted.id, read: true, write: false }],
            remove: [revoked.id],
        });
        await tick();

        expect(await revokedSocket.closed).toEqual(REVOKED);
        await expectStillReceiving(untouchedSocket, owner.id, untouched.mountId, untouched.docId);
        await expectStillReceiving(demotedSocket, owner.id, changed.mountId, changed.docId);
    });

    test('a move out of a shared folder closes who read through it, and a move within it closes no one', async () => {
        const sharee = await newUser('sharee');
        const owner = ctx.alice.user;
        const mountId = await firstMountId(owner.sessionToken, owner.id);
        const root = await driveGet<DrivePath>(owner.sessionToken, owner.id, mountId, 'root');
        const home = await getHome(owner.id);
        const drive = home.drive;
        const folder = await drive.createFolder(mountId, root.id, `Shared ${crypto.randomUUID()}`, home.user);
        await drive.updateACLDelta(mountId, folder.id, { add: [{ id: sharee.email, read: true, write: true }] });
        const inner = await drive.createFolder(mountId, folder.id, 'Inner', home.user);
        const doc = await drivePost<DrivePath>(
            owner.sessionToken,
            owner.id,
            mountId,
            `folder/${folder.id}/create/doc`,
            {
                fileName: `Moving probe ${crypto.randomUUID()}`,
            },
        );
        const shareeSocket = await openSocket(sharee, owner.id, mountId, doc.id);
        const ownerSocket = await openSocket(owner, owner.id, mountId, doc.id);

        await drive.movePath(mountId, doc.id, inner.id, home.user);
        await tick();
        await expectStillReceiving(shareeSocket, owner.id, mountId, doc.id);

        await drive.movePath(mountId, doc.id, root.id, home.user);
        expect(shareeSocket.ws.readyState).toBe(WebSocket.OPEN);
        await tick();

        expect(await shareeSocket.closed).toEqual(REVOKED);
        await expectStillReceiving(ownerSocket, owner.id, mountId, doc.id);
    });

    test('a new email keeps the socket, as the ACL names the person by id', async () => {
        const sharee = await newUser('sharee');
        const owner = ctx.alice.user;
        const { mountId, docId } = await docNaming(owner, 'write', sharee);
        const socket = await openSocket(sharee, owner.id, mountId, docId);

        await getAuthDrizzleDb()
            .update(userTable)
            .set({ email: `moved-${crypto.randomUUID()}@test.eigen.is` })
            .where(eq(userTable.id, sharee.id));
        await tick();

        await expectStillReceiving(socket, owner.id, mountId, docId);
    });
});

// Yjs parks a tab's later edits behind a refused one, so the tab has to send it again. Its reconnect does.
describe('a reader who gets write', () => {
    // A reader's tab on a doc that holds "base", with the frame of each edit it makes.
    async function readerTab() {
        const reader = await newUser('reader');
        const owner = ctx.alice.user;
        const doc = await docNaming(owner, 'read', reader);
        const drive = (await getHome(owner.id)).drive;
        const document = await drive.getCollabDocument(doc.mountId, doc.docId);
        document.doc.getText('text').insert(0, 'base');
        const socket = await openSocket(reader, owner.id, doc.mountId, doc.docId);
        const tab = new Y.Doc();
        Y.applyUpdate(tab, Y.encodeStateAsUpdate(document.doc));
        let frame = syncUpdateMessage(tab);
        tab.on('update', (update: Uint8Array) => {
            frame = syncFrame((encoder) => syncProtocol.writeUpdate(encoder, update));
        });
        const type = (edit: (text: Y.Text) => void) => {
            edit(tab.getText('text'));
            return sendHandled(document, socket, frame);
        };
        return { reader, owner, doc, drive, document, socket, tab, type };
    }

    const insertion = (text: Y.Text) => text.insert(text.length, ' refused');

    test.each([
        ['insertion', insertion, 'base refused later'],
        ['deletion', (text: Y.Text) => text.delete(0, 4), ' later'],
    ])('a refused %s and the edit after it are stored once the tab reconnects', async (_label, refused, whole) => {
        const { reader, owner, doc, drive, document, socket, tab, type } = await readerTab();
        const { mountId, docId } = doc;
        const watcher = await openSocket(owner, owner.id, mountId, docId);
        Y.applyUpdate(watcher.received, Y.encodeStateAsUpdate(document.doc));
        await type(refused);
        expect(document.doc.getText('text').toString()).toBe('base');

        await giveWrite(drive, doc, reader);
        await type((text) => text.insert(text.length, ' later'));
        expect(await socket.closed).toEqual(RECONNECT);

        const reconnected = await openSocket(reader, owner.id, mountId, docId);
        reconnected.ws.send(syncFrame((encoder) => syncProtocol.writeSyncStep2(encoder, tab)));
        const watched = watcher.received.getText('text');
        await eventually(() => watched.toString() === whole, 'both edits at the watcher', 5_000);
        const res = await authedRequest(owner.sessionToken, `/collab/${owner.id}/${mountId}/${docId}/state`);
        const stored = new Y.Doc();
        Y.applyUpdate(stored, new Uint8Array(await res.arrayBuffer()));
        expect(stored.getText('text').toString()).toBe(whole);
    });

    test('and types nothing more reconnects at the next tick', async () => {
        const { reader, doc, drive, socket, type } = await readerTab();
        await type(insertion);

        await giveWrite(drive, doc, reader);
        await tick();

        expect(await socket.closed).toEqual(RECONNECT);
    });

    test('a reader who gets no write keeps the socket after a refused edit and a tick', async () => {
        const { owner, doc, socket, type } = await readerTab();
        await type(insertion);

        await tick();

        await expectStillReceiving(socket, owner.id, doc.mountId, doc.docId);
    });
});

describe('an open that is still loading the document', () => {
    // A removal or an ACL change finds no connection on a document that still loads. The socket sends its frame, which
    // waits for the open, then `change` runs, then the load ends, and the socket closes.
    async function changeDuringLoad(
        user: TestUser,
        { mountId, docId }: Doc,
        frame: Uint8Array,
        change: () => Promise<unknown>,
    ): Promise<Socket> {
        const owner = ctx.alice.user;
        const loading = Promise.withResolvers<void>();
        const open = CollabDocument.open;
        const inits = spyOn(CollabDocument, 'open').mockImplementationOnce(async (drive, path) => {
            await loading.promise;
            return open(drive, path);
        });
        try {
            const socket = connect(user, owner.id, mountId, docId);
            await new Promise((resolve) => {
                socket.ws.onopen = resolve;
            });
            await eventually(() => inits.mock.calls.length === 1, 'one document init', 10_000);
            socket.ws.send(new Uint8Array(frame));
            await change();
            loading.resolve();
            await socket.closed;
            return socket;
        } finally {
            inits.mockRestore();
        }
    }

    // A client's own step 1, which asks for the whole document in reply.
    function syncStep1Frame(): Uint8Array {
        return syncFrame((encoder) => syncProtocol.writeSyncStep1(encoder, new Y.Doc()));
    }

    function contentFrames(socket: Socket): number[] {
        return socket.syncFrames.filter((kind) => kind !== syncProtocol.messageYjsSyncStep1);
    }

    test('a removal from the team closes it with no content', async () => {
        const removed = await newUser('removed');
        const teamId = await newTeamWith(removed);
        const doc = await docSharedWith(ctx.alice.user, teamId);

        const socket = await changeDuringLoad(removed, doc, syncStep1Frame(), async () => {
            await removeMember(ctx, teamId, removed.id);
        });

        expect(await socket.closed).toEqual(REVOKED);
        expect(contentFrames(socket)).toEqual([]);
    });

    test('an ACL change closes it with no content', async () => {
        const removed = await newUser('removed');
        const doc = await docNaming(ctx.alice.user, 'write', removed);
        const drive = (await getHome(ctx.alice.user.id)).drive;

        const socket = await changeDuringLoad(removed, doc, syncStep1Frame(), () =>
            drive.updateACLDelta(doc.mountId, doc.docId, { remove: [removed.id] }),
        );

        expect(await socket.closed).toEqual(REVOKED);
        expect(contentFrames(socket)).toEqual([]);
    });

    test("a deleted writer's edit that waited for the open changes nothing", async () => {
        const removed = await newUser('removed');
        const owner = ctx.alice.user;
        const doc = await docNaming(owner, 'write', removed);
        const edit = new Y.Doc();
        edit.getMap('probe').set('edit', 'from the deleted user');

        // The frame waits for the open, which ends before the close reaches the client. So once the socket is closed,
        // the frame was dropped or has gone on to the write check.
        const writeChecks = spyOn(SharedDrive.prototype, 'canWrite');
        try {
            const socket = await changeDuringLoad(removed, doc, syncUpdateMessage(edit), async () => {
                const res = await deleteUser(removed.id);
                expect(res.status).toBe(200);
            });
            expect(await socket.closed).toEqual(REVOKED);
            expect(writeChecks).not.toHaveBeenCalled();
        } finally {
            writeChecks.mockRestore();
        }

        const document = await (await getHome(owner.id)).drive.getCollabDocument(doc.mountId, doc.docId);
        expect(document.doc.getMap('probe').size).toBe(0);
    });

    test('a reader who gets write meanwhile reconnects to open with it', async () => {
        const reader = await newUser('reader');
        const doc = await docNaming(ctx.alice.user, 'read', reader);
        const drive = (await getHome(ctx.alice.user.id)).drive;

        const socket = await changeDuringLoad(reader, doc, syncStep1Frame(), () => giveWrite(drive, doc, reader));

        expect(await socket.closed).toEqual(RECONNECT);
        expect(contentFrames(socket)).toEqual([]);
    });
});

describe('the tick', () => {
    test('counts as no request on the home of an open socket', async () => {
        const idle = await newUser('idle');
        const { mountId, docId } = await newDoc(idle);
        const socket = await openSocket(idle, idle.id, mountId, docId);
        const home = await getHome(idle.id);
        const canRead = spyOn(home.drive, 'readerAccess');
        const requests = spyOn(home, 'touch');
        try {
            await tick();

            expect(canRead).toHaveBeenCalled();
            expect(requests).not.toHaveBeenCalled();
            expect(socket.ws.readyState).toBe(WebSocket.OPEN);
        } finally {
            canRead.mockRestore();
            requests.mockRestore();
        }
    });

    test('a check that fails keeps the socket, and the next tick asks again', async () => {
        const sharee = await newUser('sharee');
        const owner = ctx.alice.user;
        const { mountId, docId } = await docNaming(owner, 'write', sharee);
        const socket = await openSocket(sharee, owner.id, mountId, docId);
        await (await getHome(owner.id)).drive.updateACLDelta(mountId, docId, { remove: [sharee.id] });
        const canRead = spyOn(Drive.prototype, 'readerAccess').mockImplementationOnce(() => {
            throw new Error('a mount that fails');
        });
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        try {
            await tick();
            expect(socket.ws.readyState).toBe(WebSocket.OPEN);
            expect(errors).toHaveBeenCalled();

            await tick();
            expect(await socket.closed).toEqual(REVOKED);
        } finally {
            canRead.mockRestore();
            errors.mockRestore();
        }
    });
});

// The tab reconnects on the retry close, and its handshake sends the dropped update again.
describe('a frame whose handling throws', () => {
    test('closes the socket with the retry code', async () => {
        const owner = await newUser('writer');
        const { mountId, docId } = await newDoc(owner);
        const socket = await openSocket(owner, owner.id, mountId, docId);
        const canWrite = spyOn(Drive.prototype, 'canWrite').mockImplementationOnce(() => {
            throw new Error('a mount that fails');
        });
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        try {
            const edit = new Y.Doc();
            edit.getMap('probe').set('edit', 'dropped');
            socket.ws.send(syncUpdateMessage(edit));

            expect(await socket.closed).toEqual({
                code: COLLAB_STORAGE_UNAVAILABLE_CLOSE,
                reason: COLLAB_STORAGE_UNAVAILABLE_REASON,
            });
            expect(errors).toHaveBeenCalled();
        } finally {
            canWrite.mockRestore();
            errors.mockRestore();
        }
    });
});
