import type { Mock } from 'bun:test';
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { teamOwnerId } from '@workspace/lib/types';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { SSEvent, SSEventChat, SSEventDrive } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { getServerConfig } from '../../lib/config/server-config';
import { broadcastToOwnerAndMembers, buildDriveEvent } from '../../lib/drive/sse-events';
import { atHome, evictHome } from '../../lib/home/get-home';
import * as homeRelay from '../../lib/home/home-relay';
import * as teams from '../../lib/team/team';
import * as references from '../../lib/user/references';
import type { SSECollector, TestContext, TestUser } from '../setup';
import {
    addMember,
    addTeamMount,
    authedRequest,
    chatPost,
    collectSSE,
    createTeam,
    createTestUser,
    driveGet,
    driveMove,
    drivePost,
    drivePut,
    driveRestore,
    driveTrash,
    driveUpload,
    eventually,
    firstMountId,
    getTestContext,
    rejectionOf,
} from '../setup';

let ctx: TestContext;
let teamId: string;
let teamOwner: string;
let teamMountId: string;
let teamRoot: DrivePath;
let exMember: TestUser;
let sent: Mock<typeof homeRelay.broadcastToHomes>;

// An event reaches the owner's home at once and the members' homes once their references resolve, each through one
// broadcastToHomes call. Its second call means every reader the event is for has it, so a test may look for absences.
function relayed(match: (event: SSEvent) => boolean, what: string): Promise<number> {
    return eventually(async () => {
        const calls = sent.mock.calls.filter(([, event]) => match(event)).length;
        return calls >= 2 ? calls : undefined;
    }, what);
}

function driveEvent(type: SSEventDrive['type'], pathId: string): (event: SSEvent) => event is SSEventDrive {
    return (event): event is SSEventDrive => event.type === type && 'path' in event && event.path.id === pathId;
}

function namedEvents(collector: SSECollector, pathId: string): SSEvent[] {
    return collector.events.filter((event) => 'path' in event && event.path.id === pathId);
}

async function createFolder(token: string, ownerId: string, mountId: string, parentId: string, folderName: string) {
    return drivePost(token, ownerId, mountId, `folder/${parentId}`, { folderName });
}

beforeAll(async () => {
    sent = spyOn(homeRelay, 'broadcastToHomes');
    ctx = await getTestContext();
    const orgId = getServerConfig()?.orgId;
    if (!orgId) throw new Error('the server has no org');
    await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ organizationId: orgId }),
    });
    // Alice and Bob are members. Charlie never is, and the ex-member leaves before the tests run.
    teamId = await createTeam(ctx, orgId, 'SSE Fanout Team');
    teamOwner = teamOwnerId(teamId);
    exMember = await createTestUser(
        `sse-fanout-ex-${crypto.randomUUID()}@test.eigen.is`,
        'testpassword123',
        'Ex Member',
    );
    await addMember(ctx, teamId, ctx.alice.user.id);
    await addMember(ctx, teamId, ctx.bob.user.id);
    await addMember(ctx, teamId, exMember.id);
    await addTeamMount(ctx, teamId, 'SSE Fanout Drive');
    teamMountId = await firstMountId(ctx.alice.user.sessionToken, teamOwner);
    teamRoot = await driveGet(ctx.alice.user.sessionToken, teamOwner, teamMountId, 'root');
    await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/remove-team-member', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ teamId, userId: exMember.id }),
    });
});

afterAll(() => sent.mockRestore());

describe('a drive change on a team drive', () => {
    test("reaches a member's stream", async () => {
        const bobSSE = await collectSSE(ctx.bob.user.id);
        const folder = await createFolder(
            ctx.alice.user.sessionToken,
            teamOwner,
            teamMountId,
            teamRoot.id,
            'sse-team-create',
        );
        await relayed(driveEvent(SSEventType.DRIVE_FOLDER_CREATED, folder.id), 'the folder event');
        bobSSE.stop();

        expect(bobSSE.events.filter(driveEvent(SSEventType.DRIVE_FOLDER_CREATED, folder.id))).toHaveLength(1);
    });

    test('reaches no non-member and no ex-member', async () => {
        const bobSSE = await collectSSE(ctx.bob.user.id);
        const charlieSSE = await collectSSE(ctx.charlie.user.id);
        const exSSE = await collectSSE(exMember.id);
        const folder = await createFolder(
            ctx.alice.user.sessionToken,
            teamOwner,
            teamMountId,
            teamRoot.id,
            'sse-team-private',
        );
        await bobSSE.next(driveEvent(SSEventType.DRIVE_FOLDER_CREATED, folder.id));
        await relayed(driveEvent(SSEventType.DRIVE_FOLDER_CREATED, folder.id), 'the folder event');
        for (const collector of [bobSSE, charlieSSE, exSSE]) collector.stop();

        expect(namedEvents(charlieSSE, folder.id)).toEqual([]);
        expect(namedEvents(exSSE, folder.id)).toEqual([]);
    });

    test("carries the path's ids and nothing more to a member", async () => {
        const bobSSE = await collectSSE(ctx.bob.user.id);
        const file = await driveUpload(
            ctx.alice.user.sessionToken,
            teamOwner,
            teamMountId,
            teamRoot.id,
            new File(['team payload'], 'sse-team-payload.txt', { type: 'text/plain' }),
        );
        const isUploaded = driveEvent(SSEventType.DRIVE_FILE_UPLOADED, file.id);
        await bobSSE.next(isUploaded);
        bobSSE.stop();

        expect(bobSSE.events.find(isUploaded)?.path).toEqual({
            ownerId: teamOwner,
            mountId: teamMountId,
            id: file.id,
            parentId: teamRoot.id,
            mimeType: file.mimeType,
        });
    });

    // Only a loaded home has a tab to tell, so the team's member ids are kept among the loaded homes, once for the
    // drive event and the history event together.
    test('reads the members among the loaded homes, once per change', async () => {
        const bobSSE = await collectSSE(ctx.bob.user.id);
        const wholeTeam = spyOn(teams, 'getTeamMembers');
        const amongLoaded = spyOn(references, 'accountsAmong');
        try {
            const folder = await createFolder(
                ctx.alice.user.sessionToken,
                teamOwner,
                teamMountId,
                teamRoot.id,
                'sse-team-once',
            );
            await bobSSE.next(driveEvent(SSEventType.DRIVE_FOLDER_CREATED, folder.id));
            await bobSSE.next(driveEvent(SSEventType.DRIVE_FILE_HISTORY_UPDATED, folder.id));
            await relayed(driveEvent(SSEventType.DRIVE_FOLDER_CREATED, folder.id), 'the folder event');
            await relayed(driveEvent(SSEventType.DRIVE_FILE_HISTORY_UPDATED, folder.id), 'the history event');
            expect(wholeTeam).not.toHaveBeenCalled();
            expect(amongLoaded).toHaveBeenCalledTimes(1);
        } finally {
            wholeTeam.mockRestore();
            amongLoaded.mockRestore();
            bobSSE.stop();
        }
    });

    // A move tells the members of the old place and of the new one, and on a team drive they are the same people.
    test("reaches a member's stream once on a move", async () => {
        const token = ctx.alice.user.sessionToken;
        const moved = await createFolder(token, teamOwner, teamMountId, teamRoot.id, 'sse-team-moved');
        const target = await createFolder(token, teamOwner, teamMountId, teamRoot.id, 'sse-team-target');
        const bobSSE = await collectSSE(ctx.bob.user.id);
        await driveMove(token, teamOwner, teamMountId, [moved.id], target.id);
        const isMoved = driveEvent(SSEventType.DRIVE_PATH_MOVED, moved.id);
        await bobSSE.next(isMoved);
        await relayed(isMoved, 'the move event');
        bobSSE.stop();

        expect(bobSSE.events.filter(isMoved)).toHaveLength(1);
    });

    test('opens no home of a member that is not loaded, and reaches it once it is', async () => {
        const away = await createTestUser(
            `sse-fanout-away-${crypto.randomUUID()}@test.eigen.is`,
            'testpassword123',
            'Away Member',
        );
        await addMember(ctx, teamId, away.id);
        await homeRelay.drainHomeDeliveries();
        await evictHome(away.id);
        const bobSSE = await collectSSE(ctx.bob.user.id);
        const token = ctx.alice.user.sessionToken;
        const unheard = await createFolder(token, teamOwner, teamMountId, teamRoot.id, 'sse-team-away');
        await bobSSE.next(driveEvent(SSEventType.DRIVE_FILE_HISTORY_UPDATED, unheard.id));
        await relayed(driveEvent(SSEventType.DRIVE_FILE_HISTORY_UPDATED, unheard.id), 'the history event');
        bobSSE.stop();
        expect(atHome(away.id)).toBe(false);

        const awaySSE = await collectSSE(away.id);
        const heard = await createFolder(token, teamOwner, teamMountId, teamRoot.id, 'sse-team-back');
        const isHeard = driveEvent(SSEventType.DRIVE_FOLDER_CREATED, heard.id);
        await relayed(isHeard, 'the folder event');
        awaySSE.stop();

        expect(awaySSE.events.filter(isHeard)).toHaveLength(1);
    });
});

describe('a drive change inside a shared folder', () => {
    let aliceMountId: string;
    let privateFolder: DrivePath;
    let sharedFolder: DrivePath;

    beforeAll(async () => {
        const token = ctx.alice.user.sessionToken;
        aliceMountId = await firstMountId(token, ctx.alice.user.id);
        const aliceRoot = await driveGet(token, ctx.alice.user.id, aliceMountId, 'root');
        // Bob can read the shared folder, but not the private folder around it.
        // A fresh name per run, so a rerun finds none of the names below taken.
        privateFolder = await createFolder(
            token,
            ctx.alice.user.id,
            aliceMountId,
            aliceRoot.id,
            `sse-private-${crypto.randomUUID()}`,
        );
        sharedFolder = await createFolder(token, ctx.alice.user.id, aliceMountId, privateFolder.id, 'sse-shared');
        await drivePut(token, ctx.alice.user.id, aliceMountId, `path/${sharedFolder.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: false }],
        });
        await homeRelay.drainHomeDeliveries();
    });

    test("reaches the sharee's stream, and a change beside it does not", async () => {
        const token = ctx.alice.user.sessionToken;
        const bobSSE = await collectSSE(ctx.bob.user.id);
        const charlieSSE = await collectSSE(ctx.charlie.user.id);
        const beside = await createFolder(token, ctx.alice.user.id, aliceMountId, privateFolder.id, 'sse-beside');
        const inside = await driveUpload(
            token,
            ctx.alice.user.id,
            aliceMountId,
            sharedFolder.id,
            new File(['shared payload'], 'sse-inside.txt', { type: 'text/plain' }),
        );
        await bobSSE.next(driveEvent(SSEventType.DRIVE_FILE_UPLOADED, inside.id));
        await relayed(driveEvent(SSEventType.DRIVE_FOLDER_CREATED, beside.id), 'the event of the folder beside');
        await relayed(driveEvent(SSEventType.DRIVE_FILE_UPLOADED, inside.id), 'the event of the file inside');
        bobSSE.stop();
        charlieSSE.stop();

        expect(namedEvents(bobSSE, beside.id)).toEqual([]);
        expect(namedEvents(charlieSSE, inside.id)).toEqual([]);
    });

    // An ACL entry may grant no read, and its holder cannot list the folder, so an event would name a path
    // they may not see.
    test('reaches no sharee who may not read the folder', async () => {
        const token = ctx.alice.user.sessionToken;
        const dropBox = await createFolder(token, ctx.alice.user.id, aliceMountId, privateFolder.id, 'sse-write-only');
        await drivePut(token, ctx.alice.user.id, aliceMountId, `path/${dropBox.id}/acl`, {
            add: [{ id: ctx.charlie.user.email, read: false, write: true }],
        });
        await homeRelay.drainHomeDeliveries();
        const aliceSSE = await collectSSE(ctx.alice.user.id);
        const charlieSSE = await collectSSE(ctx.charlie.user.id);
        const inside = await createFolder(token, ctx.alice.user.id, aliceMountId, dropBox.id, 'sse-write-only-inside');
        await aliceSSE.next(driveEvent(SSEventType.DRIVE_FOLDER_CREATED, inside.id));
        await relayed(driveEvent(SSEventType.DRIVE_FOLDER_CREATED, inside.id), 'the folder event');
        aliceSSE.stop();
        charlieSSE.stop();

        expect(namedEvents(charlieSSE, inside.id)).toEqual([]);
    });

    // After the move or the trash, Bob can no longer read the path. His open view of the shared folder
    // still lists it, so he hears that it left.
    test('tells the sharee that a path left the folder, by a move or a trash', async () => {
        const token = ctx.alice.user.sessionToken;
        const moved = await createFolder(token, ctx.alice.user.id, aliceMountId, sharedFolder.id, 'sse-moved');
        const trashed = await createFolder(token, ctx.alice.user.id, aliceMountId, sharedFolder.id, 'sse-trashed');
        const bobSSE = await collectSSE(ctx.bob.user.id);
        await driveMove(token, ctx.alice.user.id, aliceMountId, [moved.id], privateFolder.id);
        await driveTrash(token, ctx.alice.user.id, aliceMountId, [trashed.id]);
        await relayed(driveEvent(SSEventType.DRIVE_PATH_MOVED, moved.id), 'the move event');
        await relayed(driveEvent(SSEventType.DRIVE_PATH_TRASHED, trashed.id), 'the trash event');
        bobSSE.stop();

        expect(bobSSE.events.filter(driveEvent(SSEventType.DRIVE_PATH_MOVED, moved.id))).toHaveLength(1);
        expect(bobSSE.events.filter(driveEvent(SSEventType.DRIVE_PATH_TRASHED, trashed.id))).toHaveLength(1);
    });

    // The owner is one of the path's members, and hears each event once all the same.
    test("reaches the owner's stream once", async () => {
        const aliceSSE = await collectSSE(ctx.alice.user.id);
        const bobSSE = await collectSSE(ctx.bob.user.id);
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${sharedFolder.id}/rename`, {
            newName: 'sse-shared-renamed',
        });
        await bobSSE.next(driveEvent(SSEventType.DRIVE_FILE_HISTORY_UPDATED, sharedFolder.id));
        await relayed(driveEvent(SSEventType.DRIVE_PATH_RENAMED, sharedFolder.id), 'the rename event');
        await relayed(driveEvent(SSEventType.DRIVE_FILE_HISTORY_UPDATED, sharedFolder.id), 'the history event');
        aliceSSE.stop();
        bobSSE.stop();

        const types = namedEvents(aliceSSE, sharedFolder.id).map((event) => event.type);
        expect(types.filter((type) => type === SSEventType.DRIVE_PATH_RENAMED)).toHaveLength(1);
        expect(types.filter((type) => type === SSEventType.DRIVE_FILE_HISTORY_UPDATED)).toHaveLength(1);
    });
});

// Shared with me reads each shared path live, so Bob's open lists hear of a path that leaves or comes back only
// through the event of the folder around it.
describe('a change to a folder above a shared path', () => {
    let aliceMountId: string;
    // A fresh folder per run, so a rerun finds none of the names below taken.
    let parent: DrivePath;

    beforeAll(async () => {
        const token = ctx.alice.user.sessionToken;
        aliceMountId = await firstMountId(token, ctx.alice.user.id);
        const root = await driveGet(token, ctx.alice.user.id, aliceMountId, 'root');
        parent = await createFolder(
            token,
            ctx.alice.user.id,
            aliceMountId,
            root.id,
            `sse-above-${crypto.randomUUID()}`,
        );
    });

    async function share(pathId: string, user: TestUser, write: boolean): Promise<void> {
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${pathId}/acl`, {
            add: [{ id: user.email, read: true, write }],
        });
        await homeRelay.drainHomeDeliveries();
    }

    // Charlie can read a folder beside it, not below it.
    test('reaches the sharee of a file inside on a trash, a restore and a move, and nobody else', async () => {
        const token = ctx.alice.user.sessionToken;
        const ownerId = ctx.alice.user.id;
        const folder = await createFolder(token, ownerId, aliceMountId, parent.id, 'sse-above-share');
        const target = await createFolder(token, ownerId, aliceMountId, parent.id, 'sse-above-target');
        const beside = await createFolder(token, ownerId, aliceMountId, parent.id, 'sse-above-beside');
        const file = await driveUpload(
            token,
            ownerId,
            aliceMountId,
            folder.id,
            new File(['below'], 'sse-below.txt', { type: 'text/plain' }),
        );
        await share(file.id, ctx.bob.user, false);
        await share(beside.id, ctx.charlie.user, false);
        const bobSSE = await collectSSE(ctx.bob.user.id);
        const charlieSSE = await collectSSE(ctx.charlie.user.id);

        await driveTrash(token, ownerId, aliceMountId, [folder.id]);
        await bobSSE.next(driveEvent(SSEventType.DRIVE_PATH_TRASHED, folder.id));
        await driveRestore(token, ownerId, aliceMountId, [folder.id]);
        await bobSSE.next(driveEvent(SSEventType.DRIVE_PATH_RESTORED, folder.id));
        await driveMove(token, ownerId, aliceMountId, [folder.id], target.id);
        await bobSSE.next(driveEvent(SSEventType.DRIVE_PATH_MOVED, folder.id));
        for (const type of [
            SSEventType.DRIVE_PATH_TRASHED,
            SSEventType.DRIVE_PATH_RESTORED,
            SSEventType.DRIVE_PATH_MOVED,
        ] as const) {
            await relayed(driveEvent(type, folder.id), `the ${type} event`);
        }
        bobSSE.stop();
        charlieSSE.stop();

        expect(namedEvents(charlieSSE, folder.id)).toEqual([]);
    });

    test('tells a sharee of the folder and of a path inside it once', async () => {
        const token = ctx.alice.user.sessionToken;
        const ownerId = ctx.alice.user.id;
        const folder = await createFolder(token, ownerId, aliceMountId, parent.id, 'sse-shared-twice');
        const inner = await createFolder(token, ownerId, aliceMountId, folder.id, 'sse-shared-twice-inner');
        await share(folder.id, ctx.bob.user, false);
        await share(inner.id, ctx.bob.user, true);
        const bobSSE = await collectSSE(ctx.bob.user.id);

        await driveTrash(token, ownerId, aliceMountId, [folder.id]);
        const isTrashed = driveEvent(SSEventType.DRIVE_PATH_TRASHED, folder.id);
        await bobSSE.next(isTrashed);
        await relayed(isTrashed, 'the trash event');
        bobSSE.stop();

        expect(bobSSE.events.filter(isTrashed)).toHaveLength(1);
    });
});

describe('a chat message in a shared chat', () => {
    function chatEvents(collector: SSECollector, chatId: string): SSEvent[] {
        return collector.events.filter(
            (event): event is SSEventChat => 'chat' in event && event.chat.chatId === chatId,
        );
    }

    // The owner is one of the chat's members and hears the message once. A sharee who may only write cannot
    // read the chat, so they hear nothing.
    test('reaches the owner and a reading sharee once, and a write-only sharee not at all', async () => {
        const token = ctx.alice.user.sessionToken;
        const aliceMountId = await firstMountId(token, ctx.alice.user.id);
        const aliceRoot = await driveGet(token, ctx.alice.user.id, aliceMountId, 'root');
        const chat = await drivePost(token, ctx.alice.user.id, aliceMountId, `folder/${aliceRoot.id}/create/chat`, {
            fileName: `sse-fanout-chat-${crypto.randomUUID()}`,
        });
        await drivePut(token, ctx.alice.user.id, aliceMountId, `path/${chat.id}/acl`, {
            add: [
                { id: ctx.bob.user.email, read: true, write: false },
                { id: ctx.charlie.user.email, read: false, write: true },
            ],
        });
        await homeRelay.drainHomeDeliveries();
        const aliceSSE = await collectSSE(ctx.alice.user.id);
        const bobSSE = await collectSSE(ctx.bob.user.id);
        const charlieSSE = await collectSSE(ctx.charlie.user.id);
        await chatPost(token, ctx.alice.user.id, aliceMountId, `${chat.id}/messages`, { content: 'hello sharees' });
        const posted = (event: SSEvent) => event.type === SSEventType.CHAT_MESSAGE_POSTED;
        await bobSSE.next(posted);
        await aliceSSE.next(posted);
        await relayed(
            (event) => posted(event) && 'chat' in event && event.chat.chatId === chat.id,
            'the chat message event',
        );
        aliceSSE.stop();
        bobSSE.stop();
        charlieSSE.stop();

        const postedCount = (collector: SSECollector) => chatEvents(collector, chat.id).filter(posted).length;
        expect(postedCount(aliceSSE)).toBe(1);
        expect(postedCount(bobSSE)).toBe(1);
        expect(postedCount(charlieSSE)).toBe(0);
    });
});

describe('a drive event whose members cannot be read', () => {
    test("still reaches the owner's stream, and the failure reaches the caller", async () => {
        const owner = ctx.alice.user.id;
        const pathId = crypto.randomUUID();
        const event = buildDriveEvent(SSEventType.DRIVE_FILE_UPLOADED, {
            ownerId: owner,
            mountId: 'default',
            id: pathId,
            parentId: null,
            mimeType: 'text/plain',
        });
        const sse = await collectSSE(owner);
        try {
            const sending = broadcastToOwnerAndMembers(owner, Promise.reject(new Error('members read failed')), event);
            expect((await rejectionOf(sending)).message).toBe('members read failed');
            await sse.next(driveEvent(SSEventType.DRIVE_FILE_UPLOADED, pathId));
        } finally {
            sse.stop();
        }
    });
});
