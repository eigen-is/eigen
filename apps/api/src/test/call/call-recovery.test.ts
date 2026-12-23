// After a restart the API reads the calls going on back from LiveKit, before it lets anyone in. The stand-in for
// LiveKit already has its rooms when the first question comes.

import { beforeAll, expect, spyOn, test } from 'bun:test';
import type { CallAnswer, CallQuestion, MeetingAccess, ShownDocument } from '@workspace/lib/types/call';
import type { DrivePath } from '@workspace/lib/types/drive';
import { getAuthSecret } from '../../lib/config/server-config';
import { ApiError } from '../../lib/core';
import { getHome } from '../../lib/home';
import { referenceOfUser } from '../../lib/user/references';
import { askAsVisitor, installFakeLivekit, visitor } from '../livekit-test-helpers';
import type { TestUser } from '../setup';
import { assertJson, call, driveGet, drivePost, ensureServer, firstMountId, freshUser } from '../setup';

const livekit = installFakeLivekit();
const TOM = { identity: 'a'.repeat(64), name: 'Tom', metadata: JSON.stringify({ kind: 'colleague' }) };

const vera = visitor();

let anna: TestUser;
let bea: TestUser;

// Rooms are read back once, before the first question, so every test's room is there from the start.
beforeAll(async () => {
    await ensureServer();
    [anna, bea] = await Promise.all([freshUser('Anna'), freshUser('Bea')]);
    livekit.rooms.set('unreadable', { metadata: '', people: [] });
    const mountId = await firstMountId(anna.sessionToken, anna.id);
    const root = await driveGet(anna.sessionToken, anna.id, mountId, 'root');
    const at = `folder/${root.id}/create/doc`;
    const doc = await drivePost<DrivePath>(anna.sessionToken, anna.id, mountId, at, { fileName: 'Plan' });
    await roomOf('shown', { ownerId: anna.id, mountId, pathId: doc.id, type: doc.type, by: 'Tom' });
    await roomOf('knocked-on', null);
    await roomOf('come-back', null, veraIn('come-back'));
    await roomOf('unanswered', null, TOM, bea, 'open');
    const { calls } = await getHome(bea.id);
    spyOn(calls, 'getMeeting').mockRejectedValueOnce(new ApiError(503, 'Being restored'));
});

const meetings = new Map<string, string>();

async function roomOf(
    name: string,
    showing: ShownDocument | null,
    person = TOM,
    owner = anna,
    access: MeetingAccess = 'trusted',
): Promise<void> {
    const home = await getHome(owner.id);
    const { id: meetingId } = await home.calls.createMeeting('Weekly', access, referenceOfUser(home.user));
    meetings.set(name, meetingId);
    const metadata = JSON.stringify({ meeting: { ownerId: owner.id, meetingId }, showing });
    livekit.rooms.set(name, { metadata, people: [person] });
}

// As the API named her in that room before it restarted.
function veraIn(room: string) {
    const hash = new Bun.CryptoHasher('sha256', getAuthSecret());
    const identity = hash.update(`eigen-call:identity:${room}:visitor:${vera.key}`).digest('hex');
    return { identity, name: vera.name, metadata: JSON.stringify({ kind: 'visitor' }) };
}

const meetingIn = (room: string) => String(meetings.get(room));

test('a call goes on in its room with its people and its document, although another room can not be read', async () => {
    const ask = async (question: CallQuestion): Promise<CallAnswer> =>
        assertJson(await call(anna, 'POST', `/calls/${anna.id}/ask`, { meetingId: meetingIn('shown'), ...question }));
    expect(await ask({})).toMatchObject({ status: 'ready', call: { title: 'Weekly', people: [{ name: 'Tom' }] } });
    expect(await ask({ join: true })).toMatchObject({
        status: 'come-in',
        room: 'shown',
        title: 'Weekly',
        showing: { by: 'Tom', name: 'Plan' },
    });
});

test('a visitor can knock before anybody in the call asked again', async () => {
    const question = { meetingId: meetingIn('knocked-on'), visitor: visitor(), knock: true };
    expect(await askAsVisitor(anna.id, question)).toEqual({ status: 'waiting' });
});

test('someone who was in the call comes back without a knock', async () => {
    const meetingId = meetingIn('come-back');
    expect(await askAsVisitor(anna.id, { meetingId, visitor: visitor() })).toEqual({ status: 'ask-first' });
    expect(await askAsVisitor(anna.id, { meetingId, visitor: vera })).toMatchObject({ status: 'come-in' });
});

test('an open meeting whose Home could not answer is restricted until a colleague asks', async () => {
    const question = { meetingId: meetingIn('unanswered'), visitor: visitor() };
    expect(await askAsVisitor(bea.id, question)).toEqual({ status: 'ask-first' });
    const { meetingId } = question;
    await assertJson(await call(anna, 'POST', `/calls/${bea.id}/ask`, { meetingId, join: true }));
    expect(await askAsVisitor(bea.id, question)).toMatchObject({ status: 'come-in' });
});
