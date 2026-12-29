import { beforeAll, describe, expect, test } from 'bun:test';
import { MAILBOX_INBOX, MAILBOX_TRASH } from '@workspace/lib/constants/mailboxes';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { CalendarEvent, CalendarItem } from '@workspace/lib/types/calendar';
import type { ChatMessage } from '@workspace/lib/types/chat';
import type { DriveCopyResult, DrivePath } from '@workspace/lib/types/drive';
import { mailboxRows } from '../mail-test-helpers';
import type { TestUser } from '../setup';
import {
    app,
    assertJson,
    authedRequest,
    call,
    chatGet,
    chatPost,
    driveCopy,
    driveGet,
    driveGetList,
    driveMove,
    drivePost,
    driveUpload,
    getTestContext,
} from '../setup';

// Bob's data, which Alice attacks, and the few paths of her own she attacks it from.
type Fixture = {
    mountId: string;
    folderId: string;
    fileIds: string[];
    docId: string;
    chatId: string;
    chatMessageId: string;
    mailIds: string[];
    calId: string;
    eventId: string;
    aliceRootId: string;
    aliceFileId: string;
    aliceCalId: string;
};

// A request on a route, its params filled from the fixture under the owner the test names.
type Probe = {
    route: string;
    query?: string;
    body?: (f: Fixture, alice: TestUser) => object;
    status: number;
    // A bulk route's answer: every id skipped as gone.
    skipsAll?: boolean;
};

const FROM = Date.UTC(2026, 2, 12) / 1000;
const TO = FROM + 86_400;

// Bob's mail, calendar, chat, comment and search routes and his lists of shared files, each called by Alice with Bob's own ids under Bob's :ownerId.
const ON_ANOTHER_OWNER: Probe[] = [
    { route: 'GET /mail/:ownerId/export', status: 403 },
    { route: 'POST /mail/:ownerId/mailboxes', body: () => ({ name: 'Not yours' }), status: 403 },
    { route: 'GET /mail/:ownerId/mailbox/:mailboxPath', status: 403 },
    { route: 'PUT /mail/:ownerId/mailbox/:mailboxPath', body: () => ({ name: 'Not yours' }), status: 403 },
    { route: 'DELETE /mail/:ownerId/mailbox/:mailboxPath', status: 403 },
    { route: 'GET /mail/:ownerId/message/:id', status: 403 },
    { route: 'GET /mail/:ownerId/message/:id/download', status: 403 },
    { route: 'GET /mail/:ownerId/message/:id/attachment/:index/:fileName', status: 403 },
    { route: 'GET /mail/:ownerId/message/:id/attachment/:index/embed/:fileName', status: 403 },
    { route: 'GET /mail/:ownerId/message/:id/attachment/:index/preview/eml', status: 403 },
    { route: 'GET /mail/:ownerId/message/:id/attachment/:index/preview/ics', status: 403 },
    { route: 'GET /mail/:ownerId/message/:id/attachment/:index/preview/text', status: 403 },
    { route: 'GET /mail/:ownerId/message/:id/attachment/:index/preview/vcard', status: 403 },
    { route: 'PUT /mail/:ownerId/message/flags', body: (f) => ({ ids: f.mailIds, flagged: true }), status: 403 },
    {
        route: 'PUT /mail/:ownerId/message/move',
        body: (f) => ({ ids: f.mailIds, mailbox: MAILBOX_TRASH }),
        status: 403,
    },
    { route: 'POST /mail/:ownerId/message/delete', body: (f) => ({ ids: f.mailIds }), status: 403 },
    { route: 'PUT /mail/:ownerId/message/draft', body: () => ({ mail: { subject: 'Not yours' } }), status: 403 },
    { route: 'POST /mail/:ownerId/message/draft/attachment', status: 403 },
    {
        route: 'POST /mail/:ownerId/message/draft/attachment-from-drive',
        body: (f, alice) => ({ sourceOwnerId: alice.id, sourceMountId: f.mountId, sourcePathId: f.aliceFileId }),
        status: 403,
    },
    {
        route: 'POST /mail/:ownerId/message/send',
        body: (_, alice) => ({
            mail: {
                subject: 'Sent as another',
                text: 'x',
                to: { value: [{ address: alice.email, name: '' }], text: alice.email },
            },
        }),
        status: 403,
    },
    {
        route: 'POST /mail/:ownerId/message/:id/attachments/save-to-drive',
        body: (f, alice) => ({
            indexes: [0],
            targetOwnerId: alice.id,
            targetMountId: f.mountId,
            targetParentId: f.aliceRootId,
        }),
        status: 403,
    },
    {
        route: 'POST /mail/:ownerId/import-from-drive',
        body: (f, alice) => ({ sourceOwnerId: alice.id, sourceMountId: f.mountId, sourcePathId: f.aliceFileId }),
        status: 403,
    },
    { route: 'GET /calendar/:ownerId/calendars', status: 403 },
    { route: 'POST /calendar/:ownerId/calendars', body: () => ({ name: 'Not yours' }), status: 403 },
    { route: 'PUT /calendar/:ownerId/calendars/:calId', body: () => ({ name: 'Renamed' }), status: 403 },
    { route: 'DELETE /calendar/:ownerId/calendars/:calId', status: 403 },
    { route: 'GET /calendar/:ownerId/calendars/:calId/access', status: 403 },
    { route: 'GET /calendar/:ownerId/event-range/:from/:to', status: 403 },
    { route: 'GET /calendar/:ownerId/calendars/:calId/event-range/:from/:to', status: 403 },
    { route: 'GET /calendar/:ownerId/calendars/:calId/events/:id', status: 403 },
    {
        route: 'POST /calendar/:ownerId/calendars/:calId/events',
        body: () => ({
            title: 'Not yours',
            startTime: new Date(FROM * 1000),
            endTime: new Date(TO * 1000),
            allDay: false,
        }),
        status: 403,
    },
    { route: 'PUT /calendar/:ownerId/calendars/:calId/events/:id', body: () => ({ title: 'Renamed' }), status: 403 },
    { route: 'DELETE /calendar/:ownerId/calendars/:calId/events/:id', status: 403 },
    {
        route: 'PUT /calendar/:ownerId/calendars/:calId/events/:id/move',
        body: (f) => ({ targetCalendarId: f.calId }),
        status: 403,
    },
    {
        route: 'PUT /calendar/:ownerId/calendars/:calId/events/:id/rsvp',
        body: () => ({ status: 'declined' }),
        status: 403,
    },
    { route: 'GET /calendar/:ownerId/shared', status: 403 },
    { route: 'PUT /calendar/:ownerId/shared/:id', body: () => ({ visible: false }), status: 403 },
    { route: 'DELETE /calendar/:ownerId/shared/:id', status: 403 },
    {
        route: 'POST /calendar/:ownerId/import-from-drive',
        body: (f, alice) => ({
            sourceOwnerId: alice.id,
            sourceMountId: f.mountId,
            sourcePathId: f.aliceFileId,
            calendarId: f.calId,
        }),
        status: 403,
    },
    { route: 'GET /chat/:ownerId/rooms/by-members', query: 'members=charlie@test.eigen.is', status: 403 },
    {
        route: 'POST /chat/:ownerId/:mountId/rooms',
        body: () => ({ fileName: 'Not yours', members: ['charlie@test.eigen.is'] }),
        status: 403,
    },
    { route: 'GET /chat/:ownerId/:mountId/:chatId/messages', status: 403 },
    { route: 'POST /chat/:ownerId/:mountId/:chatId/messages', body: () => ({ content: 'Not yours' }), status: 403 },
    {
        route: 'PATCH /chat/:ownerId/:mountId/:chatId/messages/:messageId',
        body: () => ({ content: 'Rewritten' }),
        status: 403,
    },
    { route: 'DELETE /chat/:ownerId/:mountId/:chatId/messages/:messageId', status: 403 },
    {
        route: 'POST /chat/:ownerId/:mountId/:chatId/invite',
        body: (_, alice) => ({ member: alice.email }),
        status: 403,
    },
    { route: 'GET /collab/:ownerId/:mountId/:pathId/comments', status: 403 },
    { route: 'GET /collab/:ownerId/:mountId/:pathId/comments/search', query: 'q=canary', status: 403 },
    {
        route: 'PATCH /collab/:ownerId/:mountId/:pathId/comments/:chatName/status',
        body: () => ({ status: 'resolved' }),
        status: 403,
    },
    {
        route: 'PATCH /collab/:ownerId/:mountId/:pathId/comments/:chatName/assignee',
        body: () => ({ assignee: null }),
        status: 403,
    },
    { route: 'GET /drive/:ownerId/shared/by-me', status: 403 },
    { route: 'GET /drive/:ownerId/shared/with-me', status: 403 },
];

// The routes under an :ownerId the table above leaves out, each with where its refusal is proven or why it has none.
const NOT_IN_THE_TABLE: Record<string, string> = {
    'GET /mail/:ownerId/mailboxes': 'mail/mail.test.ts: ownerId spoofing is rejected with 403',
    'POST /mail/:ownerId/import': "mail/mail-transfer-routes.test.ts: bob cannot import into alice's mailbox",
    'POST /calendar/:ownerId/import': 'calendar/calendar-transfer-routes.test.ts: the cross-home import',
    'POST /calendar/:ownerId/export': 'calendar/calendar-transfer-routes.test.ts: the cross-home export',
    'GET /calendar/:ownerId/shared-with-me': "answers only the caller's own shares of that owner, by design",
    'GET /search/:ownerId': "search/search.test.ts: searching another user's ownerId is rejected with 403",
    'GET /collab/:ownerId/:mountId/:pathId/info':
        'collab/collab.test.ts: info endpoint denies access without read permission',
    'GET /collab/:ownerId/:mountId/:pathId/state': 'collab/collab-state-route.test.ts: 403 for a signed-in non-member',
};

// Bob's ids on Alice's own routes name nothing there: a bulk route skips them, and the rest answers not found, or no
// write permission where it asks that first.
const NOT_FOUND = 404;
const ON_OWN_ROUTES: Probe[] = [
    { route: 'GET /mail/:ownerId/message/:id', status: NOT_FOUND },
    { route: 'GET /mail/:ownerId/message/:id/download', status: NOT_FOUND },
    { route: 'GET /mail/:ownerId/message/:id/attachment/:index/:fileName', status: NOT_FOUND },
    {
        route: 'PUT /mail/:ownerId/message/flags',
        body: (f) => ({ ids: f.mailIds, flagged: true }),
        status: 200,
        skipsAll: true,
    },
    {
        route: 'PUT /mail/:ownerId/message/move',
        body: (f) => ({ ids: f.mailIds, mailbox: MAILBOX_TRASH }),
        status: 200,
        skipsAll: true,
    },
    { route: 'POST /mail/:ownerId/message/delete', body: (f) => ({ ids: f.mailIds }), status: 200, skipsAll: true },
    {
        route: 'POST /mail/:ownerId/message/:id/attachments/save-to-drive',
        body: (f, alice) => ({
            indexes: [0],
            targetOwnerId: alice.id,
            targetMountId: f.mountId,
            targetParentId: f.aliceRootId,
        }),
        status: NOT_FOUND,
    },
    { route: 'GET /calendar/:ownerId/calendars/:calId/events/:id', status: NOT_FOUND },
    {
        route: 'PUT /calendar/:ownerId/calendars/:calId/events/:id',
        body: () => ({ title: 'Renamed' }),
        status: NOT_FOUND,
    },
    // A delete of an event that is not there is done already.
    { route: 'DELETE /calendar/:ownerId/calendars/:calId/events/:id', status: 200 },
    {
        route: 'PUT /calendar/:ownerId/calendars/:calId/events/:id/move',
        body: (f) => ({ targetCalendarId: f.aliceCalId }),
        status: NOT_FOUND,
    },
    {
        route: 'POST /calendar/:ownerId/calendars/:calId/events',
        body: () => ({
            title: 'Planted',
            startTime: new Date(FROM * 1000),
            endTime: new Date(TO * 1000),
            allDay: false,
        }),
        status: NOT_FOUND,
    },
    { route: 'PUT /calendar/:ownerId/calendars/:calId', body: () => ({ name: 'Renamed' }), status: NOT_FOUND },
    { route: 'DELETE /calendar/:ownerId/calendars/:calId', status: NOT_FOUND },
    {
        route: 'PUT /calendar/:ownerId/calendars/:calId/events/:id/rsvp',
        body: () => ({ status: 'declined' }),
        status: NOT_FOUND,
    },
    { route: 'GET /chat/:ownerId/:mountId/:chatId/messages', status: NOT_FOUND },
    { route: 'POST /chat/:ownerId/:mountId/:chatId/messages', body: () => ({ content: 'Planted' }), status: 403 },
    {
        route: 'PATCH /chat/:ownerId/:mountId/:chatId/messages/:messageId',
        body: () => ({ content: 'Rewritten' }),
        status: 403,
    },
    { route: 'DELETE /chat/:ownerId/:mountId/:chatId/messages/:messageId', status: 403 },
    { route: 'GET /collab/:ownerId/:mountId/:pathId/state', status: NOT_FOUND },
    { route: 'GET /collab/:ownerId/:mountId/:pathId/comments', status: NOT_FOUND },
    {
        route: 'POST /drive/:ownerId/:mountId/path/delete',
        body: (f) => ({ ids: f.fileIds }),
        status: 200,
        skipsAll: true,
    },
    {
        route: 'PUT /drive/:ownerId/:mountId/path/move',
        body: (f) => ({ ids: f.fileIds, targetParentId: f.aliceRootId }),
        status: 200,
        skipsAll: true,
    },
    {
        route: 'POST /drive/:ownerId/:mountId/trash/restore',
        body: (f) => ({ ids: f.fileIds }),
        status: 200,
        skipsAll: true,
    },
    {
        route: 'POST /drive/:ownerId/:mountId/trash/delete',
        body: (f) => ({ ids: f.fileIds }),
        status: 200,
        skipsAll: true,
    },
];

let alice: TestUser;
let bob: TestUser;
let charlie: TestUser;
let f: Fixture;

function urlOf(probe: Probe, ownerId: string): string {
    const path = probe.route.split(' ')[1];
    const params: Record<string, string> = {
        ownerId,
        mountId: f.mountId,
        mailboxPath: MAILBOX_INBOX,
        id: path.startsWith('/mail/') ? f.mailIds[0] : f.eventId,
        index: '0',
        fileName: 'part.txt',
        calId: f.calId,
        from: `${FROM}`,
        to: `${TO}`,
        chatId: f.chatId,
        messageId: f.chatMessageId,
        pathId: f.docId,
        chatName: 'thread.eigenchat',
    };
    const url = path.replace(/:(\w+)/g, (_, name: string) => params[name]);
    return probe.query ? `${url}?${probe.query}` : url;
}

function send(probe: Probe, ownerId: string): Promise<Response> {
    const method = probe.route.split(' ')[0];
    if (probe.route.endsWith('/draft/attachment')) {
        const form = new FormData();
        form.append('file', new File(['x'], 'planted.txt', { type: 'text/plain' }));
        return authedRequest(alice.sessionToken, urlOf(probe, ownerId), { method, body: form });
    }
    return call(alice, method, urlOf(probe, ownerId), probe.body?.(f, alice));
}

async function deliver(to: TestUser, subject: string): Promise<string> {
    const eml = ['From: sender@external.com', `To: ${to.email}`, `Subject: ${subject}`, '', subject].join('\r\n');
    const res = await app.handle(
        new Request(`http://localhost/mail/deliver/${to.email}`, {
            method: 'POST',
            headers: { 'Content-Type': 'message/rfc822' },
            body: new TextEncoder().encode(eml),
        }),
    );
    expect(res.status).toBe(200);
    return res.text();
}

// What Bob sees of everything Alice attacked, read as Bob.
async function bobsData(): Promise<unknown> {
    const token = bob.sessionToken;
    const inbox = await mailboxRows(await authedRequest(token, `/mail/${bob.id}/mailbox/${MAILBOX_INBOX}`));
    const event = await assertJson<CalendarEvent>(
        await authedRequest(token, `/calendar/${bob.id}/calendars/${f.calId}/events/${f.eventId}`),
    );
    const folder = await driveGetList(token, bob.id, f.mountId, `folder/${f.folderId}`);
    const trash = await driveGetList(token, bob.id, f.mountId, 'trash');
    const chat = await chatGet<ChatMessage[]>(token, bob.id, f.mountId, `${f.chatId}/messages`);
    const doc = await driveGet<DrivePath>(token, bob.id, f.mountId, `path/${f.docId}`);
    return {
        mail: inbox.map(({ id, isRead, isFlagged, mailbox }) => ({ id, isRead, isFlagged, mailbox })),
        calendars: (await assertJson<CalendarItem[]>(await authedRequest(token, `/calendar/${bob.id}/calendars`))).map(
            ({ id, name }) => ({ id, name }),
        ),
        event: { title: event.title, startTime: event.startTime, status: event.status },
        folder: folder
            .map(({ id, name, size, acl }) => ({ id, name, size, acl }))
            .sort((a, b) => a.id.localeCompare(b.id)),
        trash: trash.map(({ id }) => id),
        chat: chat.map(({ id, content }) => ({ id, content })),
        doc: { id: doc.id, name: doc.name, trashedAt: doc.trashedAt },
    };
}

let before: unknown;

beforeAll(async () => {
    const ctx = await getTestContext();
    alice = ctx.alice.user;
    bob = ctx.bob.user;
    charlie = ctx.charlie.user;
    const token = bob.sessionToken;
    const mountId = 'default';
    const root = await driveGet<DrivePath>(token, bob.id, mountId, 'root');
    const folder = await drivePost(token, bob.id, mountId, `folder/${root.id}`, { folderName: 'Canary' });
    const fileIds: string[] = [];
    for (const name of ['one.txt', 'two.txt']) {
        fileIds.push((await driveUpload(token, bob.id, mountId, folder.id, new File([name], name))).id);
    }
    const doc = await drivePost(token, bob.id, mountId, `folder/${root.id}/create/doc`, { fileName: 'Canary Doc' });
    const chat = await drivePost(token, bob.id, mountId, `folder/${root.id}/create/chat`, { fileName: 'Canary Room' });
    const message = await chatPost<ChatMessage>(token, bob.id, mountId, `${chat.id}/messages`, { content: 'Canary' });
    const mailIds = [await deliver(bob, 'Canary one'), await deliver(bob, 'Canary two')];
    const calendarsOf = async (user: TestUser) =>
        assertJson<CalendarItem[]>(await authedRequest(user.sessionToken, `/calendar/${user.id}/calendars`));
    const [calendar] = await calendarsOf(bob);
    const event = await assertJson<CalendarEvent>(
        await call(bob, 'POST', `/calendar/${bob.id}/calendars/${calendar.id}/events`, {
            title: 'Canary',
            startTime: new Date(FROM * 1000 + 36_000_000),
            endTime: new Date(FROM * 1000 + 39_600_000),
            allDay: false,
        }),
    );
    const aliceRoot = await driveGet<DrivePath>(alice.sessionToken, alice.id, mountId, 'root');
    const aliceFile = await driveUpload(
        alice.sessionToken,
        alice.id,
        mountId,
        aliceRoot.id,
        new File(['a'], 'own.txt'),
    );
    const [aliceCalendar] = await calendarsOf(alice);
    f = {
        mountId,
        folderId: folder.id,
        fileIds,
        docId: doc.id,
        chatId: chat.id,
        chatMessageId: message.id,
        mailIds,
        calId: calendar.id,
        eventId: event.id,
        aliceRootId: aliceRoot.id,
        aliceFileId: aliceFile.id,
        aliceCalId: aliceCalendar.id,
    };
    before = await bobsData();
});

describe("another owner's routes, called with that owner's ids", () => {
    for (const probe of ON_ANOTHER_OWNER) {
        test(`${probe.route} answers ${probe.status}`, async () => {
            expect((await send(probe, bob.id)).status).toBe(probe.status);
        });
    }

    test('every mail, calendar, chat, comment, search and shared-files route under an :ownerId is in the table or named', () => {
        const owned = app.routes
            .map(({ method, path }) => `${method} ${path}`)
            .filter((route) =>
                /^\w+ \/(?:(?:mail|calendar|chat|collab|search)\/:ownerId|drive\/:ownerId\/shared)\b/.test(route),
            );
        const listed = [...ON_ANOTHER_OWNER.map((probe) => probe.route), ...Object.keys(NOT_IN_THE_TABLE)];
        expect(owned.toSorted()).toEqual(listed.toSorted());
    });
});

describe("another owner's ids on the caller's own routes", () => {
    for (const probe of ON_OWN_ROUTES) {
        test(`${probe.route} answers ${probe.status}`, async () => {
            const res = await send(probe, alice.id);
            expect(res.status).toBe(probe.status);
            if (probe.skipsAll) expect(await assertJson<BulkResult>(res)).toEqual({ failed: [] });
        });
    }

    test('a copy of them fails each and makes nothing', async () => {
        const to = { targetOwnerId: alice.id, targetMountId: f.mountId, targetParentId: f.aliceRootId };
        const res = await driveCopy(alice.sessionToken, alice.id, f.mountId, f.fileIds, to);
        const { copies, failed } = await assertJson<DriveCopyResult>(res);
        expect(copies).toEqual([]);
        expect(failed.map(({ id }) => id)).toEqual(f.fileIds);
    });

    test('a copy or a move into their folder, named under the caller or another owner, fails and writes nothing', async () => {
        for (const targetOwnerId of [alice.id, charlie.id]) {
            const to = { targetOwnerId, targetMountId: f.mountId, targetParentId: f.folderId };
            const res = await driveCopy(alice.sessionToken, alice.id, f.mountId, [f.aliceFileId], to);
            const { copies, failed } = await assertJson<DriveCopyResult>(res);
            expect(copies).toEqual([]);
            expect(failed.map(({ id }) => id)).toEqual([f.aliceFileId]);
        }
        const moved = await driveMove(alice.sessionToken, alice.id, f.mountId, [f.aliceFileId], f.folderId);
        expect((await assertJson<BulkResult>(moved)).failed.map(({ id }) => id)).toEqual([f.aliceFileId]);
        expect(
            (await driveGet<DrivePath>(alice.sessionToken, alice.id, f.mountId, `path/${f.aliceFileId}`)).parentId,
        ).toBe(f.aliceRootId);
    });
});

// Sends every attack itself, so it holds in any test order.
test("after every attack, the victim's mail, calendar, files, chat and document read back unchanged", async () => {
    for (const probe of ON_ANOTHER_OWNER) await send(probe, bob.id);
    for (const probe of ON_OWN_ROUTES) await send(probe, alice.id);
    const own = { targetOwnerId: alice.id, targetMountId: f.mountId, targetParentId: f.aliceRootId };
    await driveCopy(alice.sessionToken, alice.id, f.mountId, f.fileIds, own);
    for (const targetOwnerId of [alice.id, charlie.id]) {
        const into = { targetOwnerId, targetMountId: f.mountId, targetParentId: f.folderId };
        await driveCopy(alice.sessionToken, alice.id, f.mountId, [f.aliceFileId], into);
    }
    await driveMove(alice.sessionToken, alice.id, f.mountId, [f.aliceFileId], f.folderId);
    expect(await bobsData()).toEqual(before);
});
