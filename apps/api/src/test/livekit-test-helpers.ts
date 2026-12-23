// A stand-in for LiveKit, the media server of calls: it keeps rooms, records what the API asked of it, and has in a room
// whom the test puts there.

import { afterAll, beforeAll } from 'bun:test';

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
    const saved = KEYS.map((key) => process.env[key]);
    beforeAll(() => {
        process.env['LIVEKIT_URL'] = `http://127.0.0.1:${server.port}`;
        process.env['LIVEKIT_API_KEY'] = 'eigen';
        process.env['LIVEKIT_API_SECRET'] = 'a-secret-of-the-tests';
    });
    afterAll(async () => {
        for (const [i, key] of KEYS.entries()) {
            if (saved[i] === undefined) delete process.env[key];
            else process.env[key] = saved[i];
        }
        await server.stop(true);
    });

    return {
        rooms,
        asked,
        broken,
        connect: (room: string, person: Participant) => rooms.get(room)?.people.push(person),
        requests: (method: string, room: string) =>
            asked.filter((request) => request.method === method && request.body['room'] === room),
    };
}
