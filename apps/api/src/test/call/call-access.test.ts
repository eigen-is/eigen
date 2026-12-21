// Who gets a token for a call, who knocks and who hears no, through the calls routes, with a stand-in for LiveKit that
// keeps its rooms and records what the API asked of it.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { CallAnswer, Meeting, MeetingAccess, OngoingCall } from '@workspace/lib/types/call';
import type { DrivePath } from '@workspace/lib/types/drive';
import { updateServerSettings } from '../../lib/config/server-settings';
import type { TestUser } from '../setup';
import {
    app,
    assertJson,
    call,
    createTestGuest,
    driveGet,
    drivePost,
    ensureServer,
    firstMountId,
    freshIp,
    freshUser,
} from '../setup';

type Place = { mountId: string; pathId: string } | { meetingId: string };
type Asked = { knock?: boolean; pass?: string; room?: string; visitor?: { key: string; name: string } };

const livekit = { rooms: new Map<string, string>(), asked: [] as { method: string; body: Record<string, unknown> }[] };
const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request) => {
        const method = new URL(request.url).pathname.split('/').at(-1) ?? '';
        const body = await request.json();
        livekit.asked.push({ method, body });
        if (method === 'CreateRoom') livekit.rooms.set(body.name, body.metadata);
        if (method === 'DeleteRoom') livekit.rooms.delete(body.room);
        if (method === 'ListRooms') {
            return Response.json({ rooms: [...livekit.rooms].map(([name, metadata]) => ({ name, metadata })) });
        }
        return Response.json({});
    },
});

let anna: TestUser;
let tom: TestUser;
let guest: TestUser;
let mountId: string;
let doc: DrivePath;

beforeAll(async () => {
    process.env['LIVEKIT_URL'] = `http://127.0.0.1:${server.port}`;
    process.env['LIVEKIT_API_KEY'] = 'eigen';
    process.env['LIVEKIT_API_SECRET'] = 'a-secret-of-the-tests';
    await ensureServer();
    [anna, tom] = await Promise.all([freshUser('Anna'), freshUser('Tom')]);
    guest = await createTestGuest('Gus');
    mountId = await firstMountId(anna.sessionToken, anna.id);
});

afterAll(async () => {
    for (const key of ['LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET']) delete process.env[key];
    await server.stop(true);
});

beforeEach(() => {
    livekit.asked.length = 0;
});

async function newDocument(): Promise<void> {
    const root = await driveGet(anna.sessionToken, anna.id, mountId, 'root');
    const path = `folder/${root.id}/create/doc`;
    doc = await drivePost(anna.sessionToken, anna.id, mountId, path, { fileName: crypto.randomUUID() });
}

const inDocument = (): Place => ({ mountId, pathId: doc.id });

async function ask(user: TestUser, place: Place, asked: Asked = {}): Promise<CallAnswer> {
    return assertJson(await call(user, 'POST', `/calls/${anna.id}/ask`, { place, ...asked }));
}

async function askAsVisitor(place: Place, asked: Asked = {}, ip = freshIp()): Promise<CallAnswer> {
    const response = await app.handle(
        new Request(`http://localhost/calls/${anna.id}/ask`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Real-IP': ip },
            body: JSON.stringify({ place, ...asked }),
        }),
    );
    return assertJson(response);
}

const visitor = (name = 'Vera') => ({ key: crypto.randomUUID(), name });

async function comeIn(answer: Promise<CallAnswer>) {
    const got = await answer;
    if (got.status !== 'come-in') throw new Error(`Expected to come in, got ${JSON.stringify(got)}`);
    return got;
}

async function answerFirstKnock(user: TestUser, place: Place, answer: string): Promise<Response> {
    const { knocks } = await comeIn(ask(user, place));
    return call(user, 'POST', `/calls/${anna.id}/answer`, { place, identity: knocks[0]?.identity, answer });
}

async function share(user: TestUser, write = false): Promise<void> {
    const body = { add: [{ id: user.id, read: true, write }] };
    await assertJson(await call(anna, 'PUT', `/drive/${anna.id}/${mountId}/path/${doc.id}/acl`, body));
}

async function newMeeting(access: MeetingAccess): Promise<Place & { meetingId: string }> {
    const response = await call(anna, 'POST', `/calls/${anna.id}/meetings`, { title: 'Weekly', access });
    return { meetingId: (await assertJson<Meeting>(response)).id };
}

function claimsOf(token: string) {
    return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString());
}

describe('a document', () => {
    beforeEach(newDocument);

    test('someone it is shared with by name walks in, into the same room, with only the rights to talk', async () => {
        await share(tom);
        const [first, second] = await Promise.all([comeIn(ask(anna, inDocument())), comeIn(ask(tom, inDocument()))]);
        expect(second.room).toBe(first.room);
        expect(livekit.asked.filter(({ method }) => method === 'CreateRoom')).toHaveLength(1);

        const claims = claimsOf(second.token);
        expect(claims.video).toMatchObject({
            room: first.room,
            canPublishData: false,
            canUpdateOwnMetadata: false,
        });
        expect(claims.video.roomAdmin).toBeUndefined();
        // LiveKit counts a token without a start as revoked.
        expect(claims.iat).toBeNumber();
        expect(JSON.stringify(claims)).not.toContain(tom.email);
        expect(livekit.rooms.get(first.room)).not.toContain(doc.name);
    });

    test('a colleague without access starts nothing and gets no token', async () => {
        expect(await ask(tom, inDocument())).toEqual({ status: 'not-started' });
        await comeIn(ask(anna, inDocument()));
        expect(await ask(tom, inDocument())).toEqual({ status: 'ask-first' });
        expect(await ask(tom, inDocument(), { knock: true })).toEqual({ status: 'waiting' });
        expect(await ask(tom, inDocument())).toEqual({ status: 'waiting' });
        expect(await askAsVisitor(inDocument(), { visitor: visitor(), knock: true })).toEqual({ status: 'sign-in' });
    });

    test('a link that lets everyone read lets nobody walk in', async () => {
        const path = `/drive/${anna.id}/${mountId}/path/${doc.id}`;
        await assertJson(await call(anna, 'PUT', `${path}/acl`, { visibility: 'public-write' }));
        expect(await assertJson(await call(tom, 'GET', `${path}/permissions`))).toMatchObject({ canRead: true });
        await comeIn(ask(anna, inDocument()));
        expect(await ask(tom, inDocument())).toEqual({ status: 'ask-first' });
    });

    test.each([
        ['view', false],
        ['edit', true],
    ])('Can %s shares the document and lets the person in', async (answer, canWrite) => {
        await comeIn(ask(anna, inDocument()));
        await ask(tom, inDocument(), { knock: true });
        await assertJson(await answerFirstKnock(anna, inDocument(), answer));
        await comeIn(ask(tom, inDocument()));
        const permissions = `/drive/${anna.id}/${mountId}/path/${doc.id}/permissions`;
        expect(await assertJson(await call(tom, 'GET', permissions))).toMatchObject({ canRead: true, canWrite });
    });

    test('Not now shares nothing', async () => {
        await comeIn(ask(anna, inDocument()));
        await ask(tom, inDocument(), { knock: true });
        await assertJson(await answerFirstKnock(anna, inDocument(), 'refuse'));
        expect(await ask(tom, inDocument(), { knock: true })).toEqual({ status: 'refused' });
        expect((await call(tom, 'GET', `/drive/${anna.id}/${mountId}/path/${doc.id}`)).status).toBe(403);
    });

    test('a reader sees no knock and can let nobody in', async () => {
        await share(tom);
        await comeIn(ask(anna, inDocument()));
        const kim = await freshUser('Kim');
        await ask(kim, inDocument(), { knock: true });
        const seen = await comeIn(ask(anna, inDocument()));
        expect(seen.knocks).toMatchObject([{ name: 'Kim', email: kim.email }]);

        expect((await comeIn(ask(tom, inDocument()))).knocks).toEqual([]);
        const body = { place: inDocument(), identity: seen.knocks[0]?.identity, answer: 'view' };
        expect((await call(tom, 'POST', `/calls/${anna.id}/answer`, body)).status).toBe(403);
        expect(await ask(kim, inDocument())).toEqual({ status: 'waiting' });
    });

    test('losing access takes the person out and revokes their token', async () => {
        await share(tom);
        await comeIn(ask(anna, inDocument()));
        const { room, identity } = await comeIn(ask(tom, inDocument()));
        const path = `/drive/${anna.id}/${mountId}/path/${doc.id}/acl`;
        await assertJson(await call(anna, 'PUT', path, { remove: [tom.id] }));

        expect(await ask(tom, inDocument(), { room })).toEqual({ status: 'ended' });
        const removal = livekit.asked.find(({ method }) => method === 'RemoveParticipant');
        expect(removal?.body).toMatchObject({ room, identity });
        expect(removal?.body['revoke_token_ts']).toBeGreaterThan(Date.now() / 1000 - 5);
        expect(await ask(tom, inDocument())).toEqual({ status: 'ask-first' });
    });

    test('only who may walk in hears that a call goes on', async () => {
        await comeIn(ask(anna, inDocument()));
        const live = async (user: TestUser) =>
            (await assertJson<OngoingCall[]>(await call(user, 'GET', `/calls/${user.id}/live`))).filter(
                ({ place }) => place.pathId === doc.id,
            );
        expect(await live(anna)).toMatchObject([{ people: [{ name: 'Anna' }] }]);
        expect(await live(tom)).toEqual([]);
        expect((await call(tom, 'GET', `/calls/${anna.id}/live`)).status).toBe(403);
    });
});

describe('a Meeting', () => {
    test.each([
        ['open', 'come-in', 'come-in', 'come-in'],
        ['trusted', 'come-in', 'ask-first', 'ask-first'],
        ['restricted', 'ask-first', 'ask-first', 'ask-first'],
    ] as const)('%s: colleague %s, guest %s, visitor %s', async (access, colleague, outsider, stranger) => {
        const place = await newMeeting(access);
        await comeIn(ask(anna, place));
        expect((await ask(tom, place)).status).toBe(colleague);
        expect((await ask(guest, place)).status).toBe(outsider);
        expect((await askAsVisitor(place, { visitor: visitor() })).status).toBe(stranger);
    });

    test('a guest or a visitor starts no call, and a link that never was answers the same', async () => {
        const place = await newMeeting('open');
        const nowhere = { meetingId: crypto.randomUUID() };
        for (const meeting of [place, nowhere]) {
            expect(await ask(guest, meeting)).toEqual({ status: 'not-started' });
            expect(await askAsVisitor(meeting, { visitor: visitor() })).toEqual({ status: 'not-started' });
        }
        expect(await ask(tom, nowhere)).toEqual({ status: 'not-started' });
    });

    test('a visitor waits without a token until a colleague lets them in, and their pass is theirs alone', async () => {
        const place = await newMeeting('trusted');
        await comeIn(ask(anna, place));
        const vera = visitor();
        expect(await askAsVisitor(place)).toEqual({ status: 'ask-first' });
        expect(await askAsVisitor(place, { visitor: vera, knock: true })).toEqual({ status: 'waiting' });
        expect(await askAsVisitor(place, { visitor: vera })).toEqual({ status: 'waiting' });

        await assertJson(await answerFirstKnock(anna, place, 'let-in'));
        const { pass } = await comeIn(askAsVisitor(place, { visitor: vera }));
        expect(await askAsVisitor(place, { visitor: visitor('Eve'), pass })).toEqual({ status: 'ask-first' });
    });

    test('a guest in the call cannot let anyone in', async () => {
        const place = await newMeeting('trusted');
        await comeIn(ask(anna, place));
        await ask(guest, place, { knock: true });
        await assertJson(await answerFirstKnock(anna, place, 'let-in'));
        await comeIn(ask(guest, place));
        await askAsVisitor(place, { visitor: visitor(), knock: true });
        const { knocks } = await comeIn(ask(anna, place));
        const body = { place, identity: knocks[0]?.identity, answer: 'let-in' };
        expect((await call(guest, 'POST', `/calls/${anna.id}/answer`, body)).status).toBe(403);
    });

    test('someone removed has no pass left, and a colleague cannot remove a colleague', async () => {
        const place = await newMeeting('open');
        const owner = await comeIn(ask(anna, place));
        const vera = visitor();
        const { identity, pass } = await comeIn(askAsVisitor(place, { visitor: vera }));
        await comeIn(ask(tom, place));
        const remove = (user: TestUser, target: string) =>
            call(user, 'POST', `/calls/${anna.id}/remove`, { place, identity: target });

        expect((await remove(tom, owner.identity)).status).toBe(403);
        await assertJson(await remove(tom, identity));
        expect(await askAsVisitor(place, { visitor: vera, pass })).toEqual({ status: 'ask-first' });
        // Nor under another name, although the meeting is open.
        expect(await askAsVisitor(place, { visitor: visitor('Eve') })).toEqual({ status: 'ask-first' });
    });

    test('with public links off a visitor must sign in, even to an open meeting', async () => {
        const place = await newMeeting('open');
        await comeIn(ask(anna, place));
        await updateServerSettings({ sharing: { publicLinks: false } });
        try {
            expect(await askAsVisitor(place, { visitor: visitor() })).toEqual({ status: 'sign-in' });
        } finally {
            await updateServerSettings({ sharing: { publicLinks: true } });
        }
    });

    test('one address can fill no more than ten places at the door', async () => {
        const place = await newMeeting('trusted');
        await comeIn(ask(anna, place));
        const ip = freshIp();
        const knock = (from: string) => askAsVisitor(place, { visitor: visitor(), knock: true }, from);
        for (let i = 0; i < 10; i++) expect(await knock(ip)).toEqual({ status: 'waiting' });
        expect(await knock(ip)).toEqual({ status: 'cant-knock', reason: 'too-many' });
        expect(await knock(freshIp())).toEqual({ status: 'waiting' });
    });

    test("only its owner makes, reads and changes an owner's meetings", async () => {
        const place = await newMeeting('restricted');
        const path = `/calls/${anna.id}/meetings`;
        expect((await call(tom, 'GET', path)).status).toBe(403);
        expect((await call(tom, 'POST', path, { title: '', access: 'open' })).status).toBe(403);
        expect((await call(tom, 'PATCH', `${path}/${place.meetingId}`, { access: 'open' })).status).toBe(403);
        expect((await call(tom, 'DELETE', `${path}/${place.meetingId}`)).status).toBe(403);
        expect((await call(guest, 'GET', `/calls/${guest.id}/meetings`)).status).toBe(403);
    });

    test('deleting it ends its call', async () => {
        const place = await newMeeting('trusted');
        const { room } = await comeIn(ask(tom, place));
        await assertJson(await call(anna, 'DELETE', `/calls/${anna.id}/meetings/${place.meetingId}`));
        expect(livekit.rooms.has(room)).toBe(false);
        expect(await ask(tom, place, { room })).toEqual({ status: 'ended' });
    });
});
