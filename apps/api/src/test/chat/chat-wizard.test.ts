import { afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { teamOwnerId } from '@workspace/lib/types';
import type { ChatMatch } from '@workspace/lib/types/chat';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { Notification } from '@workspace/lib/types/notification';
import { getServerConfig } from '../../lib/config/server-config';
import { getHome } from '../../lib/home/get-home';
import type { TestContext, TestUser } from '../setup';
import {
    addMember,
    addTeamMount,
    assertJson,
    authedRequest,
    bulkFailures,
    createTeam,
    createTestGuest,
    driveGet,
    driveGetList,
    drivePost,
    driveTrash,
    driveUpload,
    findOrFail,
    firstMountId,
    freshUser,
    getTestContext,
    present,
} from '../setup';

async function createChat(
    token: string,
    ownerId: string,
    mountId: string,
    parentId: string,
    fileName: string,
): Promise<string> {
    const chat = await drivePost<DrivePath>(token, ownerId, mountId, `folder/${parentId}/create/chat`, { fileName });
    return chat.id;
}

function updateAcl(
    token: string,
    ownerId: string,
    mountId: string,
    pathId: string,
    body: Record<string, unknown>,
): Promise<Response> {
    return authedRequest(token, `/drive/${ownerId}/${mountId}/path/${pathId}/acl`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

async function byMembers(token: string, ownerId: string, members: string): Promise<ChatMatch[]> {
    const res = await authedRequest(token, `/chat/${ownerId}/rooms/by-members?members=${encodeURIComponent(members)}`);
    return (await assertJson<{ matches: ChatMatch[] }>(res)).matches;
}

describe('Chat wizard — chats folder', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    // A fresh user's default mount, its root and the folders at the root.
    async function freshRoot(name: string): Promise<{ user: TestUser; mountId: string; rootId: string }> {
        const user = await freshUser(name);
        const mountId = await firstMountId(user.sessionToken, user.id);
        const root = await driveGet(user.sessionToken, user.id, mountId, 'root');
        return { user, mountId, rootId: root.id };
    }

    const childrenOf = (user: TestUser, mountId: string, folderId: string) =>
        driveGetList(user.sessionToken, user.id, mountId, `folder/${folderId}`);

    test('seeds a chats folder in a fresh user default mount root', async () => {
        const { user, mountId, rootId } = await freshRoot('Seeded Chats');
        const chats = findOrFail(await childrenOf(user, mountId, rootId), (c) => c.name === 'chats');
        expect(chats.type).toBe('folder');
    });

    test('does not seed a chats folder in a team drive root', async () => {
        const orgId = present(getServerConfig(), 'the server config').orgId;
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });

        const teamId = await createTeam(ctx, orgId, `Chat Wizard Team ${crypto.randomUUID()}`);
        await addMember(ctx, teamId, ctx.alice.user.id);
        await addTeamMount(ctx, teamId, 'Team Drive');

        const teamOwner = teamOwnerId(teamId);
        const teamMountId = await firstMountId(ctx.alice.user.sessionToken, teamOwner);
        const root = await driveGet(ctx.alice.user.sessionToken, teamOwner, teamMountId, 'root');
        const children = await driveGetList(ctx.alice.user.sessionToken, teamOwner, teamMountId, `folder/${root.id}`);

        expect(children.map((c) => c.name)).not.toContain('chats');
    });

    test('ensureChatsFolder recreates the folder after it is trashed', async () => {
        const { user, mountId, rootId } = await freshRoot('Trashed Chats');
        const seeded = findOrFail(await childrenOf(user, mountId, rootId), (c) => c.name === 'chats');
        expect(await bulkFailures(await driveTrash(user.sessionToken, user.id, mountId, [seeded.id]))).toEqual([]);

        const home = await getHome(user.id);
        const chatsId = await home.drive.ensureChatsFolder(mountId, home.user);
        expect(chatsId).not.toBe(seeded.id);

        const chatsFolders = (await childrenOf(user, mountId, rootId)).filter((c) => c.name === 'chats');
        expect(chatsFolders.map((c) => ({ id: c.id, type: c.type }))).toEqual([{ id: chatsId, type: 'folder' }]);
    });

    test('ensureChatsFolder falls back to the root when chats is a non-folder', async () => {
        const { user, mountId, rootId } = await freshRoot('File Chats');
        const seeded = findOrFail(await childrenOf(user, mountId, rootId), (c) => c.name === 'chats');
        expect(await bulkFailures(await driveTrash(user.sessionToken, user.id, mountId, [seeded.id]))).toEqual([]);

        const file = new File(['not a folder'], 'chats', { type: 'text/plain' });
        await driveUpload(user.sessionToken, user.id, mountId, rootId, file);

        const home = await getHome(user.id);
        const result = await home.drive.ensureChatsFolder(mountId, home.user);
        expect(result).toBe(rootId);

        // Nothing renamed or created: still exactly one untrashed `chats`, still the non-folder file.
        const named = (await childrenOf(user, mountId, rootId)).filter((c) => c.name === 'chats');
        expect(named.map((c) => c.type)).toEqual(['file']);
    });
});

describe('Chat wizard — by-members matching', () => {
    let ctx: TestContext;
    let mountId: string;
    let rootId: string;
    let aliceEmail: string;
    let bobEmail: string;
    let charlieEmail: string;
    let teamAclId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        aliceEmail = ctx.alice.user.email;
        bobEmail = ctx.bob.user.email;
        charlieEmail = ctx.charlie.user.email;

        mountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
        const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
        rootId = root.id;

        // A real team so the team-ACL exclusion test uses a valid team entry.
        const orgId = present(getServerConfig(), 'the server config').orgId;
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });
        const teamId = await createTeam(ctx, orgId, `By-Members Team ${crypto.randomUUID()}`);
        await addMember(ctx, teamId, ctx.alice.user.id);
        teamAclId = teamOwnerId(teamId);
    });

    // A chat of Alice's in `parentId`, shared with each entry given.
    async function sharedChat(
        shares: { id: string; read: boolean; write: boolean }[],
        parentId = rootId,
        name = `chat-${crypto.randomUUID()}`,
    ): Promise<string> {
        const chatId = await createChat(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, parentId, name);
        await updateAcl(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, chatId, { add: shares });
        return chatId;
    }

    const writer = (id: string) => ({ id, read: true, write: true });
    const reader = (id: string) => ({ id, read: true, write: false });

    test('matches an exact 1:1 chat and marks it writable', async () => {
        const oneToOneId = await sharedChat([writer(bobEmail)]);

        const matches = await byMembers(ctx.alice.user.sessionToken, ctx.alice.user.id, bobEmail);
        const match = findOrFail(matches, (m) => m.path.id === oneToOneId);
        expect(match.canWrite).toBe(true);
    });

    test('matches an own chat whose members are inherited from a shared parent folder', async () => {
        const folder = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${rootId}`,
            { folderName: `Shared Space ${crypto.randomUUID()}` },
        );
        await updateAcl(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, folder.id, {
            add: [writer(bobEmail)],
        });
        const inheritedId = await createChat(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            folder.id,
            'Inherited',
        );

        const matches = await byMembers(ctx.alice.user.sessionToken, ctx.alice.user.id, bobEmail);
        const match = findOrFail(matches, (m) => m.path.id === inheritedId);
        expect(match.canWrite).toBe(true);
        // No direct ACL — the members come purely from the shared parent (effective-members walk).
        expect(match.path.acl ?? []).toHaveLength(0);
    });

    test('does not match on a subset or superset of members', async () => {
        const oneToOneId = await sharedChat([writer(bobEmail)]);
        const groupId = await sharedChat([writer(bobEmail), writer(charlieEmail)]);

        // Superset query (bob + charlie) must not return the alice+bob 1:1 chat.
        const superset = await byMembers(ctx.alice.user.sessionToken, ctx.alice.user.id, `${bobEmail},${charlieEmail}`);
        expect(superset.some((m) => m.path.id === oneToOneId)).toBe(false);
        expect(superset.some((m) => m.path.id === groupId)).toBe(true);

        // Subset query (bob) must not return the alice+bob+charlie group chat.
        const subset = await byMembers(ctx.alice.user.sessionToken, ctx.alice.user.id, bobEmail);
        expect(subset.some((m) => m.path.id === groupId)).toBe(false);
        expect(subset.some((m) => m.path.id === oneToOneId)).toBe(true);
    });

    test('an own-domain address no member holds is refused', async () => {
        const ghost = `ghost-${crypto.randomUUID()}@${bobEmail.split('@')[1]}`;
        for (const members of [`${bobEmail},${ghost}`, ghost]) {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/chat/${ctx.alice.user.id}/rooms/by-members?members=${encodeURIComponent(members)}`,
            );
            expect(res.status).toBe(400);
        }
    });

    test('excludes team-ACL, non-private, and trashed chats', async () => {
        const oneToOneId = await sharedChat([writer(bobEmail)]);
        // A chat with a team_* ACL entry — dynamic membership, never a fixed set of people.
        const teamChatId = await sharedChat([writer(bobEmail), writer(teamAclId)]);

        // A public-read chat — a public link means unbounded membership.
        const publicChatId = await createChat(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            rootId,
            `Public ${crypto.randomUUID()}`,
        );
        await updateAcl(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, publicChatId, {
            add: [writer(bobEmail)],
            visibility: 'public-read',
        });

        // A trashed chat — never listed at all.
        const trashedChatId = await sharedChat([writer(bobEmail)]);
        await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, [trashedChatId]);

        const ids = (await byMembers(ctx.alice.user.sessionToken, ctx.alice.user.id, bobEmail)).map((m) => m.path.id);
        expect(ids).not.toContain(teamChatId);
        expect(ids).not.toContain(publicChatId);
        expect(ids).not.toContain(trashedChatId);
        // Sanity: a plain private direct chat with the same members still matches.
        expect(ids).toContain(oneToOneId);
    });

    test('matches chats shared with me and reflects my write permission', async () => {
        const sharedWritableId = await sharedChat([writer(bobEmail)]);
        const sharedReadonlyId = await sharedChat([reader(bobEmail)]);

        // Bob resolves the same chats through his shared-with-me mirror; his ACL entry decides canWrite.
        const matches = await byMembers(ctx.bob.user.sessionToken, ctx.bob.user.id, aliceEmail);
        const writable = findOrFail(matches, (m) => m.path.id === sharedWritableId);
        const readonly = findOrFail(matches, (m) => m.path.id === sharedReadonlyId);
        expect({ writable: writable.canWrite, readonly: readonly.canWrite }).toEqual({
            writable: true,
            readonly: false,
        });
    });

    test('orders writable matches before read-only matches', async () => {
        // The read-only chat is the middle one by age, so no order by age alone puts it last.
        const start = Date.now();
        const made: string[] = [];
        try {
            for (const [i, share] of [writer(bobEmail), reader(bobEmail), writer(bobEmail)].entries()) {
                setSystemTime(start + i * 10_000);
                made.push(await sharedChat([share]));
            }
        } finally {
            setSystemTime();
        }

        const matches = await byMembers(ctx.bob.user.sessionToken, ctx.bob.user.id, aliceEmail);
        const [oldest, readonly, newest] = made;
        expect(matches.map((m) => m.path.id).filter((id) => made.includes(id))).toEqual([newest, oldest, readonly]);

        // Every read-only match sorts after every writable one.
        const lastWritable = matches.reduce((acc, m, i) => (m.canWrite ? i : acc), -1);
        const firstReadonly = matches.findIndex((m) => !m.canWrite);
        expect(lastWritable).toBeLessThan(firstReadonly);
    });

    test('returns 400 when members is missing or empty', async () => {
        const missing = await authedRequest(ctx.alice.user.sessionToken, `/chat/${ctx.alice.user.id}/rooms/by-members`);
        expect(missing.status).toBe(400);

        const empty = await authedRequest(
            ctx.alice.user.sessionToken,
            `/chat/${ctx.alice.user.id}/rooms/by-members?members=`,
        );
        expect(empty.status).toBe(400);

        const blank = await authedRequest(
            ctx.alice.user.sessionToken,
            `/chat/${ctx.alice.user.id}/rooms/by-members?members=${encodeURIComponent(' , ')}`,
        );
        expect(blank.status).toBe(400);
    });
});

describe('Chat wizard — create with members', () => {
    let ctx: TestContext;
    let mountId: string;
    let rootId: string;
    let chatsFolderId: string;
    let aliceEmail: string;
    let bobEmail: string;

    function createRoom(
        token: string,
        ownerId: string,
        roomMountId: string,
        body: Record<string, unknown>,
    ): Promise<Response> {
        return authedRequest(token, `/chat/${ownerId}/${roomMountId}/rooms`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }

    async function setUserAclEmail(value: boolean): Promise<void> {
        await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ notifications: { email: { userOnAclAdd: value } } }),
        });
    }

    async function setGuestAclEmail(value: boolean): Promise<void> {
        await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ notifications: { email: { guestOnAclAdd: value } } }),
        });
    }

    beforeAll(async () => {
        ctx = await getTestContext();
        aliceEmail = ctx.alice.user.email;
        bobEmail = ctx.bob.user.email;

        mountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
        const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
        rootId = root.id;
        const children = await driveGetList(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${rootId}`,
        );
        chatsFolderId = findOrFail(children, (c) => c.name === 'chats' && c.type === 'folder').id;
    });

    // userOnAclAdd is shared server state — reset around every test (JsonStore spans the run).
    beforeEach(() => setUserAclEmail(false));
    afterEach(() => setUserAclEmail(false));

    test('creates a chat in the chats folder and shares it with the picked members', async () => {
        const res = await createRoom(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, {
            fileName: `Alice & Bob wizard ${crypto.randomUUID()}`,
            members: [bobEmail],
        });
        const chat = await assertJson<DrivePath>(res);
        expect(chat.parentId).toBe(chatsFolderId);
        expect(chat.type).toBe('chat');
        expect<unknown>(chat.acl).toEqual([{ id: ctx.bob.user.id, read: true, write: true }]);

        // Bob resolves the same chat through his shared-with-me mirror once the fan-out drains.
        const matches = await byMembers(ctx.bob.user.sessionToken, ctx.bob.user.id, aliceEmail);
        const mirrored = findOrFail(matches, (m) => m.path.id === chat.id);
        expect(mirrored.canWrite).toBe(true);
    });

    test('notifies added members in-app but suppresses the share email', async () => {
        // Turn userOnAclAdd on so a plain share WOULD email bob — the wizard must still not.
        await setUserAclEmail(true);
        const mailer = await import('../../lib/mailer/mailer');
        const spy = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        spy.mockClear(); // spyOn returns a shared mock; reset call history per test

        const fileName = `Suppressed email chat ${crypto.randomUUID()}`;
        const res = await createRoom(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, {
            fileName,
            members: [bobEmail],
        });
        const chat = await assertJson<DrivePath>(res);

        const emailed = spy.mock.calls.filter((c) => c[0].to.some((t) => t.address === bobEmail));
        expect(emailed.length).toBe(0);
        spy.mockRestore();

        // The in-app notification still lands (authedRequest drains the fan-out before listing).
        const list = await assertJson<Notification[]>(
            await authedRequest(ctx.bob.user.sessionToken, `/notifications/${ctx.bob.user.id}`),
        );
        const shared = list.find((n) => n.tag === `share:${ctx.alice.user.id}:${mountId}:${chat.id}`);
        expect(shared?.title).toBe(`${ctx.alice.user.name} shared a chat`);
        expect(shared?.body).toBe(fileName);
    });

    test('still emails an unregistered external member while suppressing registered ones', async () => {
        // The share email is the only way an account-less person ever learns about the chat.
        await setUserAclEmail(true);
        await setGuestAclEmail(true);
        const outsiderEmail = `outsider-${crypto.randomUUID()}@example.org`;

        const mailer = await import('../../lib/mailer/mailer');
        const spy = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        spy.mockClear(); // spyOn returns a shared mock; reset call history per test

        const res = await createRoom(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, {
            fileName: `Outsider invite chat ${crypto.randomUUID()}`,
            members: [bobEmail, outsiderEmail],
            dedupeName: true,
        });
        const chat = await assertJson<DrivePath>(res);

        const toOutsider = spy.mock.calls.filter((c) => c[0].to.some((t) => t.address === outsiderEmail));
        const toBob = spy.mock.calls.filter((c) => c[0].to.some((t) => t.address === bobEmail));
        expect(toOutsider.length).toBe(1);
        expect(toBob.length).toBe(0);
        spy.mockRestore();

        // Bob (registered) still gets the in-app notification; the outsider has no home to notify.
        const list = await assertJson<Notification[]>(
            await authedRequest(ctx.bob.user.sessionToken, `/notifications/${ctx.bob.user.id}`),
        );
        const shared = list.find((n) => n.tag === `share:${ctx.alice.user.id}:${mountId}:${chat.id}`);
        expect(shared?.title).toBe(`${ctx.alice.user.name} shared a chat`);
    });

    test('respects an explicit parentId', async () => {
        const folder = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${rootId}`,
            { folderName: `Explicit Parent ${crypto.randomUUID()}` },
        );
        const res = await createRoom(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, {
            parentId: folder.id,
            fileName: 'Explicit parent chat',
            members: [bobEmail],
        });
        const chat = await assertJson<DrivePath>(res);
        expect(chat.parentId).toBe(folder.id);
    });

    test('refuses a folder inside a document with 400 and leaves no thread there', async () => {
        const { id: aliceId, sessionToken } = ctx.alice.user;
        const doc = await drivePost(sessionToken, aliceId, mountId, `folder/${rootId}/create/doc`, {
            fileName: `Wizard parent ${crypto.randomUUID()}`,
        });
        const parts = await driveGetList(sessionToken, aliceId, mountId, `folder/${doc.id}`);
        const threads = findOrFail(parts, (part) => part.name === 'chat');
        const res = await createRoom(sessionToken, aliceId, mountId, {
            parentId: threads.id,
            fileName: 'Not a thread',
            members: [bobEmail],
        });
        expect([res.status, await res.text()]).toEqual([400, 'A chat with members cannot be inside a document']);
        expect(await driveGetList(sessionToken, aliceId, mountId, `folder/${threads.id}`)).toEqual([]);
    });

    test('returns 409 on a duplicate file name in the target folder', async () => {
        const fileName = `Duplicate wizard chat ${crypto.randomUUID()}`;
        const first = await createRoom(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, {
            fileName,
            members: [bobEmail],
        });
        expect(first.status).toBe(200);

        const second = await createRoom(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, {
            fileName,
            members: [bobEmail],
        });
        expect(second.status).toBe(409);
    });

    test('dedupeName resolves a free name instead of 409ing on a duplicate', async () => {
        const fileName = `Dedupe wizard chat ${crypto.randomUUID()}`;
        const first = await createRoom(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, {
            fileName,
            members: [bobEmail],
            dedupeName: true,
        });
        const firstChat = await assertJson<DrivePath>(first);
        expect(firstChat.name).toBe(`${fileName}.eigenchat`);

        const second = await createRoom(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, {
            fileName,
            members: [bobEmail],
            dedupeName: true,
        });
        const secondChat = await assertJson<DrivePath>(second);
        // getUniqueFileName appends the drive-wide " (2)" suffix in the full-name (.eigenchat) space.
        expect(secondChat.name).toBe(`${fileName} (2).eigenchat`);
    });

    test('rejects guest callers with 403', async () => {
        const { id: guestId, sessionToken: guestToken } = await createTestGuest('Wizard Guest');

        // Valid body so schema validation passes and the request reaches the requireNonGuest guard.
        const res = await createRoom(guestToken, guestId, 'default', {
            fileName: 'Guest chat',
            members: [aliceEmail],
        });
        expect(res.status).toBe(403);
    });

    test('rejects an empty members array with 422', async () => {
        const res = await createRoom(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, {
            fileName: 'No members',
            members: [],
        });
        expect(res.status).toBe(422);
    });

    test('rejects an empty or whitespace-only file name with 422', async () => {
        const res = await createRoom(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, {
            fileName: '   ',
            members: [bobEmail],
        });
        expect(res.status).toBe(422);
    });

    test('rejects a team as a member with 400 before creating anything', async () => {
        const before = await driveGetList(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${chatsFolderId}`,
        );
        // A team passes the share route, but a person chat takes people only.
        const res = await createRoom(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, {
            fileName: `Team member ${crypto.randomUUID()}`,
            members: [teamOwnerId(getServerConfig()?.defaultTeamId ?? '')],
        });
        expect(res.status).toBe(400);

        const after = await driveGetList(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${chatsFolderId}`,
        );
        expect(after.map((c) => c.id)).toEqual(before.map((c) => c.id));
    });

    test('by-members rejects a team with 400', async () => {
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/chat/${ctx.alice.user.id}/rooms/by-members?members=${encodeURIComponent(`team_${'a'.repeat(32)}`)}`,
        );
        expect(res.status).toBe(400);
    });

    test('a plain PUT acl share still emails when userOnAclAdd is on (suppression is opt-in)', async () => {
        await setUserAclEmail(true);
        const mailer = await import('../../lib/mailer/mailer');
        const spy = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        spy.mockClear(); // spyOn returns a shared mock; reset call history per test

        const chatId = await createChat(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            chatsFolderId,
            `Plain share chat ${crypto.randomUUID()}`,
        );
        await updateAcl(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, chatId, {
            add: [{ id: bobEmail, read: true, write: true }],
        });

        const emailed = spy.mock.calls.filter((c) => c[0].to.some((t) => t.address === bobEmail));
        expect(emailed.length).toBe(1);
        spy.mockRestore();
    });
});

describe('Chat wizard — team create', () => {
    let ctx: TestContext;

    function createRoom(
        token: string,
        ownerId: string,
        mountId: string,
        body: Record<string, unknown>,
    ): Promise<Response> {
        return authedRequest(token, `/chat/${ownerId}/${mountId}/rooms`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }

    // A team of its own with Alice as a member and a drive.
    async function newTeamDrive(): Promise<{ teamOwner: string; teamMountId: string; teamRootId: string }> {
        const orgId = present(getServerConfig(), 'the server config').orgId;
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });
        const teamId = await createTeam(ctx, orgId, `Team Create Team ${crypto.randomUUID()}`);
        await addMember(ctx, teamId, ctx.alice.user.id);
        await addTeamMount(ctx, teamId, 'Team Drive');
        const teamOwner = teamOwnerId(teamId);
        const teamMountId = await firstMountId(ctx.alice.user.sessionToken, teamOwner);
        const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, teamOwner, teamMountId, 'root');
        return { teamOwner, teamMountId, teamRootId: root.id };
    }

    async function chatsFoldersOf(team: { teamOwner: string; teamMountId: string; teamRootId: string }) {
        const children = await driveGetList(
            ctx.alice.user.sessionToken,
            team.teamOwner,
            team.teamMountId,
            `folder/${team.teamRootId}`,
        );
        return children.filter((c) => c.name === 'chats' && c.type === 'folder').map((c) => c.id);
    }

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    test('defaults a team chat into a lazily-created chats folder on the team drive', async () => {
        const team = await newTeamDrive();
        // Teams never seed a chats folder, so the first wizard create must create it.
        expect(await chatsFoldersOf(team)).toEqual([]);

        const res = await createRoom(ctx.alice.user.sessionToken, team.teamOwner, team.teamMountId, {
            fileName: 'Team default chat',
            members: [],
        });
        const chat = await assertJson<DrivePath>(res);
        expect(chat.type).toBe('chat');
        expect(await chatsFoldersOf(team)).toEqual([present(chat.parentId, 'the parent')]);
    });

    test('reuses the same chats folder on a second create', async () => {
        const team = await newTeamDrive();
        const create = async (fileName: string) =>
            assertJson<DrivePath>(
                await createRoom(ctx.alice.user.sessionToken, team.teamOwner, team.teamMountId, {
                    fileName,
                    members: [],
                }),
            );
        const first = await create('Team first chat');
        const second = await create('Team second chat');
        expect(second.parentId).toBe(first.parentId);
        expect(await chatsFoldersOf(team)).toEqual([present(first.parentId, 'the parent')]);
    });

    test('respects an explicit parentId in a team folder', async () => {
        const team = await newTeamDrive();
        const folder = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            team.teamOwner,
            team.teamMountId,
            `folder/${team.teamRootId}`,
            { folderName: 'Team Explicit' },
        );
        const res = await createRoom(ctx.alice.user.sessionToken, team.teamOwner, team.teamMountId, {
            parentId: folder.id,
            fileName: 'Team explicit chat',
            members: [],
        });
        const chat = await assertJson<DrivePath>(res);
        expect(chat.parentId).toBe(folder.id);
    });

    test('lists both root-level and chats-folder team chats (mount-wide)', async () => {
        const team = await newTeamDrive();
        const rootRes = await createRoom(ctx.alice.user.sessionToken, team.teamOwner, team.teamMountId, {
            parentId: team.teamRootId,
            fileName: 'Team root chat',
            members: [],
        });
        const rootChat = await assertJson<DrivePath>(rootRes);
        expect(rootChat.parentId).toBe(team.teamRootId);

        const defaultRes = await createRoom(ctx.alice.user.sessionToken, team.teamOwner, team.teamMountId, {
            fileName: 'Team listed chat',
            members: [],
        });
        const folderChat = await assertJson<DrivePath>(defaultRes);
        expect(await chatsFoldersOf(team)).toEqual([present(folderChat.parentId, 'the parent')]);

        const listed = await driveGetList(
            ctx.alice.user.sessionToken,
            team.teamOwner,
            team.teamMountId,
            'mime',
            'application-eigenchat',
        );
        expect(listed.map((p) => p.id).sort()).toEqual([rootChat.id, folderChat.id].sort());
    });

    test('rejects a non-member with 403', async () => {
        const team = await newTeamDrive();
        const res = await createRoom(ctx.bob.user.sessionToken, team.teamOwner, team.teamMountId, {
            fileName: 'Intruder chat',
            members: [],
        });
        expect(res.status).toBe(403);
    });
});
