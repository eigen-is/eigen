// A stand-in for LiveKit, the media server of calls: it keeps rooms, records what the API asked of it, and has in a room
// whom the test puts there. Beside it the question of a call page without a login.

import { afterAll, beforeEach } from 'bun:test';
import type { CallAnswer, CallQuestion } from '@workspace/lib/types/call';
import { restoreEnvAfterEach } from './env-test-helpers';
import { app, assertJson, freshIp } from './setup';

const KEYS = ['LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET'];

type Participant = { identity: string; name: string; metadata: string };

export function installFakeLivekit() {
    const rooms = new Map<string, { metadata: string; people: Participant[] }>();
    const asked: { method: string; body: Record<string, unknown> }[] = [];
    // The rooms and the methods whose every request fails.
    const broken = new Set<string>();

    const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch: async (request) => {
            const method = new URL(request.url).pathname.split('/').at(-1) ?? '';
            const body = await request.json();
            asked.push({ method, body });
            if (broken.has(body.room) || broken.has(method)) return new Response('broken', { status: 500 });
            if (method === 'CreateRoom') rooms.set(body.name, { metadata: body.metadata, people: [] });
            if (method === 'DeleteRoom' && !rooms.delete(body.room)) return new Response('no room', { status: 404 });
            if (method === 'ListRooms') {
                return Response.json({ rooms: [...rooms].map(([name, { metadata }]) => ({ name, metadata })) });
            }
            if (method === 'ListParticipants') return Response.json({ participants: rooms.get(body.room)?.people });
            return Response.json({});
        },
    });
    restoreEnvAfterEach(KEYS);
    beforeEach(() => {
        process.env['LIVEKIT_URL'] = `http://127.0.0.1:${server.port}`;
        process.env['LIVEKIT_API_KEY'] = 'eigen';
        process.env['LIVEKIT_API_SECRET'] = 'a-secret-of-the-tests';
    });
    afterAll(() => server.stop(true));

    return {
        rooms,
        asked,
        broken,
        connect: (room: string, person: Participant) => rooms.get(room)?.people.push(person),
        requests: (method: string, room: string) =>
            asked.filter((request) => request.method === method && request.body['room'] === room),
    };
}

export const visitor = (name = 'Vera') => ({ key: crypto.randomUUID(), name });

export async function askAsVisitor(
    ownerId: string,
    question: CallQuestion & { meetingId: string },
    ip = freshIp(),
): Promise<CallAnswer> {
    const request = new Request(`http://localhost/calls/${ownerId}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Real-IP': ip },
        body: JSON.stringify({ join: true, ...question }),
    });
    return assertJson(await app.handle(request));
}
