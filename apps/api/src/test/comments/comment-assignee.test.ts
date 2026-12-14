import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { CommentEntry, DrivePath } from '@workspace/lib/types';
import type { FileEvent } from '@workspace/lib/types/file-history';
import type { Notification } from '@workspace/lib/types/notification';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { SSEvent } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { withCommentIndex } from '../../lib/chat/comment-index';
import { getServerConfig, updateServerConfig } from '../../lib/config/server-config';
import { getHome } from '../../lib/home';
import * as homeRelay from '../../lib/home/home-relay';
import type { OutboundMail } from '../../lib/mailer/mailer';
import * as mailer from '../../lib/mailer/mailer';
import { foldName } from '../../lib/mount/names';
import { testRef } from '../reference-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    addMember,
    addTeamMount,
    assertJson,
    authedRequest,
    createTeam,
    createTestGuest,
    createTestUser,
    driveGet,
    drivePost,
    drivePut,
    eventually,
    findOrFail,
    firstMountId,
    getTestContext,
} from '../setup';

function patchAssignee(
    token: string,
    ownerId: string,
    mountId: string,
    pathId: string,
    chatName: string,
    assignee: string | null,
    title?: string,
) {
    return authedRequest(token, `/collab/${ownerId}/${mountId}/${pathId}/comments/${chatName}/assignee`, {
        method: 'PATCH',
        body: JSON.stringify(title === undefined ? { assignee } : { assignee, title }),
        headers: { 'Content-Type': 'application/json' },
    });
}

async function notificationsFor(userId: string): Promise<Notification[]> {
    const home = await getHome(userId);
    return home.notifications.list();
}

describe('Comment assignee', () => {
    let ctx: TestContext;
    let mountId: string;
    let docId: string;
    let chatFolderId: string;
    let rootId: string;

    async function listComments(): Promise<CommentEntry[]> {
        return assertJson<CommentEntry[]>(
            await authedRequest(
                ctx.alice.user.sessionToken,
                `/collab/${ctx.alice.user.id}/${mountId}/${docId}/comments`,
            ),
        );
    }

    async function allEvents(): Promise<FileEvent[]> {
        return assertJson<FileEvent[]>(
            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${mountId}/path/${docId}/history`,
            ),
        );
    }

    async function assignedEvents(): Promise<FileEvent[]> {
        return (await allEvents()).filter((e) => e.eventType === 'assigned');
    }

    // A thread of its own, so no test starts from an assignee another test left.
    async function freshThread(): Promise<string> {
        const thread = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${chatFolderId}/create/chat`,
            { fileName: `thread-${crypto.randomUUID()}` },
        );
        return thread.name;
    }

    function assignedTag(chatName: string): string {
        return `assigned:${ctx.alice.user.id}:${mountId}:${docId}:${chatName}`;
    }

    async function assignedNotices(userId: string, chatName: string): Promise<number> {
        return (await notificationsFor(userId)).filter((n) => n.tag === assignedTag(chatName)).length;
    }

    function assignAsOwner(chatName: string, assignee: string | null, title?: string) {
        return patchAssignee(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, docId, chatName, assignee, title);
    }

    async function storedAssignee(chatName: string): Promise<string | null> {
        return findOrFail(await listComments(), (r: CommentEntry) => r.chatName === chatName).assignee;
    }

    beforeAll(async () => {
        ctx = await getTestContext();
        mountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);

        const top = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
        // A folder of this run's own, so a rerun's documents do not meet the names of the last run's.
        const root = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${top.id}`,
            {
                folderName: `run-${crypto.randomUUID()}`,
            },
        );
        rootId = root.id;
        const doc = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${root.id}/create/doc`,
            { fileName: 'assign-doc' },
        );
        docId = doc.id;

        const children = await driveGet<DrivePath[]>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${docId}`,
        );
        chatFolderId = findOrFail(children, (c: DrivePath) => c.name === 'chat').id;

        // Share the doc with bob (write) so he is an assignable effective member.
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${docId}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: true }],
        });
    });

    test('assign requires write permission', async () => {
        // charlie was never granted access → canWrite is false → 403.
        const res = await patchAssignee(
            ctx.charlie.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            docId,
            await freshThread(),
            ctx.charlie.user.email,
        );
        expect(res.status).toBe(403);
    });

    test('a reader may not assign, and the stored assignee stays as it was', async () => {
        const chatName = await freshThread();
        const reader = await createTestUser(`reader-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Reader');
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${docId}/acl`, {
            add: [{ id: reader.email, read: true, write: false }],
        });
        expect((await assignAsOwner(chatName, ctx.bob.user.email)).status).toBe(200);

        const res = await patchAssignee(reader.sessionToken, ctx.alice.user.id, mountId, docId, chatName, null);

        expect(res.status).toBe(403);
        expect(await storedAssignee(chatName)).toBe(testRef(ctx.bob.user.id));
    });

    test('assigning a non-member email → 400', async () => {
        const res = await assignAsOwner(await freshThread(), 'stranger@nowhere.test');
        expect(res.status).toBe(400);
    });

    test('assign by address stores the member by id and shows up in the list', async () => {
        const chatName = await freshThread();
        const res = await assignAsOwner(chatName, ctx.bob.user.email.toUpperCase(), 'Fix header');
        expect(await assertJson<{ success: boolean }>(res)).toEqual({ success: true });

        const row = findOrFail(await listComments(), (r: CommentEntry) => r.chatName === chatName);
        expect(row.assignee).toBe(testRef(ctx.bob.user.id));
        // Client-posted title is cached on the comment row.
        expect(row.title).toBe('Fix header');
    });

    test('a real assignment records an "assigned" activity event with the card title', async () => {
        const chatName = await freshThread();
        expect((await assignAsOwner(chatName, ctx.bob.user.email, 'Fix header')).status).toBe(200);

        const row = findOrFail(await assignedEvents(), (e: FileEvent) => {
            const d = e.details;
            return !!d && 'assignee' in d && d.chatName === chatName;
        });
        expect(row.actor).toBe(testRef(ctx.alice.user.id));
        const details = row.details && 'assignee' in row.details ? row.details : null;
        expect(details?.assignee).toBe(testRef(ctx.bob.user.id));
        expect(details?.card).toBe('Fix header');
    });

    test('assignment notifies the assignee', async () => {
        const chatName = await freshThread();
        expect((await assignAsOwner(chatName, ctx.bob.user.email)).status).toBe(200);

        const tag = assignedTag(chatName);
        const notification = findOrFail(await notificationsFor(ctx.bob.user.id), (n: Notification) => n.tag === tag);
        expect(notification.type).toBe('assigned');
        expect(notification.title).toContain('assign-doc');
        expect(notification.actor).toBe(testRef(ctx.alice.user.id));
    });

    test('re-assigning the already-selected member is a no-op: no new event, no new notification', async () => {
        const chatName = await freshThread();
        expect((await assignAsOwner(chatName, ctx.bob.user.email)).status).toBe(200);
        const eventsBefore = (await assignedEvents()).length;
        const noticesBefore = await assignedNotices(ctx.bob.user.id, chatName);

        expect((await assignAsOwner(chatName, ctx.bob.user.email)).status).toBe(200);

        // File history has no dedupe window on this path, so a second write would show as a second row.
        expect((await assignedEvents()).length).toBe(eventsBefore);
        expect(await assignedNotices(ctx.bob.user.id, chatName)).toBe(noticesBefore);
        expect(await storedAssignee(chatName)).toBe(testRef(ctx.bob.user.id));
    });

    test('self-assign does not notify', async () => {
        const chatName = await freshThread();
        expect((await assignAsOwner(chatName, ctx.alice.user.email)).status).toBe(200);
        expect(await assignedNotices(ctx.alice.user.id, chatName)).toBe(0);
    });

    test('unassign clears and does not notify', async () => {
        const chatName = await freshThread();
        expect((await assignAsOwner(chatName, ctx.bob.user.email)).status).toBe(200);
        const noticesBefore = await assignedNotices(ctx.bob.user.id, chatName);
        const eventsBefore = (await assignedEvents()).length;

        expect((await assignAsOwner(chatName, null)).status).toBe(200);

        expect(await storedAssignee(chatName)).toBeNull();
        expect(await assignedNotices(ctx.bob.user.id, chatName)).toBe(noticesBefore);
        // Unassign stays silent in Recent Activity too — no new 'assigned' row.
        expect((await assignedEvents()).length).toBe(eventsBefore);
    });

    test('assigning an unregistered invitee succeeds and silently skips the notification', async () => {
        const chatName = await freshThread();
        const ghost = 'ghost-invitee@other.example';
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${docId}/acl`, {
            add: [{ id: ghost, read: true, write: false }],
        });

        expect((await assignAsOwner(chatName, ghost)).status).toBe(200);

        expect(await storedAssignee(chatName)).toBe(testRef(ghost));
        const assigned = findOrFail(await assignedEvents(), (e: FileEvent) => {
            const d = e.details;
            return !!d && 'assignee' in d && d.chatName === chatName;
        });
        expect(assigned.details && 'assignee' in assigned.details && assigned.details.assignee).toBe(testRef(ghost));
    });

    // The assignee hears of it once, as the assignment, so the watchers' copy skips them by who they are.
    test('an assignee who watches the document gets the assignment and no watcher notification', async () => {
        const token = ctx.alice.user.sessionToken;
        const doc = await drivePost<DrivePath>(token, ctx.alice.user.id, mountId, `folder/${rootId}/create/doc`, {
            fileName: 'assign-watcher',
        });
        await drivePut(token, ctx.alice.user.id, mountId, `path/${doc.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: true }],
        });
        const folder = findOrFail(
            await driveGet<DrivePath[]>(token, ctx.alice.user.id, mountId, `folder/${doc.id}`),
            (c: DrivePath) => c.name === 'chat',
        );
        const thread = await drivePost<DrivePath>(
            token,
            ctx.alice.user.id,
            mountId,
            `folder/${folder.id}/create/chat`,
            {
                fileName: 'watched',
            },
        );
        await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.alice.user.id}/${mountId}/path/${doc.id}/watch`, {
            method: 'POST',
        });

        const res = await patchAssignee(token, ctx.alice.user.id, mountId, doc.id, thread.name, ctx.bob.user.email);
        expect(res.status).toBe(200);
        await homeRelay.drainHomeDeliveries();

        const rows = await notificationsFor(ctx.bob.user.id);
        expect(rows.some((n) => n.type === 'assigned' && (n.tag ?? '').includes(doc.id))).toBe(true);
        expect(rows.some((n) => n.tag === `file-event:${ctx.alice.user.id}:${mountId}:${doc.id}`)).toBe(false);
    });

    test('a thread with no index row answers 404 to a status or assignee write, with no event and no notification', async () => {
        // A thread whose row is gone, as after a crash between making the thread and indexing it.
        const home = await getHome(ctx.alice.user.id);
        const threadName = await freshThread();
        await withCommentIndex(home.drive, mountId, docId, async (index) => {
            const others = (await index.list()).filter((row) => foldName(row.chatName) !== foldName(threadName));
            index.deleteRowsWithoutThread(new Set(others.map((row) => foldName(row.chatName))));
        });
        const eventsBefore = await allEvents();

        const assign = await assignAsOwner(threadName, ctx.bob.user.email);
        const status = await authedRequest(
            ctx.alice.user.sessionToken,
            `/collab/${ctx.alice.user.id}/${mountId}/${docId}/comments/${threadName}/status`,
            {
                method: 'PATCH',
                body: JSON.stringify({ status: 'resolved' }),
                headers: { 'Content-Type': 'application/json' },
            },
        );

        expect([assign.status, status.status]).toEqual([404, 404]);
        expect((await allEvents()).length).toBe(eventsBefore.length);
        expect(await assignedNotices(ctx.bob.user.id, threadName)).toBe(0);
    });

    test("a status change on the owner's drive tells the open tabs of the owner and of every member", async () => {
        const chatName = await freshThread();
        const home = await getHome(ctx.alice.user.id);
        const memberHome = await getHome(ctx.bob.user.id);
        const heard: SSEvent[] = [];
        const memberHeard: SSEvent[] = [];
        const listener = (event: SSEvent) => heard.push(event);
        const memberListener = (event: SSEvent) => memberHeard.push(event);
        const indexUpdates = (events: SSEvent[]) =>
            events.filter((event) => event.type === SSEventType.CHAT_COMMENT_INDEX_UPDATED).length;
        home.subscribeSSE(listener);
        memberHome.subscribeSSE(memberListener);
        try {
            await home.drive.setCommentStatus(mountId, docId, chatName, 'resolved', home.user);
            await home.drive.setCommentStatus(mountId, docId, chatName, 'open', home.user);
            // A member hears last, once the readers are resolved, so the owner's count is final by then.
            await eventually(
                async () => (indexUpdates(memberHeard) === 2 ? true : undefined),
                "the member's two comment index updates",
            );
        } finally {
            home.unsubscribeSSE(listener);
            memberHome.unsubscribeSSE(memberListener);
        }
        expect(indexUpdates(heard)).toBe(2);
        expect(indexUpdates(memberHeard)).toBe(2);
    });

    test('the owner writing to a path that does not exist gets a 404, with no write check in the way', async () => {
        const write = (field: string, body: object) =>
            authedRequest(
                ctx.alice.user.sessionToken,
                `/collab/${ctx.alice.user.id}/${mountId}/nonexistent-id/comments/no-thread.eigenchat/${field}`,
                {
                    method: 'PATCH',
                    body: JSON.stringify(body),
                    headers: { 'Content-Type': 'application/json' },
                },
            );
        const status = await write('status', { status: 'resolved' });
        const assignee = await write('assignee', { assignee: null });
        expect([status.status, assignee.status]).toEqual([404, 404]);
    });
});

// An assignee is someone who can read the document, matched by reference or by the address they hold today. Anything
// else gets one sentence, so a writer who is a guest learns nothing of who has an account.
describe('Comment assignee, who may be picked', () => {
    let ctx: TestContext;
    let mountId: string;
    let docId: string;
    const chatName = 'who-may.eigenchat';
    const NOT_A_MEMBER = 'Assignee is not a member of this document';

    beforeAll(async () => {
        ctx = await getTestContext();
        const alice = ctx.alice.user;
        mountId = await firstMountId(alice.sessionToken, alice.id);
        const root = await driveGet<DrivePath>(alice.sessionToken, alice.id, mountId, 'root');
        const doc = await drivePost<DrivePath>(alice.sessionToken, alice.id, mountId, `folder/${root.id}/create/doc`, {
            fileName: `who-may-${crypto.randomUUID()}`,
        });
        docId = doc.id;
        const children = await driveGet<DrivePath[]>(alice.sessionToken, alice.id, mountId, `folder/${docId}`);
        const chatFolder = findOrFail(children, (c: DrivePath) => c.name === 'chat');
        await drivePost<DrivePath>(alice.sessionToken, alice.id, mountId, `folder/${chatFolder.id}/create/chat`, {
            fileName: 'who-may',
        });
    });

    test('a guest who may write gets one sentence for a member and for an address nobody holds', async () => {
        const guest = await createTestGuest('Assign Probe');
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${docId}/acl`, {
            add: [{ id: guest.email, read: true, write: true }],
        });
        const ask = async (assignee: string) => {
            const res = await patchAssignee(guest.sessionToken, ctx.alice.user.id, mountId, docId, chatName, assignee);
            return { status: res.status, text: await res.text() };
        };
        const refused = { status: 400, text: expect.stringContaining(NOT_A_MEMBER) };
        expect(await ask(ctx.charlie.user.email)).toEqual(refused);
        expect(await ask(`nobody-${crypto.randomUUID()}@test.eigen.is`)).toEqual(refused);
    });

    test('a member and a guest on an international domain are picked in either spelling', async () => {
        await updateServerConfig({ memberDomains: { 'xn--mnchen-3ya.de': true } });
        const member = await createTestUser('zoe@xn--mnchen-3ya.de', 'testpassword123', 'Zoe Huber');
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${docId}/acl`, {
            add: [
                { id: member.id, read: true, write: false },
                { id: 'max@xn--kln-sna.example', read: true, write: false },
            ],
        });
        const home = await getHome(ctx.alice.user.id);
        for (const [typed, stored] of [
            ['Zoe@münchen.de', member.id],
            ['zoe@XN--MNCHEN-3YA.de', member.id],
            ['max@köln.example', 'max@köln.example'],
            ['max@xn--kln-sna.example', 'max@köln.example'],
        ]) {
            const token = ctx.alice.user.sessionToken;
            const assign = (value: string | null) =>
                patchAssignee(token, ctx.alice.user.id, mountId, docId, chatName, value);
            expect([typed, (await assign(typed)).status]).toEqual([typed, 200]);
            const row = await withCommentIndex(home.drive, mountId, docId, (index) => index.get(chatName));
            expect(row?.assignee).toBe(testRef(stored));
            await assertJson(await assign(null));
        }
    });

    test('a member who may write but not read is refused', async () => {
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${docId}/acl`, {
            add: [{ id: ctx.charlie.user.id, read: false, write: true }],
        });
        for (const assignee of [ctx.charlie.user.id, ctx.charlie.user.email]) {
            const res = await patchAssignee(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                docId,
                chatName,
                assignee,
            );
            expect({ assignee, status: res.status }).toEqual({ assignee, status: 400 });
        }
    });
});

describe('Assignment email', () => {
    let ctx: TestContext;
    let mountId: string;
    let rootId: string;
    let guest: TestUser;
    let otherGuest: TestUser;
    let teamOwner: string;
    let teamMountId: string;
    let mail: ReturnType<typeof catchMail>;

    function catchMail() {
        const spy = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        spy.mockClear();
        return spy;
    }

    function assignMailsTo(address: string): OutboundMail[] {
        return mail.mock.calls
            .map(([message]) => message)
            .filter(
                (message) =>
                    message.subject.includes('assigned you a ') &&
                    message.to.some((recipient) => recipient.address === address),
            );
    }

    function linkIn(message: OutboundMail): URL {
        return new URL(message.text.match(/https?:\/\/\S+/)?.[0] ?? '');
    }

    function bellTag(docId: string, chatName: string): string {
        return `assigned:${ctx.alice.user.id}:${mountId}:${docId}:${chatName}`;
    }

    async function setFlags(flags: { guestOnAssign?: boolean; userOnAssign?: boolean }): Promise<void> {
        const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ notifications: { email: flags } }),
        });
        expect(res.status).toBe(200);
    }

    // The limiter has no reset, so every test gets a document of its own.
    async function freshDoc(name: string, members: string[], cardCount = 1, type: 'doc' | 'stickies' = 'doc') {
        const token = ctx.alice.user.sessionToken;
        const ownerId = ctx.alice.user.id;
        const doc = await drivePost<DrivePath>(token, ownerId, mountId, `folder/${rootId}/create/${type}`, {
            fileName: name,
        });
        const children = await driveGet<DrivePath[]>(token, ownerId, mountId, `folder/${doc.id}`);
        const chatFolder = findOrFail(children, (c: DrivePath) => c.name === 'chat');
        const chatNames: string[] = [];
        for (let i = 0; i < cardCount; i++) {
            const chat = await drivePost<DrivePath>(token, ownerId, mountId, `folder/${chatFolder.id}/create/chat`, {
                fileName: `card-${i}`,
            });
            chatNames.push(chat.name);
        }
        await drivePut(token, ownerId, mountId, `path/${doc.id}/acl`, {
            add: members.map((id) => ({ id, read: true, write: true })),
        });
        return { docId: doc.id, chatName: chatNames[0], chatNames };
    }

    async function teamDocWithCard(name: string) {
        const token = ctx.alice.user.sessionToken;
        const root = await driveGet<DrivePath>(token, teamOwner, teamMountId, 'root');
        const doc = await drivePost<DrivePath>(token, teamOwner, teamMountId, `folder/${root.id}/create/doc`, {
            fileName: name,
        });
        const children = await driveGet<DrivePath[]>(token, teamOwner, teamMountId, `folder/${doc.id}`);
        const chatFolder = findOrFail(children, (c: DrivePath) => c.name === 'chat');
        const chat = await drivePost<DrivePath>(token, teamOwner, teamMountId, `folder/${chatFolder.id}/create/chat`, {
            fileName: 'card',
        });
        return { docId: doc.id, chatName: chat.name };
    }

    function assign(docId: string, chatName: string, assignee: string | null, title?: string, actor?: TestUser) {
        return patchAssignee(
            (actor ?? ctx.alice.user).sessionToken,
            ctx.alice.user.id,
            mountId,
            docId,
            chatName,
            assignee,
            title,
        );
    }

    beforeAll(async () => {
        ctx = await getTestContext();
        const { data: mounts } = await ctx.alice.api.drive({ ownerId: ctx.alice.user.id }).mounts.get();
        mountId = findOrFail(mounts ?? [], () => true).id;
        const top = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
        // A folder of this run's own, so a rerun's documents do not meet the names of the last run's.
        const root = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${top.id}`,
            {
                folderName: `run-${crypto.randomUUID()}`,
            },
        );
        rootId = root.id;
        guest = await createTestGuest('Assign Guest');
        otherGuest = await createTestGuest('Other Guest');

        const orgId = getServerConfig()?.orgId ?? '';
        // The team routes act on the session's active organization.
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });
        const teamId = await createTeam(ctx, orgId, 'Assign Mail Team');
        teamOwner = teamOwnerId(teamId);
        for (const member of [ctx.alice.user, ctx.bob.user, ctx.charlie.user]) {
            await addMember(ctx, teamId, member.id);
        }
        await addTeamMount(ctx, teamId, 'Assign Mail Drive');
        teamMountId = await firstMountId(ctx.alice.user.sessionToken, teamOwner);
    });

    beforeEach(async () => {
        await setFlags({ guestOnAssign: true, userOnAssign: false });
        mail = catchMail();
    });

    afterEach(async () => {
        mail.mockRestore();
        await setFlags({ guestOnAssign: true, userOnAssign: false });
    });

    test('a guest with an account gets one mail that opens the card, and a bell row', async () => {
        const { docId, chatName } = await freshDoc('mail-guest', [guest.email]);

        expect((await assign(docId, chatName, guest.email, 'Fix header')).status).toBe(200);

        const mails = assignMailsTo(guest.email);
        expect(mails).toHaveLength(1);
        const message = mails[0];
        expect(message.subject).toBe(`${ctx.alice.user.name} assigned you a task on "mail-guest"`);
        expect(message.from).toEqual({ name: ctx.alice.user.name, address: ctx.alice.user.email });
        expect(message.html).toContain('Fix header');
        expect(message.text).toContain('Fix header');

        const link = linkIn(message);
        expect(link.searchParams.get('chat')).toBe(chatName);
        expect(link.searchParams.get('email')).toBe(guest.email);
        expect(link.pathname).toContain(`/${ctx.alice.user.id}/${mountId}/${docId}`);
        // The HTML holds the same link, with its & escaped for the attribute.
        expect(message.html).toContain(`href="${link.toString().replaceAll('&', '&amp;')}"`);
        // The link is the shared pill, as in a share mail.
        expect(message.html).toContain('Open mail-guest →');

        const tag = bellTag(docId, chatName);
        expect((await notificationsFor(guest.id)).some((n) => n.tag === tag)).toBe(true);
    });

    test('on a Stickies board the mail and the bell call it a card, not a task', async () => {
        const { docId, chatName } = await freshDoc('mail-board', [guest.email], 1, 'stickies');

        expect((await assign(docId, chatName, guest.email, 'Print wristbands')).status).toBe(200);

        const mails = assignMailsTo(guest.email);
        expect(mails).toHaveLength(1);
        const message = mails[0];
        const title = `${ctx.alice.user.name} assigned you a card on "mail-board"`;
        expect(message.subject).toBe(title);
        expect(message.text).toStartWith(`${title}.`);
        expect(message.html).toContain('assigned you a card. Open it from the link below.');
        const tag = bellTag(docId, chatName);
        expect(findOrFail(await notificationsFor(guest.id), (n: Notification) => n.tag === tag).title).toBe(title);
    });

    test('a card with no title still gets its mail and link', async () => {
        const { docId, chatName } = await freshDoc('mail-no-title', [guest.email]);

        await assign(docId, chatName, guest.email);

        const mails = assignMailsTo(guest.email);
        expect(mails).toHaveLength(1);
        expect(linkIn(mails[0]).searchParams.get('chat')).toBe(chatName);
    });

    test('an address with no account on the ACL gets a mail and no notification, and the assignment stands', async () => {
        const ghost = `ghost-${crypto.randomUUID()}@external.com`;
        const { docId, chatName } = await freshDoc('mail-ghost', [ghost]);
        const relay = spyOn(homeRelay, 'pushToHomes');
        relay.mockClear();

        try {
            expect((await assign(docId, chatName, ghost, 'For the ghost')).status).toBe(200);
            expect(assignMailsTo(ghost)).toHaveLength(1);
            const tag = bellTag(docId, chatName);
            const told = relay.mock.calls.filter(
                ([, message]) => message.type === 'notification' && message.notification.tag === tag,
            );
            expect(told).toEqual([]);
        } finally {
            relay.mockRestore();
        }

        const rows = await assertJson<CommentEntry[]>(
            await authedRequest(
                ctx.alice.user.sessionToken,
                `/collab/${ctx.alice.user.id}/${mountId}/${docId}/comments`,
            ),
        );
        expect(findOrFail(rows, (r: CommentEntry) => r.chatName === chatName).assignee).toBe(testRef(ghost));
    });

    test('a registered user gets the bell and no mail, by default', async () => {
        const { docId, chatName } = await freshDoc('mail-user-default', [ctx.bob.user.email]);

        await assign(docId, chatName, ctx.bob.user.email);

        expect(assignMailsTo(ctx.bob.user.email)).toEqual([]);
        const tag = bellTag(docId, chatName);
        expect((await notificationsFor(ctx.bob.user.id)).some((n) => n.tag === tag)).toBe(true);
    });

    test('userOnAssign mails a registered user', async () => {
        await setFlags({ userOnAssign: true });
        const { docId, chatName } = await freshDoc('mail-user-on', [ctx.bob.user.email]);

        await assign(docId, chatName, ctx.bob.user.email);

        expect(assignMailsTo(ctx.bob.user.email)).toHaveLength(1);
    });

    test('with guestOnAssign off, neither a guest nor an address with no account gets a mail', async () => {
        await setFlags({ guestOnAssign: false, userOnAssign: true });
        const ghost = `ghost-${crypto.randomUUID()}@external.com`;
        const { docId, chatNames } = await freshDoc('mail-guest-off', [guest.email, ghost], 2);

        await assign(docId, chatNames[0], guest.email);
        await assign(docId, chatNames[1], ghost);

        expect(assignMailsTo(guest.email)).toEqual([]);
        expect(assignMailsTo(ghost)).toEqual([]);
    });

    test('a self-assign sends no mail', async () => {
        await setFlags({ userOnAssign: true });
        const { docId, chatName } = await freshDoc('mail-self', [guest.email]);

        await assign(docId, chatName, ctx.alice.user.email);

        expect(assignMailsTo(ctx.alice.user.email)).toEqual([]);
    });

    test('a self-assign by a guest sends no mail', async () => {
        const { docId, chatName } = await freshDoc('mail-self-guest', [guest.email]);

        expect((await assign(docId, chatName, guest.email, undefined, guest)).status).toBe(200);

        expect(assignMailsTo(guest.email)).toEqual([]);
    });

    test('an unassign sends no mail', async () => {
        const { docId, chatName } = await freshDoc('mail-unassign', [guest.email]);
        await assign(docId, chatName, guest.email);
        expect(assignMailsTo(guest.email)).toHaveLength(1);
        mail.mockClear();

        expect((await assign(docId, chatName, null)).status).toBe(200);

        expect(mail).not.toHaveBeenCalled();
    });

    test('picking the current assignee sends no mail, with the window free', async () => {
        const { docId, chatName } = await freshDoc('mail-current', [guest.email]);
        // The failed first mail frees the window, so only "nothing changed" can hold the second one back.
        mail.mockResolvedValueOnce(false);
        await assign(docId, chatName, guest.email);
        expect(assignMailsTo(guest.email)).toHaveLength(1);

        await assign(docId, chatName, guest.email);

        expect(assignMailsTo(guest.email)).toHaveLength(1);
    });

    test('a second card in the same document sends no second mail, another document does', async () => {
        const first = await freshDoc('mail-window-first', [guest.email], 2);
        const other = await freshDoc('mail-window-other', [guest.email]);

        await assign(first.docId, first.chatNames[0], guest.email);
        await assign(first.docId, first.chatNames[1], guest.email);
        expect(assignMailsTo(guest.email)).toHaveLength(1);

        await assign(other.docId, other.chatName, guest.email);
        const mails = assignMailsTo(guest.email);
        expect(mails).toHaveLength(2);
        expect(mails[1].subject).toContain('mail-window-other');
    });

    test('two people assigned in one document each get a mail', async () => {
        const { docId, chatNames } = await freshDoc('mail-two-people', [guest.email, otherGuest.email], 2);

        await assign(docId, chatNames[0], guest.email);
        await assign(docId, chatNames[1], otherGuest.email);

        expect(assignMailsTo(guest.email)).toHaveLength(1);
        expect(assignMailsTo(otherGuest.email)).toHaveLength(1);
    });

    test('a reassign back and forth on one card mails each person once', async () => {
        const { docId, chatName } = await freshDoc('mail-back-and-forth', [guest.email, otherGuest.email]);

        await assign(docId, chatName, guest.email);
        await assign(docId, chatName, otherGuest.email);
        await assign(docId, chatName, guest.email);

        expect(assignMailsTo(guest.email)).toHaveLength(1);
        expect(assignMailsTo(otherGuest.email)).toHaveLength(1);
    });

    test('a send that returns false frees the window, so the next assignment mails', async () => {
        const { docId, chatNames } = await freshDoc('mail-failed-send', [guest.email], 2);
        mail.mockResolvedValueOnce(false);

        await assign(docId, chatNames[0], guest.email);
        await assign(docId, chatNames[1], guest.email);

        expect(assignMailsTo(guest.email)).toHaveLength(2);
    });

    test('a guest actor mails like anyone', async () => {
        const { docId, chatName } = await freshDoc('mail-guest-actor', [guest.email, otherGuest.email]);

        expect((await assign(docId, chatName, otherGuest.email, 'From a guest', guest)).status).toBe(200);

        const mails = assignMailsTo(otherGuest.email);
        expect(mails).toHaveLength(1);
        const message = mails[0];
        expect(message.subject).toBe(`${guest.name} assigned you a task on "mail-guest-actor"`);
        expect(message.from).toEqual({ name: guest.name, address: guest.email });
    });

    test('a card title with markup is escaped in the HTML', async () => {
        const { docId, chatName } = await freshDoc('mail-escape', [guest.email]);

        await assign(docId, chatName, guest.email, '<b>Bold</b> move');

        const mails = assignMailsTo(guest.email);
        expect(mails).toHaveLength(1);
        const message = mails[0];
        expect(message.html).toContain('&lt;b&gt;Bold&lt;/b&gt; move');
        expect(message.html).not.toContain('<b>Bold');
        expect(message.text).toContain('<b>Bold</b> move');
    });

    test('an actor with no name shows as their address, in the mail and on the bell', async () => {
        const { docId, chatName } = await freshDoc('mail-no-name', [guest.email]);
        const home = await getHome(ctx.alice.user.id);

        await home.drive.assignComment(mountId, docId, chatName, guest.email, { ...home.user, name: '' });

        const mails = assignMailsTo(guest.email);
        expect(mails).toHaveLength(1);
        const message = mails[0];
        const title = `${ctx.alice.user.email} assigned you a task on "mail-no-name"`;
        expect(message.subject).toBe(title);
        const tag = bellTag(docId, chatName);
        expect(findOrFail(await notificationsFor(guest.id), (n: Notification) => n.tag === tag).title).toBe(title);
    });

    test('a home that cannot take the notification does not stop the mail or the assignment', async () => {
        const { docId, chatName } = await freshDoc('mail-relay-throws', [guest.email]);
        const refusal = spyOn(await getHome(guest.id), 'notify').mockImplementation(() => {
            throw new Error('home held');
        });
        const errors = spyOn(console, 'error').mockImplementation(() => {});

        try {
            expect((await assign(docId, chatName, guest.email)).status).toBe(200);
            expect(assignMailsTo(guest.email)).toHaveLength(1);
            expect(refusal).toHaveBeenCalled();
        } finally {
            errors.mockRestore();
            refusal.mockRestore();
        }
    });

    test('a mail that fails does not touch the assignment or the bell', async () => {
        const { docId, chatName } = await freshDoc('mail-rejected', [guest.email]);
        mail.mockRejectedValueOnce(new Error('relay down'));

        expect((await assign(docId, chatName, guest.email)).status).toBe(200);

        expect(assignMailsTo(guest.email)).toHaveLength(1);
        const tag = bellTag(docId, chatName);
        expect((await notificationsFor(guest.id)).some((n) => n.tag === tag)).toBe(true);
    });

    test('a relay that never answers does not hold the response', async () => {
        const { docId, chatName } = await freshDoc('mail-slow', [guest.email]);
        mail.mockImplementationOnce(() => new Promise(() => {}));

        expect((await assign(docId, chatName, guest.email)).status).toBe(200);

        expect(assignMailsTo(guest.email)).toHaveLength(1);
    });

    test('a team member assigning another member mails a link into the team drive, from the actor', async () => {
        await setFlags({ userOnAssign: true });
        const { docId, chatName } = await teamDocWithCard('team-mail');

        const res = await patchAssignee(
            ctx.bob.user.sessionToken,
            teamOwner,
            teamMountId,
            docId,
            chatName,
            ctx.charlie.user.email,
        );
        expect(res.status).toBe(200);

        const mails = assignMailsTo(ctx.charlie.user.email);
        expect(mails).toHaveLength(1);
        expect(mails[0].from).toEqual({ name: ctx.bob.user.name, address: ctx.bob.user.email });
        expect(linkIn(mails[0]).pathname).toContain(`/${teamOwner}/${teamMountId}/${docId}`);
    });
});
