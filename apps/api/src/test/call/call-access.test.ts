// Who gets a token for a call, who knocks and who hears no, through the calls routes, with a stand-in for LiveKit that
// keeps its rooms and records what the API asked of it.

import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from 'bun:test';
import type { CallAnswer, Meeting, MeetingAccess } from '@workspace/lib/types/call';
import type { DrivePath } from '@workspace/lib/types/drive';
import { updateServerSettings } from '../../lib/config/server-settings';
import { getHome } from '../../lib/home';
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

type Place = { meetingId: string };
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

async function newDocument(): Promise<DrivePath> {
    const root = await driveGet(anna.sessionToken, anna.id, mountId, 'root');
    const path = `folder/${root.id}/create/doc`;
    return drivePost(anna.sessionToken, anna.id, mountId, path, { fileName: `Secret plan ${crypto.randomUUID()}` });
}

async function ask(user: TestUser, place: Place, asked: Asked = {}): Promise<CallAnswer> {
    return assertJson(await call(user, 'POST', `/calls/${anna.id}/ask`, { ...place, ...asked }));
}

async function askAsVisitor(place: Place, asked: Asked = {}, ip = freshIp()): Promise<CallAnswer> {
    const response = await app.handle(
        new Request(`http://localhost/calls/${anna.id}/ask`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Real-IP': ip },
            body: JSON.stringify({ ...place, ...asked }),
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
    return call(user, 'POST', `/calls/${anna.id}/answer`, { ...place, identity: knocks[0]?.identity, answer });
}

async function newMeeting(access: MeetingAccess): Promise<Place> {
    const response = await call(anna, 'POST', `/calls/${anna.id}/meetings`, { title: 'Weekly', access });
    return { meetingId: (await assertJson<Meeting>(response)).id };
}

function claimsOf(token: string) {
    return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString());
}

test('two people walk into the same room, with only the rights to talk', async () => {
    const place = await newMeeting('trusted');
    const [first, second] = await Promise.all([comeIn(ask(anna, place)), comeIn(ask(tom, place))]);
    expect(second.room).toBe(first.room);
    expect(livekit.asked.filter(({ method }) => method === 'CreateRoom')).toHaveLength(1);

    const claims = claimsOf(second.token);
    expect(claims.video).toMatchObject({ room: first.room, canPublishData: false, canUpdateOwnMetadata: false });
    expect(claims.video.roomAdmin).toBeUndefined();
    // LiveKit counts a token without a start as revoked.
    expect(claims.iat).toBeNumber();
    expect(JSON.stringify(claims)).not.toContain(tom.email);
    expect(livekit.rooms.get(first.room)).not.toContain('Weekly');
});

test('someone whose Home answers late still lands in the room that opened meanwhile', async () => {
    const place = await newMeeting('trusted');
    const { calls } = await getHome(anna.id);
    const asked = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const getMeeting = spyOn(calls, 'getMeeting').mockImplementationOnce(async (id) => {
        asked.resolve();
        await gate.promise;
        return calls.getMeeting(id);
    });
    try {
        const late = comeIn(ask(tom, place));
        await asked.promise;
        const { room } = await comeIn(ask(anna, place));
        gate.resolve();
        expect((await late).room).toBe(room);
    } finally {
        getMeeting.mockRestore();
    }
});

test('a shared document is named only to who may open it', async () => {
    const place = await newMeeting('trusted');
    const doc = await newDocument();
    const path = { ownerId: anna.id, mountId, pathId: doc.id };
    const { room } = await comeIn(ask(anna, place));
    await comeIn(ask(tom, place));
    expect((await call(tom, 'POST', `/calls/${anna.id}/show`, { ...place, path })).status).toBe(403);

    await assertJson(await call(anna, 'POST', `/calls/${anna.id}/show`, { ...place, path }));
    expect((await comeIn(ask(anna, place))).showing).toMatchObject({ pathId: doc.id, name: doc.name.split('.')[0] });
    const seen = await comeIn(ask(tom, place));
    expect(seen.showing).toMatchObject({ pathId: doc.id, by: 'Anna' });
    expect(seen.showing?.name).toBeUndefined();
    expect(JSON.stringify(livekit.asked)).not.toContain('Secret plan');
    expect(livekit.asked.find(({ method }) => method === 'UpdateRoomMetadata')?.body).toMatchObject({ room });
    // Seeing it in the call opened nothing.
    expect((await call(tom, 'GET', `/drive/${anna.id}/${mountId}/path/${doc.id}`)).status).toBe(403);
});

test('someone refused can not knock again', async () => {
    const place = await newMeeting('restricted');
    await comeIn(ask(anna, place));
    expect(await ask(tom, place, { knock: true })).toEqual({ status: 'waiting' });
    const { knocks } = await comeIn(ask(anna, place));
    expect(knocks).toMatchObject([{ name: 'Tom', email: tom.email }]);
    await assertJson(await answerFirstKnock(anna, place, 'refuse'));
    expect(await ask(tom, place, { knock: true })).toEqual({ status: 'refused' });
});

test('removing someone takes them out and revokes their token', async () => {
    const place = await newMeeting('trusted');
    await comeIn(ask(anna, place));
    const { room, identity } = await comeIn(ask(tom, place));
    await assertJson(await call(anna, 'POST', `/calls/${anna.id}/remove`, { ...place, identity }));
    const removal = livekit.asked.find(({ method }) => method === 'RemoveParticipant');
    expect(removal?.body).toMatchObject({ room, identity });
    expect(removal?.body['revoke_token_ts']).toBeGreaterThan(Date.now() / 1000 - 5);
    expect(await ask(tom, place, { room })).toEqual({ status: 'ended' });
});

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
    const body = { ...place, identity: knocks[0]?.identity, answer: 'let-in' };
    expect((await call(guest, 'POST', `/calls/${anna.id}/answer`, body)).status).toBe(403);
});

test('someone removed has no pass left, and a colleague cannot remove a colleague', async () => {
    const place = await newMeeting('open');
    const owner = await comeIn(ask(anna, place));
    const vera = visitor();
    const { identity, pass } = await comeIn(askAsVisitor(place, { visitor: vera }));
    await comeIn(ask(tom, place));
    const remove = (user: TestUser, target: string) =>
        call(user, 'POST', `/calls/${anna.id}/remove`, { ...place, identity: target });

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
    expect((await call(tom, 'POST', path, { title: '', access: 'open' })).status).toBe(403);
    expect((await call(tom, 'PATCH', `${path}/${place.meetingId}`, { access: 'open' })).status).toBe(403);
    expect((await call(tom, 'DELETE', `${path}/${place.meetingId}`)).status).toBe(403);
    expect((await call(guest, 'POST', `/calls/${guest.id}/meetings`, { title: '', access: 'open' })).status).toBe(403);
});

test('deleting it ends its call', async () => {
    const place = await newMeeting('trusted');
    const { room } = await comeIn(ask(tom, place));
    await assertJson(await call(anna, 'DELETE', `/calls/${anna.id}/meetings/${place.meetingId}`));
    expect(livekit.rooms.has(room)).toBe(false);
    expect(await ask(tom, place, { room })).toEqual({ status: 'ended' });
});
