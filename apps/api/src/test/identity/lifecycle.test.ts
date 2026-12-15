import type { Mock } from 'bun:test';
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { CalendarEvent, CalendarEventOccurrence, CalendarItem } from '@workspace/lib/types/calendar';
import type { ChatMessage, CommentEntry } from '@workspace/lib/types/chat';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { DriveACL } from '@workspace/lib/types/drive-access';
import { isReference } from '@workspace/lib/types/drive-access';
import type { Notification } from '@workspace/lib/types/notification';
import { referenceOf } from '@workspace/lib/types/owner';
import { formatMention } from '@workspace/lib/validation';
import { getServerConfig } from '../../lib/config/server-config';
import { getHome } from '../../lib/home';
import { pushToHomes } from '../../lib/home/home-relay';
import * as mailer from '../../lib/mailer/mailer';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import { davRequest } from '../dav-test-helpers';
import { testRef } from '../reference-test-helpers';
import type { TestUser } from '../setup';
import {
    addMember,
    assertJson,
    call,
    createTeam,
    createTestGuest,
    createTestUser,
    driveGet,
    drivePost,
    eventually,
    findOrFail,
    firstMountId,
    getTestContext,
} from '../setup';

const PASSWORD = 'testpassword123';

// One world, built once through the routes: Bob owns it, Anna and Gus take part, and then Anna is deleted and new Anna
// takes her address. A phone adds Anna's address to one of Bob's events between the two. A test that changes the
// world works on things of its own (the second chat, the folder to unshare), so the tests run in any order.
let bob: TestUser;
let anna: TestUser;
let gus: TestUser;
let newAnna: TestUser;
let mountId: string;
let rootId: string;
let teamId: string;
let folder: DrivePath;
let toUnshare: DrivePath;
let file: DrivePath;
let chatId: string;
let annasMessage: ChatMessage;
let gusMessage: ChatMessage;
let mentionMessage: ChatMessage;
let rejoinChatId: string;
let rejoinMessage: ChatMessage;
let whisper: ChatMessage;
let card: { docId: string; chatName: string };
let calendarId: string;
let meeting: CalendarEvent;
let standUp: CalendarEvent;

// Every address a mail went to with the mail's subject, in order, and where each phase began.
const mailed: { to: string; subject: string }[] = [];
let sent: Mock<typeof mailer.sendMail>;
let mailedBeforeDelete: number;
let mailedBeforeNewAnna: number;

const drivePath = (pathId: string, rest = '') => `/drive/${bob.id}/${mountId}/path/${pathId}${rest}`;
const chatPath = (rest: string, chat = chatId) => `/chat/${bob.id}/${mountId}/${chat}/messages${rest}`;
const eventsUrl = () => `/calendar/${bob.id}/calendars/${calendarId}/events`;
const mention = (value: string) => formatMention(testRef(value));
const mailsTo = (address: string, since = 0) => mailed.slice(since).filter((mail) => mail.to === address).length;
// Mails to an address about one of old Anna's events: new Anna, who has her address, is invited to her own lunch.
const mailsAbout = (address: string, title: string, since: number) =>
    mailed.slice(since).filter((mail) => mail.to === address && mail.subject.includes(title)).length;

async function share(pathId: string, ...people: string[]): Promise<void> {
    const add = people.map((id) => ({ id, read: true, write: true }));
    await assertJson(await call(bob, 'PUT', drivePath(pathId, '/acl'), { add }));
}

async function aclOf(pathId: string): Promise<DriveACL[] | null> {
    return (await driveGet<DrivePath>(bob.sessionToken, bob.id, mountId, `path/${pathId}`)).acl;
}

async function canRead(user: TestUser, pathId: string): Promise<boolean> {
    return (await assertJson<{ canRead: boolean }>(await call(user, 'GET', drivePath(pathId, '/permissions')))).canRead;
}

async function sharedWithMe(user: TestUser): Promise<string[]> {
    return (await assertJson<DrivePath[]>(await call(user, 'GET', `/drive/${user.id}/shared/with-me`))).map(
        (p) => p.id,
    );
}

async function noticesOf(user: TestUser): Promise<Notification[]> {
    return assertJson<Notification[]>(await call(user, 'GET', `/notifications/${user.id}`));
}

async function messagesFor(user: TestUser, chat = chatId): Promise<ChatMessage[]> {
    return assertJson<ChatMessage[]>(await call(user, 'GET', chatPath('', chat)));
}

async function commentRows(): Promise<CommentEntry[]> {
    return assertJson<CommentEntry[]>(await call(bob, 'GET', `/collab/${bob.id}/${mountId}/${card.docId}/comments`));
}

async function eventsOf(user: TestUser): Promise<CalendarEventOccurrence[]> {
    const from = Date.parse('2027-01-01T00:00:00Z') / 1000;
    const to = Date.parse('2028-01-01T00:00:00Z') / 1000;
    return assertJson(await call(user, 'GET', `/calendar/${user.id}/event-range/${from}/${to}`));
}

async function createEvent(title: string, attendees: readonly string[]): Promise<CalendarEvent> {
    return assertJson<CalendarEvent>(
        await call(bob, 'POST', eventsUrl(), {
            title,
            startTime: new Date('2027-06-01T09:00:00Z'),
            endTime: new Date('2027-06-01T10:00:00Z'),
            allDay: false,
            data: { attendees: attendees.map((email) => ({ email, status: 'pending', role: 'required' })) },
        }),
    );
}

// Gus is the last guest on every event, so once his mail went out, the fan-out has decided for everyone before him.
async function gusMailedAgain(since: number): Promise<void> {
    await eventually(async () => mailsTo(gus.email, since) || undefined, 'the mail to Gus');
}

const createDoc = (fileName: string) =>
    drivePost<DrivePath>(bob.sessionToken, bob.id, mountId, `folder/${rootId}/create/doc`, { fileName });

// A card on a document of Bob's, with its thread.
async function docWithCard(): Promise<{ docId: string; chatName: string }> {
    const doc = await createDoc('Plan');
    const children = await driveGet<DrivePath[]>(bob.sessionToken, bob.id, mountId, `folder/${doc.id}`);
    const chatFolder = findOrFail(children, (child) => child.name === 'chat');
    const thread = await drivePost<DrivePath>(
        bob.sessionToken,
        bob.id,
        mountId,
        `folder/${chatFolder.id}/create/chat`,
        {
            fileName: 'card',
        },
    );
    return { docId: doc.id, chatName: thread.name };
}

// Bob's phone fetches the stand-up and stores it back with Anna's address on a line of its own, ahead of Gus's line,
// the only guest line there is.
async function phoneAddsAnna(): Promise<void> {
    const path = `/dav/calendars/${bob.id}/${calendarId}/${standUp.uri}`;
    const stored = await (await davRequest('GET', path, { email: bob.email })).text();
    const lines = stored.split('\r\n');
    lines.splice(
        lines.findIndex((line) => line.startsWith('ATTENDEE')),
        0,
        `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${anna.email}`,
    );
    const res = await davRequest('PUT', path, {
        email: bob.email,
        headers: { 'Content-Type': 'text/calendar; charset=utf-8' },
        body: lines.join('\r\n'),
    });
    expect(res.status).toBeLessThan(300);
}

beforeAll(async () => {
    const ctx = await getTestContext();
    sent = spyOn(mailer, 'sendMail').mockImplementation(async (mail) => {
        mailed.push(...mail.to.map((to) => ({ to: to.address.toLowerCase(), subject: mail.subject })));
        return true;
    });
    const slug = crypto.randomUUID();
    // Independent steps run side by side: the whole world has to fit one hook's time.
    [bob, anna, gus, teamId] = await Promise.all([
        createTestUser(`life-bob-${slug}@test.eigen.is`, PASSWORD, 'Bob Lifecycle'),
        createTestUser(`life-anna-${slug}@test.eigen.is`, PASSWORD, 'Anna Jansen'),
        createTestGuest('Gus Lifecycle'),
        createTeam(ctx, getServerConfig()?.orgId ?? '', `Lifecycle ${slug.slice(0, 8)}`),
    ]);
    await Promise.all([addMember(ctx, teamId, bob.id), addMember(ctx, teamId, anna.id)]);
    mountId = await firstMountId(bob.sessionToken, bob.id);
    rootId = (await driveGet<DrivePath>(bob.sessionToken, bob.id, mountId, 'root')).id;

    const newFolder = (folderName: string) =>
        drivePost<DrivePath>(bob.sessionToken, bob.id, mountId, `folder/${rootId}`, { folderName });
    [folder, toUnshare, file] = await Promise.all([
        newFolder('For Anna'),
        newFolder('For Anna, to unshare'),
        createDoc('For Gus'),
    ]);
    await Promise.all([share(folder.id, anna.email), share(toUnshare.id, anna.email), share(file.id, gus.email)]);

    const chat = await assertJson<DrivePath>(
        await call(bob, 'POST', `/chat/${bob.id}/${mountId}/rooms`, {
            fileName: 'Lifecycle',
            members: [anna.email, gus.email],
        }),
    );
    chatId = chat.id;
    annasMessage = await assertJson<ChatMessage>(await call(anna, 'POST', chatPath(''), { content: 'from Anna' }));
    gusMessage = await assertJson<ChatMessage>(await call(gus, 'POST', chatPath(''), { content: 'from Gus' }));
    mentionMessage = await assertJson<ChatMessage>(
        await call(bob, 'POST', chatPath(''), { content: `thanks ${mention(anna.id)} and ${mention(gus.email)}` }),
    );
    const rejoin = await assertJson<DrivePath>(
        await call(bob, 'POST', `/chat/${bob.id}/${mountId}/rooms`, {
            fileName: 'Lifecycle rejoin',
            members: [anna.email],
        }),
    );
    rejoinChatId = rejoin.id;
    rejoinMessage = await assertJson<ChatMessage>(
        await call(anna, 'POST', chatPath('', rejoinChatId), { content: 'from Anna' }),
    );
    whisper = await assertJson<ChatMessage>(
        await call(bob, 'POST', chatPath('', rejoinChatId), {
            content: 'for Anna',
            type: 'whisper',
            whisperTo: anna.id,
        }),
    );

    card = await docWithCard();
    await share(card.docId, anna.email);
    await assertJson(
        await call(bob, 'PATCH', `/collab/${bob.id}/${mountId}/${card.docId}/comments/${card.chatName}/assignee`, {
            assignee: anna.id,
        }),
    );

    const calendars = await assertJson<CalendarItem[]>(await call(bob, 'GET', `/calendar/${bob.id}/calendars`));
    calendarId = findOrFail(calendars, (c) => c.isDefault).id;
    const beforeMeeting = mailed.length;
    meeting = await createEvent('Planning', [anna.email, gus.email]);
    await gusMailedAgain(beforeMeeting);
    const beforeStandUp = mailed.length;
    standUp = await createEvent('Stand-up', [gus.email]);
    await gusMailedAgain(beforeStandUp);
    expect((await eventsOf(anna)).map((e) => e.uid)).toContain(meeting.uid);

    mailedBeforeDelete = mailed.length;
    await deleteUserCompletely(anna.id);
    await phoneAddsAnna();

    mailedBeforeNewAnna = mailed.length;
    newAnna = await createTestUser(anna.email, PASSWORD, 'Anna Bakker');
    expect(newAnna.id).not.toBe(anna.id);
    expect(newAnna.id).toHaveLength(32);
});

afterAll(() => {
    sent.mockRestore();
});

describe('New Anna gets nothing of old Anna', () => {
    test('Drive: no share, no Shared with me row, no team, and Gus keeps his file', async () => {
        expect(await aclOf(folder.id)).toEqual([{ id: testRef(anna.id), read: true, write: true }]);
        expect(await canRead(newAnna, folder.id)).toBe(false);
        const oldShares = [folder.id, toUnshare.id, file.id, card.docId];
        expect((await sharedWithMe(newAnna)).filter((id) => oldShares.includes(id))).toEqual([]);
        const teams = await assertJson<{ id: string }[]>(await call(newAnna, 'GET', `/home/${newAnna.id}/my-teams`));
        expect(teams.map((team) => team.id)).not.toContain(teamId);

        expect(await canRead(gus, file.id)).toBe(true);
        expect(await sharedWithMe(gus)).toContain(file.id);
    });

    test('Chat: no way into the chat, no message of old Anna’s to edit or delete, no mention, and Gus keeps his', async () => {
        expect((await call(newAnna, 'GET', chatPath(''))).status).toBe(403);
        expect((await call(newAnna, 'PATCH', chatPath(`/${annasMessage.id}`), { content: 'mine' })).status).toBe(403);
        expect((await call(newAnna, 'DELETE', chatPath(`/${annasMessage.id}`))).status).toBe(403);
        expect((await noticesOf(newAnna)).filter((n) => n.type === 'mention-chat')).toEqual([]);

        expect((await call(gus, 'PATCH', chatPath(`/${gusMessage.id}`), { content: 'from Gus, edited' })).status).toBe(
            200,
        );
        expect((await noticesOf(gus)).filter((n) => n.type === 'mention-chat')).toHaveLength(1);
    });

    test('Comments: the card is still old Anna’s, and nothing is assigned to new Anna', async () => {
        const row = findOrFail(await commentRows(), (r) => r.chatName === card.chatName);
        expect(row.assignee).toBe(testRef(anna.id));
        const newAnnaCaller = { id: newAnna.id, email: newAnna.email, isGuest: false, teamIds: [] };
        expect(row.assignee && isReference(row.assignee, newAnnaCaller)).toBe(false);
        const me = referenceOf({ ...newAnna, isGuest: false });
        expect((await commentRows()).filter((r) => r.assignee === me)).toEqual([]);
        expect((await noticesOf(newAnna)).filter((n) => n.type === 'assigned')).toEqual([]);
    });

    test('Calendar: no event copy, no invitation mail, and no answer of hers is taken', async () => {
        const oldEvents = [meeting.uid, standUp.uid];
        expect((await eventsOf(newAnna)).filter((e) => oldEvents.includes(e.uid))).toEqual([]);
        expect(mailsAbout(anna.email, 'Planning', mailedBeforeNewAnna)).toBe(0);
        expect(mailsAbout(anna.email, 'Stand-up', mailedBeforeNewAnna)).toBe(0);

        await pushToHomes([bob.id], {
            type: 'calendar:rsvp',
            eventId: meeting.id,
            attendee: testRef(newAnna.id),
            status: 'accepted',
        });
        const stored = await (await getHome(bob.id)).calendar.getEventById(calendarId, meeting.id);
        expect(stored?.data?.attendees?.map((a) => [a.email, a.ref, a.status])).toEqual([
            [anna.email, anna.id, 'pending'],
            [gus.email, undefined, 'pending'],
        ]);
    });
});

describe('An address between two accounts', () => {
    test('a phone that adds Anna’s address after her delete names old Anna, and a later save reaches nobody', async () => {
        const [phoned] = await (await getHome(bob.id)).calendar.getEventsByUid(standUp.uid);
        expect(phoned.data?.attendees?.map((a) => [a.email, a.ref])).toEqual([
            [anna.email, anna.id],
            [gus.email, undefined],
        ]);

        const since = mailed.length;
        const res = await call(bob, 'PUT', `${eventsUrl()}/${phoned.id}`, { title: 'Stand-up, renamed' });
        expect(res.status).toBe(200);
        await gusMailedAgain(since);
        expect(mailsAbout(anna.email, 'Stand-up', mailedBeforeDelete)).toBe(0);
        expect((await eventsOf(newAnna)).filter((e) => e.uid === standUp.uid)).toEqual([]);
    });

    test('new Anna is matched only where she is added again after her account exists', async () => {
        const welcome = await createDoc('Welcome back');
        await share(welcome.id, newAnna.email);
        expect(await aclOf(welcome.id)).toEqual([{ id: testRef(newAnna.id), read: true, write: true }]);
        expect(await sharedWithMe(newAnna)).toEqual([welcome.id]);
        expect(await canRead(newAnna, folder.id)).toBe(false);

        const since = mailed.length;
        const lunch = await createEvent('Lunch with new Anna', [newAnna.email, gus.email]);
        expect<string | undefined>(lunch.data?.attendees?.[0].ref).toBe(newAnna.id);
        await gusMailedAgain(since);
        expect((await eventsOf(newAnna)).map((e) => e.uid)).toEqual([lunch.uid]);

        await assertJson(
            await call(bob, 'POST', `/chat/${bob.id}/${mountId}/${rejoinChatId}/invite`, { member: newAnna.email }),
        );
        const hushed = findOrFail(await messagesFor(newAnna, rejoinChatId), (m) => m.id === whisper.id);
        expect(hushed.content).toEndWith('[a few hushed words]');
        expect(hushed.whisperTo).toBeNull();
        const annas = chatPath(`/${rejoinMessage.id}`, rejoinChatId);
        expect((await call(newAnna, 'PATCH', annas, { content: 'mine' })).status).toBe(404);
        expect((await call(newAnna, 'DELETE', annas)).status).toBe(404);
    });
});

describe('A save that carries old Anna along works, and hands new Anna nothing', () => {
    test('Bob renames the folder shared with old Anna', async () => {
        await assertJson(await call(bob, 'PUT', drivePath(folder.id, '/rename'), { newName: 'For Anna, renamed' }));
        expect(await aclOf(folder.id)).toEqual([{ id: testRef(anna.id), read: true, write: true }]);
        expect(await canRead(newAnna, folder.id)).toBe(false);
        expect(await sharedWithMe(newAnna)).not.toContain(folder.id);
    });

    test('Bob edits the message that mentions old Anna', async () => {
        const content = `thanks again ${mention(anna.id)} and ${mention(gus.email)}`;
        await assertJson(await call(bob, 'PATCH', chatPath(`/${mentionMessage.id}`), { content }));
        expect(findOrFail(await messagesFor(bob), (m) => m.id === mentionMessage.id).content).toBe(content);
        expect((await noticesOf(newAnna)).filter((n) => n.type === 'mention-chat')).toEqual([]);
    });

    test('Bob saves the event that lists old Anna', async () => {
        const since = mailed.length;
        const res = await call(bob, 'PUT', `${eventsUrl()}/${meeting.id}`, {
            title: 'Planning, moved',
            startTime: new Date('2027-06-02T09:00:00Z'),
            endTime: new Date('2027-06-02T10:00:00Z'),
            data: meeting.data,
        });
        const saved = await assertJson<CalendarEvent>(res);
        expect(saved.data?.attendees?.map((a) => [a.email, a.ref])).toEqual([
            [anna.email, anna.id],
            [gus.email, undefined],
        ]);
        await gusMailedAgain(since);
        expect(mailsAbout(anna.email, 'Planning', since)).toBe(0);
        expect((await eventsOf(newAnna)).filter((e) => e.uid === meeting.uid)).toEqual([]);
    });

    test('Bob removes Anna (deleted) from the share', async () => {
        await assertJson(await call(bob, 'PUT', drivePath(toUnshare.id, '/acl'), { remove: [anna.id] }));
        expect(await aclOf(toUnshare.id)).toBeNull();
        expect(await canRead(newAnna, toUnshare.id)).toBe(false);
    });
});
