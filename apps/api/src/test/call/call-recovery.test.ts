// After a restart the API reads the calls going on back from LiveKit, before it lets anyone in. The stand-in for
// LiveKit already has its rooms when the first question comes.

import { beforeAll, expect, test } from 'bun:test';
import type { CallAnswer, CallQuestion, ShownDocument } from '@workspace/lib/types/call';
import type { DrivePath } from '@workspace/lib/types/drive';
import { getHome } from '../../lib/home';
import { referenceOfUser } from '../../lib/user/references';
import { installFakeLivekit } from '../livekit-test-helpers';
import type { TestUser } from '../setup';
import { app, assertJson, call, driveGet, drivePost, ensureServer, firstMountId, freshIp, freshUser } from '../setup';

const livekit = installFakeLivekit();
const TOM = { identity: 'a'.repeat(64), name: 'Tom', metadata: JSON.stringify({ kind: 'colleague' }) };

let anna: TestUser;

// Rooms are read back once, before the first question, so every test's room is there from the start.
beforeAll(async () => {
    await ensureServer();
    anna = await freshUser('Anna');
    livekit.rooms.set('unreadable', { metadata: '', people: [] });
    const mountId = await firstMountId(anna.sessionToken, anna.id);
    const root = await driveGet(anna.sessionToken, anna.id, mountId, 'root');
    const at = `folder/${root.id}/create/doc`;
    const doc = await drivePost<DrivePath>(anna.sessionToken, anna.id, mountId, at, { fileName: 'Plan' });
    await roomOf('shown', { ownerId: anna.id, mountId, pathId: doc.id, type: doc.type, by: 'Tom' });
    await roomOf('knocked-on', null);
});

const meetings = new Map<string, string>();

async function roomOf(name: string, showing: ShownDocument | null): Promise<void> {
    const home = await getHome(anna.id);
    const { id: meetingId } = await home.calls.createMeeting('Weekly', 'trusted', referenceOfUser(home.user));
    meetings.set(name, meetingId);
    const metadata = JSON.stringify({ meeting: { ownerId: anna.id, meetingId }, showing });
    livekit.rooms.set(name, { metadata, people: [TOM] });
}

test('a call goes on in its room with its people and its document, although another room can not be read', async () => {
    const ask = async (question: CallQuestion): Promise<CallAnswer> =>
        assertJson(
            await call(anna, 'POST', `/calls/${anna.id}/ask`, { meetingId: meetings.get('shown'), ...question }),
        );
    expect(await ask({})).toMatchObject({ status: 'ready', call: { title: 'Weekly', people: [{ name: 'Tom' }] } });
    expect(await ask({ join: true })).toMatchObject({
        status: 'come-in',
        room: 'shown',
        title: 'Weekly',
        showing: { by: 'Tom', name: 'Plan' },
    });
});

test('a visitor can knock before anybody in the call asked again', async () => {
    const visitor = { key: crypto.randomUUID(), name: 'Vera' };
    const asked = new Request(`http://localhost/calls/${anna.id}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Real-IP': freshIp() },
        body: JSON.stringify({ meetingId: meetings.get('knocked-on'), visitor, knock: true }),
    });
    expect(await assertJson<CallAnswer>(await app.handle(asked))).toEqual({ status: 'waiting' });
});
