import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { orgOwnerId } from '@workspace/lib/types';
import type { Notification } from '@workspace/lib/types/notification';
import { eq } from 'drizzle-orm';
import { user as userSchema } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { getPublicConfig } from '../../lib/config/server-config';
import { eventLoopTurn } from '../../lib/core';
import { getHome } from '../../lib/home';
import { drainHomeDeliveries } from '../../lib/home/home-relay';
import { mailing } from '../mail-test-helpers';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    createTestGuest,
    driveGet,
    driveGetList,
    drivePost,
    driveTrash,
    firstMountId,
    getTestContext,
} from '../setup';
import { eventually, present } from '../wait-test-helpers';

let ctx: TestContext;
let aliceMountId: string;
let aliceRootId: string;

beforeAll(async () => {
    ctx = await getTestContext();
    aliceMountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
    const root = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, 'root');
    aliceRootId = root.id;
});

async function setToggle(value: boolean): Promise<void> {
    const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notifications: { email: { ownerOnAccessRequest: value } } }),
    });
    expect(res.status).toBe(200);
}

async function createDoc(name: string): Promise<{ id: string }> {
    return drivePost(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `folder/${aliceRootId}/create/doc`, {
        fileName: name,
    });
}

// Bob, or the caller `token` names, asking Alice for access to `pathId`.
function requestAccess(pathId: string, body: object = {}, token = ctx.bob.user.sessionToken): Promise<Response> {
    return authedRequest(token, `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${pathId}/request-access`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

// The request's detached fan-out: its push, then its mail, each past a turn of the event loop. A test that no mail
// went out awaits it first, so a mail sent late still fails it.
async function requestSettled(): Promise<void> {
    await eventLoopTurn();
    await drainHomeDeliveries();
    await eventLoopTurn();
}

describe('Access-request email', () => {
    // The server settings outlive a test, so each starts from and leaves the default.
    beforeEach(() => setToggle(true));
    afterEach(() => setToggle(true));

    test('emails owner when toggle on', async () => {
        await mailing(async ({ to }) => {
            const doc = await createDoc('access-request-on');
            await requestAccess(doc.id, { message: 'Please' });

            const calls = await eventually(
                async () => (to(ctx.alice.user.email).length > 0 ? to(ctx.alice.user.email) : undefined),
                'the mail',
            );
            expect(calls.length).toBe(1);
            expect(calls[0].subject).toContain(ctx.bob.user.name);
            expect(calls[0].html).toContain('Please');

            const notifs = await assertJson<Notification[]>(
                await authedRequest(ctx.alice.user.sessionToken, `/notifications/${ctx.alice.user.id}`),
            );
            const req = notifs.find(
                (n) => n.tag === `access-request:${ctx.alice.user.id}:${aliceMountId}:${doc.id}:${ctx.bob.user.id}`,
            );
            expect(req?.title).toBe(`${ctx.bob.user.name} requested access`);
            expect(req?.body).toBe('access-request-on');
            expect(req?.details).toEqual({ message: 'Please', pathType: 'doc' });
        });
    });

    test.each(['doc', 'chat'])(
        'a request for a part of a %s asks for all of it, which is what the owner can share',
        async (type) => {
            await mailing(async ({ to }) => {
                const { sessionToken, id } = ctx.alice.user;
                const name = `access-request-part-${type}`;
                const whole = await drivePost(sessionToken, id, aliceMountId, `folder/${aliceRootId}/create/${type}`, {
                    fileName: name,
                });
                const parts = await driveGetList(sessionToken, id, aliceMountId, `folder/${whole.id}`);
                await requestAccess(present(parts[0], 'a part').id);

                await eventually(
                    async () => (to(ctx.alice.user.email).length > 0 ? to(ctx.alice.user.email) : undefined),
                    'the mail',
                );
                const notifs = await assertJson<Notification[]>(
                    await authedRequest(sessionToken, `/notifications/${id}`),
                );
                const asked = notifs.find(
                    (n) => n.tag === `access-request:${id}:${aliceMountId}:${whole.id}:${ctx.bob.user.id}`,
                );
                expect(asked?.body).toBe(name);
            });
        },
    );

    test('still mails the owner when their home refuses the notification', async () => {
        await mailing(async ({ to }) => {
            const refusal = spyOn(await getHome(ctx.alice.user.id), 'notify').mockImplementation(() => {
                throw new Error('This home refuses the notification');
            });
            const errors = spyOn(console, 'error').mockImplementation(() => {});
            try {
                const doc = await createDoc('access-request-refused-bell');
                await requestAccess(doc.id);

                expect(
                    await eventually(
                        async () => (to(ctx.alice.user.email).length ? to(ctx.alice.user.email) : undefined),
                        'the mail',
                    ),
                ).toHaveLength(1);
                const logged = errors.mock.calls.map((call) => String(call[0]));
                expect(logged.some((line) => line.includes(`notification to ${ctx.alice.user.id}`))).toBe(true);
            } finally {
                errors.mockRestore();
                refusal.mockRestore();
            }
        });
    });

    // The notification folds a repeat on its tag; the mail must not go out once per click either.
    test('a repeated request mails the owner once, while a request for another file still mails', async () => {
        await mailing(async ({ to }) => {
            const doc = await createDoc('access-request-repeat');
            const other = await createDoc('access-request-repeat-other');
            for (let i = 0; i < 5; i++) await requestAccess(doc.id);
            await requestAccess(other.id);

            expect(
                await eventually(
                    async () => (to(ctx.alice.user.email).length >= 2 ? to(ctx.alice.user.email) : undefined),
                    'both mails',
                ),
            ).toHaveLength(2);
        });
    });

    test('a failed send leaves the next request free to mail again', async () => {
        await mailing(async ({ spy, to }) => {
            spy.mockResolvedValueOnce(false);

            const doc = await createDoc('access-request-failed-send');
            for (let i = 0; i < 3; i++) {
                await requestAccess(doc.id);
                await requestSettled();
            }

            expect(to(ctx.alice.user.email).length).toBe(2);
        });
    });

    test('does not email when toggle off', async () => {
        await setToggle(false);
        await mailing(async ({ to }) => {
            const doc = await createDoc('access-request-off');
            await requestAccess(doc.id);
            await requestSettled();

            expect(to(ctx.alice.user.email).length).toBe(0);
        });
    });

    test('a missing or trashed path answers 200 and notifies and mails nobody', async () => {
        await mailing(async ({ to }) => {
            const doc = await createDoc('access-request-trashed');
            await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [doc.id]);

            expect((await requestAccess('no-such-path')).status).toBe(200);
            expect((await requestAccess(doc.id)).status).toBe(200);
            await requestSettled();

            expect(to(ctx.alice.user.email).length).toBe(0);
            const notifs = await assertJson<Notification[]>(
                await authedRequest(ctx.alice.user.sessionToken, `/notifications/${ctx.alice.user.id}`),
            );
            expect(notifs.filter((n) => n.tag?.includes(`:${doc.id}:`))).toHaveLength(0);
        });
    });

    test('an unknown mount, or the org, which has no drive, answers 404 and mails nobody', async () => {
        await mailing(async ({ spy }) => {
            const doc = await createDoc('access-request-unknown-mount');
            const unknownMount = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/no-such-mount/path/${doc.id}/request-access`,
                { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
            );
            const org = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${orgOwnerId(getPublicConfig().orgId)}/${aliceMountId}/path/${doc.id}/request-access`,
                { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
            );
            await requestSettled();

            expect(unknownMount.status).toBe(404);
            expect(org.status).toBe(404);
            expect(spy).not.toHaveBeenCalled();
        });
    });

    test('rejects an oversized message with 422', async () => {
        const doc = await createDoc('access-request-huge');
        const res = await requestAccess(doc.id, { message: 'x'.repeat(100_000) });
        expect(res.status).toBe(422);
    });

    test('mails the address the owner has now, not the one their open Home started with', async () => {
        await mailing(async ({ spy }) => {
            const doc = await createDoc('access-request-new-address');
            const newEmail = `renamed-${crypto.randomUUID()}@example.com`;
            const db = getAuthDrizzleDb();
            db.update(userSchema).set({ email: newEmail }).where(eq(userSchema.id, ctx.alice.user.id)).run();
            try {
                await requestAccess(doc.id);
                const toNew = () => spy.mock.calls.filter((c) => c[0].to.some((t) => t.address === newEmail));
                expect(await eventually(async () => (toNew().length ? toNew() : undefined), 'the mail')).toHaveLength(
                    1,
                );
            } finally {
                db.update(userSchema)
                    .set({ email: ctx.alice.user.email })
                    .where(eq(userSchema.id, ctx.alice.user.id))
                    .run();
            }
        });
    });

    test('rejects a guest caller with 403', async () => {
        const { sessionToken: guestToken } = await createTestGuest('Guest Req');

        const doc = await createDoc('access-request-guest');
        const res = await requestAccess(doc.id, { message: 'let me in' }, guestToken);
        expect(res.status).toBe(403);
    });
});
