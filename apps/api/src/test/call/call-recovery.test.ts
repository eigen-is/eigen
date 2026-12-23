// After a restart the API reads the calls going on back from LiveKit, before it lets anyone in. The stand-in for
// LiveKit already has its rooms when the first question comes.

import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { CallAnswer } from '@workspace/lib/types/call';
import { getHome } from '../../lib/home';
import { referenceOfUser } from '../../lib/user/references';
import { assertJson, call, ensureServer, freshUser } from '../setup';

const rooms: { name: string; metadata: string }[] = [];
const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) => Response.json(request.url.endsWith('/ListRooms') ? { rooms } : {}),
});

beforeAll(async () => {
    process.env['LIVEKIT_URL'] = `http://127.0.0.1:${server.port}`;
    process.env['LIVEKIT_API_KEY'] = 'eigen';
    process.env['LIVEKIT_API_SECRET'] = 'a-secret-of-the-tests';
    await ensureServer();
});

afterAll(async () => {
    for (const key of ['LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET']) delete process.env[key];
    await server.stop(true);
});

test('a call goes on in its room, although another room can not be read', async () => {
    const anna = await freshUser('Anna');
    const home = await getHome(anna.id);
    const { id: meetingId } = await home.calls.createMeeting('Weekly', 'trusted', referenceOfUser(home.user));
    rooms.push({ name: 'unreadable', metadata: '' });
    rooms.push({
        name: 'still-going',
        metadata: JSON.stringify({ meeting: { ownerId: anna.id, meetingId }, showing: null }),
    });

    const answer: CallAnswer = await assertJson(await call(anna, 'POST', `/calls/${anna.id}/ask`, { meetingId }));
    expect(answer).toMatchObject({ status: 'come-in', room: 'still-going', title: 'Weekly' });
});
