import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import type { EigenDocType } from '@workspace/lib/types/drive';
import type { Notification } from '@workspace/lib/types/notification';
import { eventLoopTurn } from '../../lib/core';
import { getHome } from '../../lib/home';
import { drainHomeDeliveries, pushToHomes } from '../../lib/home/home-relay';
import * as composers from '../../lib/mailer/mail-composers';
import { mailing } from '../mail-test-helpers';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    driveGet,
    drivePost,
    drivePut,
    driveRestore,
    driveTrash,
    firstMountId,
    getTestContext,
} from '../setup';

let ctx: TestContext;
let aliceMountId: string;
let aliceRootId: string;

beforeAll(async () => {
    ctx = await getTestContext();
    aliceMountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
    const root = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, 'root');
    aliceRootId = root.id;
});

async function setEmailToggle(key: 'guestOnAclAdd' | 'userOnAclAdd', value: boolean): Promise<void> {
    const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notifications: { email: { [key]: value } } }),
    });
    expect(res.status).toBe(200);
}

async function createDoc(name: string, type: EigenDocType = 'doc'): Promise<{ id: string }> {
    return drivePost(
        ctx.alice.user.sessionToken,
        ctx.alice.user.id,
        aliceMountId,
        `folder/${aliceRootId}/create/${type}`,
        {
            fileName: name,
        },
    );
}

async function setAcl(
    pathId: string,
    delta: { add?: Array<{ id: string; read: boolean; write: boolean }>; remove?: string[] },
): Promise<void> {
    await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${pathId}/acl`, {
        ...delta,
        visibility: 'private',
    });
}

describe('ACL share email', () => {
    // The server settings outlive a test, so each starts from and leaves the defaults.
    async function resetToggles() {
        await setEmailToggle('userOnAclAdd', false);
        await setEmailToggle('guestOnAclAdd', true);
    }
    beforeEach(resetToggles);
    afterEach(resetToggles);

    test('does not email Eigen user when userOnAclAdd is off', async () => {
        await mailing(async ({ to }) => {
            const doc = await createDoc('share-default-off');
            await setAcl(doc.id, { add: [{ id: ctx.bob.user.email, read: true, write: false }] });
            await drainHomeDeliveries();

            const calls = to(ctx.bob.user.email);
            expect(calls.length).toBe(0);
        });
    });

    test('emails Eigen user when userOnAclAdd is on', async () => {
        await setEmailToggle('userOnAclAdd', true);
        await mailing(async ({ to }) => {
            const doc = await createDoc('share-toggle-on');
            await setAcl(doc.id, { add: [{ id: ctx.bob.user.email, read: true, write: false }] });
            await drainHomeDeliveries();

            const calls = to(ctx.bob.user.email);
            expect(calls.length).toBe(1);
            expect(calls[0].subject).toContain(ctx.alice.user.name);
        });
    });

    test('mails several people one after another once the share is answered, and a failure skips nobody after it', async () => {
        const [refused, unwritten, last] = ['ada', 'bo', 'cy'].map(
            (name) => `${name}-${crypto.randomUUID()}@out.example`,
        );
        const doc = await createDoc('share-in-turn');
        await mailing(async ({ spy, sent }) => {
            const recipients = () => sent().flatMap((mail) => mail.to.map(({ address }) => address));
            const held = Promise.withResolvers<boolean>();
            const delivered: string[] = [];
            spy.mockImplementation(async (mail) => {
                await eventLoopTurn();
                return delivered.push(...mail.to.map(({ address }) => address)) > 0;
            }).mockReturnValueOnce(held.promise);
            await setAcl(doc.id, {
                add: [refused, unwritten, last].map((id) => ({ id, read: true, write: false })),
            });
            await eventLoopTurn();
            const whileHeld = recipients();
            const compose = spyOn(composers, 'composeShareEmail').mockImplementationOnce(() => {
                throw new Error('no mail');
            });
            try {
                held.resolve(false);
                await drainHomeDeliveries();
            } finally {
                compose.mockRestore();
            }
            expect(whileHeld).toEqual([refused]);
            expect(recipients()).toEqual([refused, last]);
            // A shutdown waits for the last mail too, as the drain above did.
            expect(delivered).toEqual([last]);
        });
    });

    test('does not email on permission upgrade (read → write)', async () => {
        await setEmailToggle('userOnAclAdd', true);
        await mailing(async ({ spy, to }) => {
            const doc = await createDoc('share-upgrade');
            await setAcl(doc.id, { add: [{ id: ctx.bob.user.email, read: true, write: false }] });
            await drainHomeDeliveries();
            expect(to(ctx.bob.user.email)).toHaveLength(1);
            spy.mockClear();

            await setAcl(doc.id, { add: [{ id: ctx.bob.user.id, read: true, write: true }] });
            await drainHomeDeliveries();

            const calls = to(ctx.bob.user.email);
            expect(calls.length).toBe(0);
        });
    });

    test('does not email on unshare', async () => {
        await setEmailToggle('userOnAclAdd', true);
        await mailing(async ({ spy, to }) => {
            const doc = await createDoc('share-unshare');
            await setAcl(doc.id, { add: [{ id: ctx.bob.user.email, read: true, write: true }] });
            await drainHomeDeliveries();
            expect(to(ctx.bob.user.email)).toHaveLength(1);
            spy.mockClear();

            await setAcl(doc.id, { remove: [ctx.bob.user.id] });
            await drainHomeDeliveries();

            const calls = to(ctx.bob.user.email);
            expect(calls.length).toBe(0);
        });
    });

    test('persists share + unshare notifications with the actor display name', async () => {
        const doc = await createDoc('share-notify');
        await setAcl(doc.id, { add: [{ id: ctx.bob.user.email, read: true, write: false }] });

        // The GET drains the async ACL fan-out before listing (authedRequest drains on entry).
        const shareList = await assertJson<Notification[]>(
            await authedRequest(ctx.bob.user.sessionToken, `/notifications/${ctx.bob.user.id}`),
        );
        const shared = shareList.find((n) => n.tag === `share:${ctx.alice.user.id}:${aliceMountId}:${doc.id}`);
        expect(shared?.title).toBe(`${ctx.alice.user.name} shared a doc`);
        expect(shared?.body).toBe('share-notify');
        expect(shared?.details).toEqual({ pathType: 'doc' });

        await setAcl(doc.id, { remove: [ctx.bob.user.id] });
        const unshareList = await assertJson<Notification[]>(
            await authedRequest(ctx.bob.user.sessionToken, `/notifications/${ctx.bob.user.id}`),
        );
        const unshared = unshareList.find((n) => n.type === 'unshare' && n.body === 'share-notify');
        expect(unshared?.title).toBe(`${ctx.alice.user.name} removed your access`);
        expect(unshared?.details).toEqual({ pathType: 'doc' });
    });

    test('a share notice calls slides a presentation', async () => {
        const deck = await createDoc('share-deck', 'slides');
        await setAcl(deck.id, { add: [{ id: ctx.bob.user.email, read: true, write: false }] });
        const notices = await assertJson<Notification[]>(
            await authedRequest(ctx.bob.user.sessionToken, `/notifications/${ctx.bob.user.id}`),
        );
        expect(notices.find((n) => n.body === 'share-deck')?.title).toBe(
            `${ctx.alice.user.name} shared a presentation`,
        );
    });

    test('a revoke reaching a home without the row neither notifies nor broadcasts', async () => {
        const doc = await createDoc('revoke-no-row');
        const path = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${doc.id}`);
        const bobHome = await getHome(ctx.bob.user.id);
        const broadcast = spyOn(bobHome, 'broadcast');

        await pushToHomes([ctx.bob.user.id], {
            type: 'drive:acl-change',
            path,
            acl: null,
            actor: testRef(ctx.alice.user.id),
            actorName: ctx.alice.user.name,
        });
        const list = await assertJson<Notification[]>(
            await authedRequest(ctx.bob.user.sessionToken, `/notifications/${ctx.bob.user.id}`),
        );
        expect(list.filter((n) => n.body === 'revoke-no-row')).toEqual([]);
        expect(broadcast).not.toHaveBeenCalled();
        broadcast.mockRestore();
    });

    test('a trash and a restore of a shared item send the sharee no notice', async () => {
        const doc = await createDoc('trash-notify');
        await setAcl(doc.id, { add: [{ id: ctx.bob.user.email, read: true, write: false }] });
        const bobsNotices = async () => {
            const res = await authedRequest(ctx.bob.user.sessionToken, `/notifications/${ctx.bob.user.id}`);
            return (await assertJson<Notification[]>(res)).filter((n) => n.body === 'trash-notify');
        };
        const shared = await bobsNotices();
        expect(shared.map((n) => n.type)).toEqual(['share']);

        await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [doc.id]);
        expect(await bobsNotices()).toEqual(shared);

        await driveRestore(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [doc.id]);
        expect(await bobsNotices()).toEqual(shared);
    });

    // suppressShareEmail: 'all' — internal callers (e.g. mailed-document grants) suppress the
    // share email for everyone, including account-less addresses whose only invite vehicle it is.
    // The route has no options param, so these drive the domain method directly.
    test("suppressShareEmail 'all' does not email an account-less address", async () => {
        const aliceHome = await getHome(ctx.alice.user.id);
        await mailing(async ({ to }) => {
            const noAccount = 'noaccount-all@external.example';
            const doc = await createDoc('suppress-all-account-less');
            await aliceHome.drive.updateACLDelta(
                aliceMountId,
                doc.id,
                { add: [{ id: noAccount, read: true, write: false }] },
                aliceHome.user,
                { suppressShareEmail: 'all' },
            );
            await drainHomeDeliveries();

            const calls = to(noAccount);
            expect(calls.length).toBe(0);
        });
    });

    test("suppressShareEmail 'all' does not email a registered user", async () => {
        await setEmailToggle('userOnAclAdd', true);
        const aliceHome = await getHome(ctx.alice.user.id);
        await mailing(async ({ to }) => {
            const doc = await createDoc('suppress-all-registered');
            await aliceHome.drive.updateACLDelta(
                aliceMountId,
                doc.id,
                { add: [{ id: ctx.bob.user.email, read: true, write: false }] },
                aliceHome.user,
                { suppressShareEmail: 'all' },
            );
            await drainHomeDeliveries();

            const calls = to(ctx.bob.user.email);
            expect(calls.length).toBe(0);
        });
    });

    test("suppressShareEmail 'registered' still emails an account-less address", async () => {
        const aliceHome = await getHome(ctx.alice.user.id);
        await mailing(async ({ to }) => {
            const noAccount = 'noaccount-true@external.example';
            const doc = await createDoc('suppress-true-account-less');
            await aliceHome.drive.updateACLDelta(
                aliceMountId,
                doc.id,
                { add: [{ id: noAccount, read: true, write: false }] },
                aliceHome.user,
                { suppressShareEmail: 'registered' },
            );
            await drainHomeDeliveries();

            const calls = to(noAccount);
            expect(calls.length).toBe(1);
        });
    });
});
