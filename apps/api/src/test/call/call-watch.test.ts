// While a call goes on, the API looks every five seconds at who is in LiveKit's rooms, and takes out who should no longer
// be there. The clock is the test's own.

import { afterAll, beforeAll, beforeEach, expect, jest, spyOn, test } from 'bun:test';
import type { CallAnswer, Meeting, MeetingAccess } from '@workspace/lib/types/call';
import { eventLoopTurn } from '../../lib/core/stream';
import { askAsVisitor, installFakeLivekit, visitor } from '../livekit-test-helpers';
import type { TestUser } from '../setup';
import { assertJson, call, ensureServer, freshIp, freshUser } from '../setup';

const livekit = installFakeLivekit();
const LOOK_MS = 5000;

let timers: ReturnType<typeof spyOn<typeof globalThis, 'setTimeout'>>;
let anna: TestUser;
let tom: TestUser;
beforeAll(async () => {
    await ensureServer();
    [anna, tom] = await Promise.all([freshUser('Anna'), freshUser('Tom')]);
    // For the whole file, since the timer of the next look outlives a test.
    jest.useFakeTimers();
    timers = spyOn(globalThis, 'setTimeout');
});
beforeEach(() => {
    livekit.rooms.clear();
    livekit.broken.clear();
});
afterAll(() => {
    timers.mockRestore();
    jest.useRealTimers();
});

async function newMeeting(access: MeetingAccess = 'trusted'): Promise<string> {
    const body = { title: 'Weekly', access };
    return (await assertJson<Meeting>(await call(anna, 'POST', `/calls/${anna.id}/meetings`, body))).id;
}

const ask = async (user: TestUser, meetingId: string): Promise<CallAnswer> =>
    assertJson(await call(user, 'POST', `/calls/${anna.id}/ask`, { meetingId, join: true }));

function connect(answer: CallAnswer) {
    if (answer.status !== 'come-in') throw new Error(`Expected to come in, got ${answer.status}`);
    livekit.connect(answer.room, { identity: answer.identity, name: 'Someone', metadata: '{}' });
    return answer;
}

const comeIn = async (user: TestUser, meetingId: string) => connect(await ask(user, meetingId));

// Moves the clock to the next look and waits until `holds` does and the look after it is due. Only a failing test takes
// all the turns, which are many because a busy machine spends thousands of them on one look.
async function look(holds: () => boolean): Promise<void> {
    const looks = () => livekit.asked.filter(({ method }) => method === 'ListRooms').length;
    const planned = () => timers.mock.calls.filter(([, ms]) => ms === LOOK_MS).length;
    const [before, plannedBefore] = [looks(), planned()];
    jest.advanceTimersByTime(LOOK_MS);
    const done = () => looks() > before && holds() && planned() > plannedBefore;
    for (let turn = 0; turn < 200_000 && !done(); turn++) await eventLoopTurn();
    expect(looks()).toBeGreaterThan(before);
    expect(holds()).toBe(true);
}
const looked = (room: string) => {
    const before = livekit.requests('ListParticipants', room).length;
    return () => livekit.requests('ListParticipants', room).length > before;
};

test('someone whose page stopped asking is taken out, although another room fails', async () => {
    const [broken, meetingId] = [await newMeeting(), await newMeeting()];
    livekit.broken.add((await comeIn(anna, broken)).room);
    const { room, identity } = await comeIn(tom, meetingId);
    for (let seconds = 5; seconds <= 45; seconds += 5) await look(looked(room));
    expect(livekit.requests('RemoveParticipant', room)).toHaveLength(0);
    await look(() => livekit.requests('RemoveParticipant', room).length === 1);
    expect(livekit.requests('RemoveParticipant', room)[0]?.body).toMatchObject({ identity });
});

test('a removal that LiveKit failed is done at the next look', async () => {
    const meetingId = await newMeeting();
    await comeIn(anna, meetingId);
    const { room, identity } = await comeIn(tom, meetingId);
    livekit.broken.add(room);
    const removed = await call(anna, 'POST', `/calls/${anna.id}/remove`, { meetingId, identity });
    expect(removed.status).toBe(503);

    livekit.broken.clear();
    const before = livekit.requests('RemoveParticipant', room).length;
    await look(() => livekit.requests('RemoveParticipant', room).length > before);
    expect(livekit.requests('RemoveParticipant', room).at(-1)?.body).toMatchObject({ identity });
});

test('a call ends a minute after its last colleague left, at a later look when LiveKit fails the first time', async () => {
    // Another call keeps the looks going.
    await comeIn(tom, await newMeeting());
    const { room } = await comeIn(anna, await newMeeting());
    await look(looked(room));
    livekit.rooms.get(room)?.people.splice(0);
    for (let seconds = 5; seconds <= 60; seconds += 5) await look(looked(room));
    expect(livekit.requests('DeleteRoom', room)).toHaveLength(0);
    livekit.broken.add('DeleteRoom');
    const logged = spyOn(console, 'error').mockImplementation(() => {});
    await look(() => livekit.requests('DeleteRoom', room).length === 1);
    logged.mockRestore();
    livekit.broken.clear();
    await look(() => !livekit.rooms.has(room));
});

test('a token used after its seat lapsed gets nobody in past the limit', async () => {
    const meetingId = await newMeeting('open');
    const { room } = await comeIn(anna, meetingId);
    const ip = freshIp();
    const late = await askAsVisitor(anna.id, { meetingId, visitor: visitor() }, ip);
    for (let seconds = 5; seconds <= 50; seconds += 5) {
        await ask(anna, meetingId);
        await look(looked(room));
    }
    // Ten from one address is the most.
    for (let i = 0; i < 10; i++) connect(await askAsVisitor(anna.id, { meetingId, visitor: visitor() }, ip));
    const { identity } = connect(late);
    const removals = () =>
        livekit.requests('RemoveParticipant', room).filter(({ body }) => body['identity'] === identity).length;
    const before = removals();
    await look(() => removals() > before);
});

test('someone who connects for half a minute keeps their seat', async () => {
    const meetingId = await newMeeting('open');
    const { room } = await comeIn(anna, meetingId);
    const slow = await askAsVisitor(anna.id, { meetingId, visitor: visitor() });
    for (let seconds = 5; seconds <= 30; seconds += 5) await look(looked(room));
    connect(slow);
    await look(looked(room));
    expect(livekit.requests('RemoveParticipant', room)).toHaveLength(0);
});

test('someone in the call stays, and can reload, when the type becomes stricter, and someone removed does not', async () => {
    const meetingId = await newMeeting('open');
    const { room } = await comeIn(anna, meetingId);
    const { identity } = await comeIn(tom, meetingId);
    const vera = visitor();
    connect(await askAsVisitor(anna.id, { meetingId, visitor: vera }));
    await look(looked(room));
    const at = `/calls/${anna.id}`;
    await assertJson(await call(anna, 'PATCH', `${at}/meetings/${meetingId}`, { access: 'restricted' }));
    await assertJson(await call(anna, 'POST', `${at}/remove`, { meetingId, identity }));
    await ask(anna, meetingId);

    expect(await askAsVisitor(anna.id, { meetingId, visitor: vera, room })).toMatchObject({ status: 'come-in' });
    expect(await askAsVisitor(anna.id, { meetingId, visitor: vera })).toMatchObject({ status: 'come-in' });
    expect(await askAsVisitor(anna.id, { meetingId, visitor: visitor() })).toEqual({ status: 'ask-first' });
    expect(await ask(tom, meetingId)).toEqual({ status: 'ask-first' });
});
