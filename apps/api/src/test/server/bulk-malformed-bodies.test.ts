import { beforeAll, describe, expect, test } from 'bun:test';
import { MAX_BULK_IDS } from '@workspace/lib/constants/bulk';
import { MAILBOX_ARCHIVE } from '@workspace/lib/constants/mailboxes';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { DriveCopyResult, DrivePath } from '@workspace/lib/types/drive';
import type { TestUser } from '../setup';
import { assertJson, authedRequest, driveGet, getTestContext } from '../setup';

// Every bulk route of Drive and Mail, with the rest of a valid body beside its ids.
type BulkRoute = { method: string; path: string; rest: () => object };

const MOUNT = 'default';
const REFUSED = [400, 413, 422];

let alice: TestUser;
let bob: TestUser;
let rootId: string;

const ROUTES: BulkRoute[] = [
    { method: 'POST', path: `/drive/:ownerId/${MOUNT}/path/delete`, rest: () => ({}) },
    { method: 'PUT', path: `/drive/:ownerId/${MOUNT}/path/move`, rest: () => ({ targetParentId: rootId }) },
    {
        method: 'POST',
        path: `/drive/:ownerId/${MOUNT}/path/copy`,
        rest: () => ({ targetOwnerId: alice.id, targetMountId: MOUNT, targetParentId: rootId }),
    },
    { method: 'POST', path: `/drive/:ownerId/${MOUNT}/path/compress`, rest: () => ({}) },
    { method: 'POST', path: `/drive/:ownerId/${MOUNT}/trash/restore`, rest: () => ({}) },
    { method: 'POST', path: `/drive/:ownerId/${MOUNT}/trash/delete`, rest: () => ({}) },
    { method: 'POST', path: '/mail/:ownerId/message/delete', rest: () => ({}) },
    { method: 'PUT', path: '/mail/:ownerId/message/move', rest: () => ({ mailbox: MAILBOX_ARCHIVE }) },
    { method: 'PUT', path: '/mail/:ownerId/message/flags', rest: () => ({ read: true }) },
];

const OVER_CAP = `${MAX_BULK_IDS + 1} ids`;

// The refusals drive/drive-bulk.test.ts and mail/mail-bulk.test.ts already prove.
const PROVEN: Record<string, string[]> = {
    [`/drive/:ownerId/${MOUNT}/path/move`]: ['an empty list', OVER_CAP, 'a 300-character id'],
    [`/drive/:ownerId/${MOUNT}/path/delete`]: [OVER_CAP],
    '/mail/:ownerId/message/move': ['an empty list', OVER_CAP, 'a 300-character id'],
};

const ghost = crypto.randomUUID();

// The bodies that are no list of ids, each refused before the route reads one. `rest` is the route's other fields, so
// only the ids are wrong.
const REFUSED_BODIES: { name: string; body: (rest: object) => string }[] = [
    { name: 'garbage JSON', body: () => '{"ids": [' },
    { name: 'a null body', body: () => 'null' },
    { name: 'ids as a string', body: (rest) => JSON.stringify({ ...rest, ids: 'abc' }) },
    { name: 'ids as numbers', body: (rest) => JSON.stringify({ ...rest, ids: [1, 2, 3] }) },
    { name: 'ids as null', body: (rest) => JSON.stringify({ ...rest, ids: null }) },
    { name: 'ids as objects', body: (rest) => JSON.stringify({ ...rest, ids: [{ id: ghost }] }) },
    { name: 'no ids', body: (rest) => JSON.stringify(rest) },
    { name: 'an empty list', body: (rest) => JSON.stringify({ ...rest, ids: [] }) },
    {
        name: OVER_CAP,
        body: (rest) =>
            JSON.stringify({ ...rest, ids: Array.from({ length: MAX_BULK_IDS + 1 }, () => crypto.randomUUID()) }),
    },
    { name: 'a 300-character id', body: (rest) => JSON.stringify({ ...rest, ids: ['x'.repeat(300)] }) },
];

function urlOf(route: BulkRoute, ownerId = alice.id): string {
    return route.path.replace(':ownerId', ownerId);
}

function send(route: BulkRoute, body: string, contentType = 'application/json', ownerId = alice.id): Promise<Response> {
    return authedRequest(alice.sessionToken, urlOf(route, ownerId), {
        method: route.method,
        headers: { 'Content-Type': contentType },
        body,
    });
}

beforeAll(async () => {
    const ctx = await getTestContext();
    alice = ctx.alice.user;
    bob = ctx.bob.user;
    rootId = (await driveGet<DrivePath>(alice.sessionToken, alice.id, MOUNT, 'root')).id;
});

describe.each(ROUTES)('$method $path', (route) => {
    for (const { name, body } of REFUSED_BODIES) {
        if (PROVEN[route.path]?.includes(name)) continue;
        test(`refuses ${name}`, async () => {
            expect(REFUSED).toContain((await send(route, body(route.rest()))).status);
        });
    }

    test('refuses a JSON body sent as text/plain', async () => {
        const res = await send(route, JSON.stringify({ ...route.rest(), ids: [ghost] }), 'text/plain');
        expect(REFUSED).toContain(res.status);
    });

    test('refuses garbage JSON on another owner too', async () => {
        expect([...REFUSED, 403]).toContain((await send(route, '{"ids": [', 'application/json', bob.id)).status);
    });

    // An id is a key the route looks up, never a path it walks, so these name nothing: skipped, failed by a copy, or nothing to zip.
    test('takes traversal names and a ghost named three times as ids of nothing', async () => {
        const ids = ['../../etc/passwd', '..', '.trash', '%2e%2e', 'a/b', ghost, ghost, ghost];
        const res = await send(route, JSON.stringify({ ...route.rest(), ids }));
        if (route.path.endsWith('/path/copy')) {
            const { copies, failed } = await assertJson<DriveCopyResult>(res);
            expect(copies).toEqual([]);
            expect(failed.map(({ id }) => id)).toEqual([...new Set(ids)]);
        } else if (route.path.endsWith('/path/compress')) {
            expect(res.status).toBe(404);
        } else {
            expect(await assertJson<BulkResult>(res)).toEqual({ failed: [] });
        }
    });
});
