// Who gets a token for a call, who knocks and who hears no, through the calls routes, with a stand-in for LiveKit that
// keeps its rooms and records what the API asked of it.

import { beforeAll, beforeEach, expect, setSystemTime, spyOn, test } from 'bun:test';
import { CALL_MAX_PEOPLE, MAX_MEETINGS_ASKED } from '@workspace/lib/constants/call';
import { CONTAINER_CHAT_FOLDER } from '@workspace/lib/constants/container';
import { teamOwnerId } from '@workspace/lib/types';
import type { CallAnswer, CallQuestion, Meeting, MeetingAccess } from '@workspace/lib/types/call';
import type { DrivePath } from '@workspace/lib/types/drive';
import { getPublicConfig } from '../../lib/config/server-config';
import { updateServerSettings } from '../../lib/config/server-settings';
import { ApiError } from '../../lib/core';
import { getHome } from '../../lib/home';
import { askAs, askAsVisitor as askWithoutLogin, installFakeLivekit, visitor } from '../livekit-test-helpers';
import type { TestUser } from '../setup';
import {
    addMember,
    assertJson,
    call,
    createTeam,
    createTestGuest,
    driveGet,
    drivePost,
    ensureServer,
    firstMountId,
    freshIp,
    freshUser,
    getTestContext,
} from '../setup';
import { findOrFail } from '../wait-test-helpers';

type Place = { meetingId: string };

const livekit = installFakeLivekit();

let anna: TestUser;
let tom: TestUser;
let guest: TestUser;
let mountId: string;

beforeAll(async () => {
    await ensureServer();
    [anna, tom] = await Promise.all([freshUser('Anna'), freshUser('Tom')]);
    guest = await createTestGuest('Gus');
    mountId = await firstMountId(anna.sessionToken, anna.id);
});

beforeEach(() => {
    livekit.asked.length = 0;
});

async function newDocument(): Promise<DrivePath> {
    const root = await driveGet(anna.sessionToken, anna.id, mountId, 'root');
    const path = `folder/${root.id}/create/doc`;
    return drivePost(anna.sessionToken, anna.id, mountId, path, { fileName: `Secret plan ${crypto.randomUUID()}` });
}

async function ask(user: TestUser, place: Place, asked: CallQuestion = {}): Promise<CallAnswer> {
    return askAs(user, anna.id, { ...place, join: true, ...asked });
}

const askAsVisitor = (place: Place, asked: CallQuestion = {}, ip?: string) =>
    askWithoutLogin(anna.id, { ...place, ...asked }, ip);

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

// The call going on hears of it with the next question of a colleague in it.
async function setAccess(place: Place, access: MeetingAccess): Promise<void> {
    await assertJson(await call(anna, 'PATCH', `/calls/${anna.id}/meetings/${place.meetingId}`, { access }));
    await comeIn(ask(anna, place));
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
    expect(livekit.rooms.get(first.room)?.metadata).not.toContain('Weekly');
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

test('a document in the trash or a thread inside a document is not shown', async () => {
    const place = await newMeeting('trusted');
    await comeIn(ask(anna, place));
    const show = async (pathId: string) =>
        (await call(anna, 'POST', `/calls/${anna.id}/show`, { ...place, path: { ownerId: anna.id, mountId, pathId } }))
            .status;
    const doc = await newDocument();
    const parts = await driveGet<DrivePath[]>(anna.sessionToken, anna.id, mountId, `folder/${doc.id}`);
    const threads = findOrFail(parts, ({ name }) => name === CONTAINER_CHAT_FOLDER);
    const at = `folder/${threads.id}/create/chat`;
    const thread = await drivePost<DrivePath>(anna.sessionToken, anna.id, mountId, at, { fileName: 'Remark' });
    expect(await show(thread.id)).toBe(403);
    expect(await show(doc.id)).toBe(200);
    await assertJson(await call(anna, 'POST', `/drive/${anna.id}/${mountId}/path/delete`, { ids: [doc.id] }));
    expect(await show(doc.id)).toBe(403);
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
    const second = Math.floor(Date.now() / 1000);
    setSystemTime(second * 1000 + 500);
    try {
        await assertJson(await call(anna, 'POST', `/calls/${anna.id}/remove`, { ...place, identity }));
    } finally {
        setSystemTime();
    }
    const removal = livekit.asked.find(({ method }) => method === 'RemoveParticipant');
    expect(removal?.body).toMatchObject({ room, identity });
    // A second ahead, since LiveKit compares whole seconds.
    expect(removal?.body['revoke_token_ts']).toBe(second + 1);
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

test('a visitor waits without a token until a colleague lets them in, and nobody else with them', async () => {
    const place = await newMeeting('trusted');
    await comeIn(ask(anna, place));
    const vera = visitor();
    expect(await askAsVisitor(place)).toEqual({ status: 'ask-first' });
    expect(await askAsVisitor(place, { visitor: vera, knock: true })).toEqual({ status: 'waiting' });
    expect(await askAsVisitor(place, { visitor: vera })).toEqual({ status: 'waiting' });

    await assertJson(await answerFirstKnock(anna, place, 'let-in'));
    await comeIn(askAsVisitor(place, { visitor: vera }));
    expect(await askAsVisitor(place, { visitor: visitor() })).toEqual({ status: 'ask-first' });
});

test('someone who left the door loses their place, also while another page of theirs looks', async () => {
    const place = await newMeeting('trusted');
    await comeIn(ask(anna, place));
    const vera = visitor();
    const knocked = Date.now();
    await askAsVisitor(place, { visitor: vera, knock: true });
    try {
        for (const seconds of [15, 30]) {
            setSystemTime(knocked + seconds * 1000);
            expect(await askAsVisitor(place, { visitor: vera })).toEqual({ status: 'waiting' });
        }
        setSystemTime(knocked + 31_000);
        expect(await askAsVisitor(place, { visitor: vera })).toEqual({ status: 'ask-first' });
    } finally {
        setSystemTime();
    }
});

test('a guest in the call cannot let anyone in, remove anyone or show a document', async () => {
    const place = await newMeeting('trusted');
    await comeIn(ask(anna, place));
    await ask(guest, place, { knock: true });
    await assertJson(await answerFirstKnock(anna, place, 'let-in'));
    await comeIn(ask(guest, place));
    await askAsVisitor(place, { visitor: visitor(), knock: true });
    const { knocks } = await comeIn(ask(anna, place));
    const body = { ...place, identity: knocks[0]?.identity, answer: 'let-in' };
    expect((await call(guest, 'POST', `/calls/${anna.id}/answer`, body)).status).toBe(403);
    await setAccess(place, 'open');
    const { identity } = await comeIn(askAsVisitor(place, { visitor: visitor() }));
    expect((await call(guest, 'POST', `/calls/${anna.id}/remove`, { ...place, identity })).status).toBe(403);
    expect((await call(guest, 'POST', `/calls/${anna.id}/show`, { ...place, path: null })).status).toBe(403);
});

test('someone removed has to knock again, and a colleague cannot remove a colleague', async () => {
    const place = await newMeeting('open');
    const owner = await comeIn(ask(anna, place));
    const vera = visitor();
    const { identity } = await comeIn(askAsVisitor(place, { visitor: vera }));
    await comeIn(ask(tom, place));
    const remove = (user: TestUser, target: string) =>
        call(user, 'POST', `/calls/${anna.id}/remove`, { ...place, identity: target });

    expect((await remove(tom, owner.identity)).status).toBe(403);
    await assertJson(await remove(tom, identity));
    expect(await askAsVisitor(place, { visitor: vera })).toEqual({ status: 'ask-first' });
    // Also under another name, although the meeting is open.
    expect(await askAsVisitor(place, { visitor: visitor('Eve') })).toEqual({ status: 'ask-first' });
});

test('after a removal everybody who is neither a colleague nor invited knocks, whatever the type becomes', async () => {
    const place = await newMeeting('open');
    const [otto, stan] = await Promise.all([freshUser('Otto'), createTestGuest('Stan')]);
    await comeIn(ask(anna, place));
    const { identity } = await comeIn(ask(tom, place));
    await setAccess(place, 'trusted');
    await assertJson(await call(anna, 'POST', `/calls/${anna.id}/remove`, { ...place, identity }));
    await setAccess(place, 'open');

    // Tom without his login is a visitor like any other.
    expect(await askAsVisitor(place, { visitor: visitor('Tom') })).toEqual({ status: 'ask-first' });
    expect(await ask(stan, place)).toEqual({ status: 'ask-first' });
    expect(await ask(tom, place)).toEqual({ status: 'ask-first' });
    await comeIn(ask(otto, place));
});

test('someone who may no longer be in the call is taken out by the window in it, and by no other window', async () => {
    const place = await newMeeting('open');
    await comeIn(ask(anna, place));
    const { room } = await comeIn(ask(guest, place));
    await setAccess(place, 'restricted');
    expect(await ask(guest, place, { join: false })).toEqual({ status: 'ask-first' });
    expect(await ask(guest, place)).toEqual({ status: 'ask-first' });
    expect(livekit.requests('RemoveParticipant', room)).toHaveLength(0);
    expect(await ask(guest, place, { room })).toEqual({ status: 'ended' });
    expect(livekit.requests('RemoveParticipant', room)).toHaveLength(1);
});

test('a member of the team that owns a Restricted meeting walks in and owns it, and another colleague knocks', async () => {
    const ctx = await getTestContext();
    const teamId = await createTeam(ctx, getPublicConfig().orgId, `Call team ${crypto.randomUUID()}`);
    await addMember(ctx, teamId, anna.id);
    const team = teamOwnerId(teamId);
    const made = await call(anna, 'POST', `/calls/${team}/meetings`, { title: 'Weekly', access: 'restricted' });
    const body = { meetingId: (await assertJson<Meeting>(made)).id, join: true };
    expect(await askAs(anna, team, body)).toMatchObject({
        status: 'come-in',
        access: 'restricted',
        ownsMeeting: true,
    });
    expect(await askAs(tom, team, body)).toEqual({ status: 'ask-first' });
});

test('with public links off a visitor must sign in and a guest knocks, even at an open meeting', async () => {
    const place = await newMeeting('open');
    await comeIn(ask(anna, place));
    await updateServerSettings({ sharing: { publicLinks: false } });
    try {
        expect(await askAsVisitor(place, { visitor: visitor() })).toEqual({ status: 'sign-in' });
        expect(await ask(guest, place)).toEqual({ status: 'ask-first' });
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

test("only its owner makes, changes and deletes an owner's meetings", async () => {
    const place = await newMeeting('restricted');
    const path = `/calls/${anna.id}/meetings`;
    expect((await call(tom, 'POST', path, { title: '', access: 'open' })).status).toBe(403);
    expect((await call(tom, 'PATCH', `${path}/${place.meetingId}`, { access: 'open' })).status).toBe(403);
    expect((await call(tom, 'DELETE', `${path}/${place.meetingId}`)).status).toBe(403);
    expect((await call(guest, 'POST', `/calls/${guest.id}/meetings`, { title: '', access: 'open' })).status).toBe(403);
});

test('deleting it ends its call at the next question of a colleague, also when two ask at once', async () => {
    const place = await newMeeting('trusted');
    const { room } = await comeIn(ask(tom, place));
    await comeIn(ask(anna, place));
    await assertJson(await call(anna, 'DELETE', `/calls/${anna.id}/meetings/${place.meetingId}`));
    const answers = await Promise.all([ask(tom, place, { room }), ask(anna, place, { room })]);
    expect(answers).toEqual([{ status: 'ended' }, { status: 'ended' }]);
    expect(livekit.rooms.has(room)).toBe(false);
});

test('one question about many meetings answers each in its place, and one that fails spoils no other', async () => {
    const [open, restricted] = [await newMeeting('open'), await newMeeting('restricted')];
    await comeIn(ask(anna, restricted));
    const meetingIds = [restricted.meetingId, open.meetingId, 'gone'];
    const look = (ids: string[]) => call(tom, 'POST', `/calls/${anna.id}/ask`, { meetingIds: ids });
    const ready = { status: 'ready', alreadyIn: false, call: { title: 'Weekly', people: [] } };
    const [asksFirst, notStarted] = [{ status: 'ask-first' }, { status: 'not-started' }];
    expect(await assertJson<unknown>(await look(meetingIds))).toEqual([asksFirst, ready, notStarted]);

    const { calls } = await getHome(anna.id);
    const { getMeeting } = calls;
    const read = spyOn(calls, 'getMeeting').mockImplementation(async (id) => {
        if (id === restricted.meetingId) throw new ApiError(503, 'Being restored');
        return getMeeting.call(calls, id);
    });
    expect(await assertJson<unknown>(await look(meetingIds))).toEqual([null, ready, notStarted]);
    expect((await look([restricted.meetingId])).status).toBe(503);
    read.mockRestore();
    for (const refused of [[], Array.from({ length: MAX_MEETINGS_ASKED + 1 }, () => open.meetingId)]) {
        expect((await look(refused)).status).toBe(422);
    }
});

test('looking starts no call, takes no place, and tells only a colleague who is there', async () => {
    const place = await newMeeting('open');
    const look = { join: false };
    expect(await ask(tom, place, look)).toEqual({
        status: 'ready',
        alreadyIn: false,
        call: { title: 'Weekly', people: [] },
    });
    expect(livekit.asked.filter(({ method }) => method === 'CreateRoom')).toHaveLength(0);

    await comeIn(ask(anna, place));
    expect(await ask(tom, place, look)).toMatchObject({ status: 'ready', alreadyIn: false });
    expect(await ask(guest, place, look)).toEqual({ status: 'ready', alreadyIn: false });
    expect(await askAsVisitor(place, { visitor: visitor(), ...look })).toEqual({ status: 'ready', alreadyIn: false });
    const show = await call(tom, 'POST', `/calls/${anna.id}/show`, { ...place, path: null });
    expect(show.status).toBe(403);
});

test('one address can take no more than ten places in an open call', async () => {
    const place = await newMeeting('open');
    await comeIn(ask(anna, place));
    const ip = freshIp();
    for (let i = 0; i < 10; i++) await comeIn(askAsVisitor(place, { visitor: visitor() }, ip));
    expect(await askAsVisitor(place, { visitor: visitor() }, ip)).toEqual({ status: 'full' });
    await comeIn(ask(tom, place));
});

test('a call holds no more people than its limit, and those in it stay', async () => {
    const place = await newMeeting('open');
    await comeIn(ask(anna, place));
    for (let i = 1; i < CALL_MAX_PEOPLE; i++) await comeIn(askAsVisitor(place, { visitor: visitor() }));
    expect(await ask(tom, place)).toEqual({ status: 'full' });
    await comeIn(ask(anna, place));
});

test('a new type and title count for who comes next, from the next question of a colleague', async () => {
    const place = await newMeeting('open');
    await comeIn(ask(anna, place));
    const change = { access: 'restricted', title: ' Budget ' };
    const path = `/calls/${anna.id}/meetings/${place.meetingId}`;
    expect(await assertJson(await call(anna, 'PATCH', path, change))).toMatchObject({ title: 'Budget' });
    expect((await comeIn(ask(anna, place))).title).toBe('Budget');
    expect(await askAsVisitor(place, { visitor: visitor() })).toEqual({ status: 'ask-first' });
});
