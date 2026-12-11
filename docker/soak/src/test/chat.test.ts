import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chatMarkerOf, compareChat, makeChat, membershipAgrees } from '../chat';
import type { Stack } from '../client';
import { ipOf, makeClient } from '../client';
import type { AccessChange, OpRow, Run, User } from '../lib';
import { isTolerated, lines, readKnobs, tools } from '../lib';

test('a marker sits in the message', () => {
    expect(chatMarkerOf('cm3x57 from u3')).toBe('cm3x57');
    expect(chatMarkerOf('[canary] cnry0a1b2c3d4e5f6a7b')).toBeUndefined();
    expect(chatMarkerOf('The soak starts here.')).toBeUndefined();
});

test('every acknowledged post is listed, an uncertain one may be either way, and no post appears from nowhere', () => {
    const room = { posts: { cm0x1: { by: 0, acked: true }, cm1x2: { by: 1, acked: false } } };
    expect(compareChat(room, ['cm0x1 from u0', '[canary] cnry0a1b2c3d4e5f6a7b']).map((p) => p.what)).toEqual([
        'uncertain',
    ]);
    expect(compareChat(room, ['cm0x1 from u0', 'cm1x2 from u1']).every(isTolerated)).toBe(true);
    expect(compareChat(room, ['cm1x2 from u1', 'cm4x9 from u4'])).toEqual([
        { what: 'LOST_EDIT', detail: 'chat cm0x1 by u0 acknowledged, missing' },
        { what: 'uncertain', detail: 'chat cm1x2' },
        { what: 'chat markers', detail: 'cm4x9 listed, never posted' },
    ]);
});

const root = mkdtempSync(join(tmpdir(), 'soak-chat-test-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

type Seen = { method: string; path: string; query: string; body: string };

// Two users against a fake Eigen: u0 owns a room u1 is a member of, with the access log `access`.
async function chatRun(access: AccessChange<'member'>[], answer: (seen: Seen) => Response) {
    const seen: Seen[] = [];
    const eigen = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch: async (request) => {
            const url = new URL(request.url);
            const row = { method: request.method, path: url.pathname, query: url.search, body: await request.text() };
            seen.push(row);
            return answer(row);
        },
    });
    const dir = mkdtempSync(join(root, 'run-'));
    const room = { ownerId: 'u0', mountId: 'default', chatId: 'c0', posts: {}, owner: 0, member: 1, access };
    writeFileSync(join(dir, 'chat.json'), JSON.stringify({ counter: 0, room: null, rooms: [room], canaries: [] }));
    const stack: Stack = {
        run: 'test',
        project: 'test',
        base: `http://127.0.0.1:${eigen.port}`,
        origin: 'http://localhost',
        api: '',
        minio: '',
        postfix: '',
        dovecot: '',
        imapsPort: 0,
        adminEmail: '',
        adminPassword: '',
        s3: { endpoint: '', bucket: '', prefix: '', accessKeyId: '', secretAccessKey: '', region: '' },
    };
    const user = (i: number): User => ({
        ...makeClient({ dir, stack, name: `u${i}`, ip: ipOf(i), ratePerMin: 600 }),
        id: `u${i}`,
        email: `u${i}@eigen.test`,
        password: 'pw',
        i,
        tools: tools(() => 0.9),
    });
    const users = [user(0), user(1)];
    const run: Run = { dir, stack, knobs: readKnobs(), admin: users[0], outsider: users[1], users, windows: [] };
    const chat = makeChat(run);
    const op = async (name: string, by: number) => {
        await chat.ops.find((o) => o.name === name)?.run(users[by]);
        chat.save();
    };
    const saved = () => JSON.parse(readFileSync(join(dir, 'chat.json'), 'utf8')).rooms[0];
    const rows = () => lines<OpRow>(join(dir, 'ops-w0.jsonl')).concat(lines<OpRow>(join(dir, 'ops-w1.jsonl')));
    return { chat, op, saved, rows, seen, stop: () => eigen.stop(true) };
}

const removed: AccessChange<'member'>[] = [
    { from: 1, to: 2, level: 'member' },
    { from: 3, to: 4, level: 'none' },
];
const inFlight: AccessChange<'member'>[] = [
    { from: 1, to: 2, level: 'member' },
    { from: 3, to: Date.now() + 3_600_000, level: 'none' },
];
const message = (content: string) => Response.json({ id: 'm1', content });

test('after a certain removal the member refused a post keeps no belief of it, and a post it took is a LEAK', async () => {
    const refused = await chatRun(removed, () => new Response('Forbidden', { status: 403 }));
    await refused.op('member post', 1);
    refused.stop();
    expect(refused.rows().map((r) => [r.op, r.cls])).toEqual([['member post', 'refused']]);
    expect(refused.saved().posts).toEqual({});
    expect(refused.seen.map((s) => `${s.method} ${s.path}`)).toEqual(['POST /chat/u0/default/c0/messages']);
    const taken = await chatRun(removed, (s) => message(JSON.parse(s.body).content));
    await taken.op('member post', 1);
    taken.stop();
    expect(taken.rows().map((r) => r.cls)).toEqual(['LEAK']);
});

test('while a change is in flight a refused post is an ACCESS_RACE and gone, and a post the server took is acknowledged', async () => {
    const refused = await chatRun(inFlight, () => new Response('Not found', { status: 404 }));
    await refused.op('member post', 1);
    refused.stop();
    expect(refused.rows().map((r) => r.cls)).toEqual(['ACCESS_RACE']);
    expect(refused.saved().posts).toEqual({});
    const taken = await chatRun(inFlight, (s) => message(JSON.parse(s.body).content));
    await taken.op('member post', 1);
    taken.stop();
    expect(taken.rows().map((r) => r.cls)).toEqual(['ok']);
    expect(Object.values(taken.saved().posts)).toEqual([{ by: 1, acked: true }]);
});

test('after a certain removal a read with messages is a LEAK, and an empty page a refusal', async () => {
    const leak = await chatRun(removed, () => Response.json([{ id: 'm1', content: 'cm0x1 from u0' }]));
    await leak.op('member read', 1);
    leak.stop();
    expect(leak.rows().map((r) => [r.op, r.cls])).toEqual([['member read', 'LEAK']]);
    const empty = await chatRun(removed, () => Response.json([]));
    await empty.op('member read', 1);
    empty.stop();
    expect(empty.rows().map((r) => r.cls)).toEqual(['refused']);
});

test('a chat lists by its members as the certain membership says, and in a race either way', () => {
    expect(membershipAgrees('member', true)).toBe(true);
    expect(membershipAgrees('none', false)).toBe(true);
    expect(membershipAgrees('race', true)).toBe(true);
    expect(membershipAgrees('race', false)).toBe(true);
    expect(membershipAgrees('member', false)).toBe(false);
    expect(membershipAgrees('none', true)).toBe(false);
});

const listsRoom = (s: Seen, other: Response) =>
    s.path.endsWith('/by-members') ? Response.json({ matches: [{ path: { id: 'c0' }, canWrite: true }] }) : other;

test('the owner finds its room by its member, then takes the member out through the ACL and logs it', async () => {
    const run = await chatRun(removed.slice(0, 1), (s) => listsRoom(s, Response.json({ success: true })));
    await run.op('member', 0);
    run.stop();
    expect(run.seen.map((s) => `${s.method} ${s.path}${s.query} ${s.body}`)).toEqual([
        'GET /chat/u0/rooms/by-members?members=u1 ',
        'PUT /drive/u0/default/path/c0/acl {"remove":["u1"]}',
    ]);
    expect(run.saved().access.map((c: AccessChange<'member'>) => c.level)).toEqual(['member', 'none']);
    expect(run.rows().map((r) => [r.op, r.cls])).toEqual([
        ['by-members', 'ok'],
        ['remove member', 'ok'],
    ]);
});

test('a room found by a member it certainly lost fails, and the owner lets the member back in by an invite', async () => {
    const run = await chatRun(removed, (s) =>
        listsRoom(s, Response.json({ alreadyHasAccess: false, targetPathId: 'c0' })),
    );
    await run.op('member', 0);
    run.stop();
    expect(run.seen.map((s) => `${s.method} ${s.path} ${s.body}`)[1]).toBe(
        'POST /chat/u0/default/c0/invite {"member":"u1"}',
    );
    expect(run.saved().access.at(-1).level).toBe('member');
    expect(run.rows().map((r) => [r.op, r.cls])).toEqual([
        ['by-members', 'ok'],
        ['by-members', 'FAIL_OUTCOME'],
        ['invite member', 'ok'],
    ]);
});

test('a change without a clear answer is logged as unknown once answered', async () => {
    const run = await chatRun(removed.slice(0, 1), (s) => listsRoom(s, new Response('down', { status: 500 })));
    await run.op('member', 0);
    run.stop();
    const [, change] = run.saved().access;
    expect(change.level).toBe('unknown');
    expect(typeof change.to).toBe('number');
});

test('the revoke takes every member out of its room and leaves a canary there for the sweep', async () => {
    const run = await chatRun(removed.slice(0, 1), (s) =>
        s.method === 'POST' ? message(JSON.parse(s.body).content) : Response.json({ success: true }),
    );
    await run.chat.revokeAll?.();
    run.stop();
    expect(run.seen.map((s) => `${s.method} ${s.path}`)).toEqual([
        'PUT /drive/u0/default/path/c0/acl',
        'POST /chat/u0/default/c0/messages',
        'POST /chat/u0/default/c0/messages',
    ]);
    const [canary] = run.chat.canaryTokens();
    expect(canary).toMatchObject({ owner: 0, team: false, searchable: false });
    expect(run.seen[1].body).toContain(canary.token);
    expect(canary.paths).toEqual(['/chat/u0/default/c0/messages?limit=1&before=m1']);
    expect(run.saved().access.at(-1).level).toBe('none');
});

test('after a change without a clear answer the owner reads the room ACL first, which settles it', async () => {
    const unclear: AccessChange<'member'>[] = [
        { from: 1, to: 2, level: 'member' },
        { from: 3, to: 4, level: 'unknown' },
    ];
    const run = await chatRun(unclear, (s) => {
        if (s.path === '/drive/u0/default/path/c0') return Response.json({ id: 'c0', acl: [] });
        if (s.path.endsWith('/by-members')) return Response.json({ matches: [] });
        return Response.json({ alreadyHasAccess: false, targetPathId: 'c0' });
    });
    await run.op('member', 0);
    run.stop();
    expect(run.seen.map((s) => `${s.method} ${s.path}`)).toEqual([
        'GET /drive/u0/default/path/c0',
        'GET /chat/u0/rooms/by-members',
        'POST /chat/u0/default/c0/invite',
    ]);
    expect(run.saved().access.map((c: AccessChange<'member'>) => c.level)).toEqual(['member', 'none', 'member']);
});
