import { beforeAll, describe, expect, test } from 'bun:test';
import { getHome } from '../../lib/home/get-home';
import { awarenessFrame, makeSpyConn } from '../collab-test-helpers';
import type { TestContext } from '../setup';
import { driveGet, drivePost, firstMountId, getTestContext } from '../setup';

describe('Collab awareness limits', () => {
    let ctx: TestContext;
    let aliceMountId: string;
    let docId: string;
    let clientIdSeq = 100_000;

    beforeAll(async () => {
        ctx = await getTestContext();
        aliceMountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
        const root = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, 'root');
        const doc = await drivePost(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            aliceMountId,
            `folder/${root.id}/create/doc`,
            { fileName: `Awareness Limits Doc ${crypto.randomUUID()}` },
        );
        docId = doc.id;
    });

    test('a frame declaring 200 client ids is dropped: the peer receives nothing', async () => {
        const home = await getHome(ctx.alice.user.id);
        const collab = await home.drive.getCollabDocument(aliceMountId, docId);
        const send = makeSpyConn();
        const peer = makeSpyConn();
        collab.subscribe(home.user, send);
        collab.subscribe(home.user, peer);
        try {
            const base = peer.sent.length;
            const entries = Array.from({ length: 200 }, () => ({
                clientId: clientIdSeq++,
                clock: 1,
                state: { user: { userId: home.user.id, name: home.user.name, color: '#123456' } },
            }));
            await collab.handleMessage(send, awarenessFrame(entries), async () => true);
            expect(peer.sent.length).toBe(base);
        } finally {
            collab.unsubscribe(send);
            collab.unsubscribe(peer);
        }
    });

    test('a state larger than the byte cap is dropped: the peer receives nothing', async () => {
        const home = await getHome(ctx.alice.user.id);
        const collab = await home.drive.getCollabDocument(aliceMountId, docId);
        const send = makeSpyConn();
        const peer = makeSpyConn();
        collab.subscribe(home.user, send);
        collab.subscribe(home.user, peer);
        try {
            const base = peer.sent.length;
            const frame = awarenessFrame([
                {
                    clientId: clientIdSeq++,
                    clock: 1,
                    state: { user: { userId: home.user.id }, blob: 'x'.repeat(20_000) },
                },
            ]);
            await collab.handleMessage(send, frame, async () => true);
            expect(peer.sent.length).toBe(base);
        } finally {
            collab.unsubscribe(send);
            collab.unsubscribe(peer);
        }
    });

    // Eight states of 16 KiB are the largest honest frame. Removals of ids nobody owns are cheap one by one, and a
    // frame of millions of them would hold the event loop.
    test('a frame over 128 KiB of removals and one valid state is dropped: the peer receives nothing', async () => {
        const home = await getHome(ctx.alice.user.id);
        const collab = await home.drive.getCollabDocument(aliceMountId, docId);
        const send = makeSpyConn();
        const peer = makeSpyConn();
        collab.subscribe(home.user, send);
        collab.subscribe(home.user, peer);
        try {
            const base = peer.sent.length;
            const removals = Array.from({ length: 16_000 }, () => ({ clientId: clientIdSeq++, clock: 1, state: null }));
            const own = { clientId: clientIdSeq++, clock: 1, state: { user: { userId: home.user.id } } };
            const frame = awarenessFrame([...removals, own]);
            expect(frame.byteLength).toBeGreaterThan(128 * 1024);
            await collab.handleMessage(send, frame, async () => true);
            expect(peer.sent.length).toBe(base);
            expect(send.readyState).toBe(1);
        } finally {
            collab.unsubscribe(send);
            collab.unsubscribe(peer);
        }
    });

    test("a state carrying another user's identity is dropped: the peer receives nothing", async () => {
        const home = await getHome(ctx.alice.user.id);
        const collab = await home.drive.getCollabDocument(aliceMountId, docId);
        const send = makeSpyConn();
        const peer = makeSpyConn();
        collab.subscribe(home.user, send);
        collab.subscribe(home.user, peer);
        try {
            const base = peer.sent.length;
            const frame = awarenessFrame([
                {
                    clientId: clientIdSeq++,
                    clock: 1,
                    state: { user: { userId: 'someone-else', name: 'Impostor', color: '#ff0000' } },
                },
            ]);
            await collab.handleMessage(send, frame, async () => true);
            expect(peer.sent.length).toBe(base);
        } finally {
            collab.unsubscribe(send);
            collab.unsubscribe(peer);
        }
    });

    test('a connection holds at most eight client ids across its frames: a ninth new id is dropped', async () => {
        const home = await getHome(ctx.alice.user.id);
        const collab = await home.drive.getCollabDocument(aliceMountId, docId);
        const send = makeSpyConn();
        const peer = makeSpyConn();
        collab.subscribe(home.user, send);
        collab.subscribe(home.user, peer);
        const state = { user: { userId: home.user.id, name: home.user.name } };
        try {
            const start = peer.sent.length;
            for (let i = 0; i < 8; i++) {
                await collab.handleMessage(
                    send,
                    awarenessFrame([{ clientId: clientIdSeq++, clock: 1, state }]),
                    async () => true,
                );
            }
            expect(peer.sent.length).toBe(start + 8);
            await collab.handleMessage(
                send,
                awarenessFrame([{ clientId: clientIdSeq++, clock: 1, state }]),
                async () => true,
            );
            expect(peer.sent.length).toBe(start + 8);
        } finally {
            collab.unsubscribe(send);
            collab.unsubscribe(peer);
        }
    });

    test("a second connection cannot remove the first connection's client id", async () => {
        const home = await getHome(ctx.alice.user.id);
        const collab = await home.drive.getCollabDocument(aliceMountId, docId);
        const owner = makeSpyConn();
        const attacker = makeSpyConn();
        const peer = makeSpyConn();
        collab.subscribe(home.user, owner);
        collab.subscribe(home.user, attacker);
        collab.subscribe(home.user, peer);
        try {
            const clientId = clientIdSeq++;
            const declare = awarenessFrame([
                { clientId, clock: 1, state: { user: { userId: home.user.id, name: home.user.name } } },
            ]);
            await collab.handleMessage(owner, declare, async () => true);
            const base = peer.sent.length;
            // Attacker knows the victim's clientId + clock from the broadcast and tries to evict it.
            await collab.handleMessage(
                attacker,
                awarenessFrame([{ clientId, clock: 2, state: null }]),
                async () => true,
            );
            expect(peer.sent.length).toBe(base);
        } finally {
            collab.unsubscribe(owner);
            collab.unsubscribe(attacker);
            collab.unsubscribe(peer);
        }
    });

    test("a second connection cannot overwrite the first connection's client id", async () => {
        const home = await getHome(ctx.alice.user.id);
        const collab = await home.drive.getCollabDocument(aliceMountId, docId);
        const owner = makeSpyConn();
        const attacker = makeSpyConn();
        const peer = makeSpyConn();
        collab.subscribe(home.user, owner);
        collab.subscribe(home.user, attacker);
        collab.subscribe(home.user, peer);
        try {
            const clientId = clientIdSeq++;
            await collab.handleMessage(
                owner,
                awarenessFrame([
                    { clientId, clock: 1, state: { user: { userId: home.user.id, name: home.user.name } } },
                ]),
                async () => true,
            );
            const base = peer.sent.length;
            // Higher clock + self identity: applyAwarenessUpdate would overwrite the victim's slot.
            await collab.handleMessage(
                attacker,
                awarenessFrame([{ clientId, clock: 2, state: { user: { userId: home.user.id, name: 'Hijack' } } }]),
                async () => true,
            );
            expect(peer.sent.length).toBe(base);
        } finally {
            collab.unsubscribe(owner);
            collab.unsubscribe(attacker);
            collab.unsubscribe(peer);
        }
    });

    // The document keeps the state after both, as a later clock in a frame wins and an older one is ignored.
    test.each([
        ['before its state in one frame', [{ clock: 1, state: null }, { clock: 2 }], []],
        ['with a clock older than its state', [{ clock: 2 }], [{ clock: 1, state: null }]],
    ])('a removal of a client id %s leaves the id with its connection', async (_label, first, second) => {
        const home = await getHome(ctx.alice.user.id);
        const collab = await home.drive.getCollabDocument(aliceMountId, docId);
        const send = makeSpyConn();
        const peer = makeSpyConn();
        collab.subscribe(home.user, send);
        collab.subscribe(home.user, peer);
        const frame = (clientId: number, entries: { clock: number; state?: null }[]) =>
            awarenessFrame(entries.map((entry) => ({ clientId, state: { user: { userId: home.user.id } }, ...entry })));
        try {
            const start = peer.sent.length;
            // The connection may hold eight ids, so the ninth and tenth are dropped.
            for (let i = 0; i < 10; i++) {
                const clientId = clientIdSeq++;
                for (const entries of [first, second]) {
                    if (entries.length > 0)
                        await collab.handleMessage(send, frame(clientId, entries), async () => true);
                }
            }
            expect(peer.sent.length).toBe(start + 8);
            collab.unsubscribe(send);
            // The eight leave with their connection, in one removal.
            expect(peer.sent.length).toBe(start + 9);
        } finally {
            collab.unsubscribe(send);
            collab.unsubscribe(peer);
        }
    });

    test('a client id is free again after its owning connection disconnects', async () => {
        const home = await getHome(ctx.alice.user.id);
        const collab = await home.drive.getCollabDocument(aliceMountId, docId);
        const owner = makeSpyConn();
        const attacker = makeSpyConn();
        const peer = makeSpyConn();
        collab.subscribe(home.user, owner);
        collab.subscribe(home.user, attacker);
        collab.subscribe(home.user, peer);
        try {
            const clientId = clientIdSeq++;
            await collab.handleMessage(
                owner,
                awarenessFrame([
                    { clientId, clock: 1, state: { user: { userId: home.user.id, name: home.user.name } } },
                ]),
                async () => true,
            );
            collab.unsubscribe(owner); // releases the id (and broadcasts the removal)
            const base = peer.sent.length;
            // A reconnecting tab reusing the same clientID must be able to claim it again.
            await collab.handleMessage(
                attacker,
                awarenessFrame([
                    { clientId, clock: 2, state: { user: { userId: home.user.id, name: home.user.name } } },
                ]),
                async () => true,
            );
            expect(peer.sent.length).toBe(base + 1);
        } finally {
            collab.unsubscribe(attacker);
            collab.unsubscribe(peer);
        }
    });
});
