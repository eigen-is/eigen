// After a restart the API reads the calls going on back from LiveKit, before it lets anyone in. The stand-in for
// LiveKit already has its rooms when the first question comes.

import { beforeAll, expect, test } from 'bun:test';
import type { CallAnswer } from '@workspace/lib/types/call';
import { getHome } from '../../lib/home';
import { referenceOfUser } from '../../lib/user/references';
import { installFakeLivekit } from '../livekit-test-helpers';
import { assertJson, call, ensureServer, freshUser } from '../setup';

const livekit = installFakeLivekit();
beforeAll(ensureServer);

test('a call goes on in its room, although another room can not be read', async () => {
    const anna = await freshUser('Anna');
    const home = await getHome(anna.id);
    const { id: meetingId } = await home.calls.createMeeting('Weekly', 'trusted', referenceOfUser(home.user));
    livekit.rooms.set('unreadable', { metadata: '', people: [] });
    const metadata = JSON.stringify({ meeting: { ownerId: anna.id, meetingId }, showing: null });
    livekit.rooms.set('still-going', { metadata, people: [] });

    const answer: CallAnswer = await assertJson(
        await call(anna, 'POST', `/calls/${anna.id}/ask`, { meetingId, join: true }),
    );
    expect(answer).toMatchObject({ status: 'come-in', room: 'still-going', title: 'Weekly' });
});
