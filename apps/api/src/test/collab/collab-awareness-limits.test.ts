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

    // Eight states of 16 KiB are the largest honest frame. Removals are cheap one by one, and a frame of millions of
    // them would hold the event loop.
    test('a frame over 128 KiB of removals and one valid state is dropped: the peer receives nothing', async () => {
        const home = await getHome(ctx.alice.user.id);
        const collab = await home.drive.getCollabDocument(aliceMountId, docId);
        const send = makeSpyConn();
        const peer = makeSpyConn();
        collab.subscribe(home.user, send);
        collab.subscribe(home.user, peer);
        try {
            const clientId = clientIdSeq++;
            const state = { user: { userId: home.user.id } };
            await collab.handleMessage(send, awarenessFrame([{ clientId, clock: 1, state }]), async () => true);
            const base = peer.sent.length;
            const removals = Array.from({ length: 20_000 }, () => ({ clientId, clock: 1, state: null }));
            const frame = awarenessFrame([...removals, { clientId, clock: 2, state }]);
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

    // y-protocols remembers every id it ever saw, so ids given back one by one would still fill the server's memory.
    test.each([
        ['is too old to take its cursor away', 1, 8, 9],
        ['takes its cursor away', 3, 16, 16],
    ])(
        'a client id counts for its connection after a removal that %s',
        async (_label, clock, whileOpen, afterClose) => {
            const home = await getHome(ctx.alice.user.id);
            const collab = await home.drive.getCollabDocument(aliceMountId, docId);
            const send = makeSpyConn();
            const peer = makeSpyConn();
            collab.subscribe(home.user, send);
            collab.subscribe(home.user, peer);
            const state = { user: { userId: home.user.id } };
            try {
                const start = peer.sent.length;
                // The connection may name eight ids, so the ninth and tenth are dropped.
                for (let i = 0; i < 10; i++) {
                    const clientId = clientIdSeq++;
                    await collab.handleMessage(send, awarenessFrame([{ clientId, clock: 2, state }]), async () => true);
                    await collab.handleMessage(
                        send,
                        awarenessFrame([{ clientId, clock, state: null }]),
                        async () => true,
                    );
                }
                expect(peer.sent.length).toBe(start + whileOpen);
                // The cursors still there leave with their connection, in one removal.
                collab.unsubscribe(send);
                expect(peer.sent.length).toBe(start + afterClose);
            } finally {
                collab.unsubscribe(send);
                collab.unsubscribe(peer);
            }
        },
    );

    test("a reader's removal of an id it never named can't hide the tab that comes back with it", async () => {
        const home = await getHome(ctx.alice.user.id);
        const guest = (await getHome(ctx.bob.user.id)).user;
        const collab = await home.drive.getCollabDocument(aliceMountId, docId);
        const tab = makeSpyConn();
        const reader = makeSpyConn();
        const peer = makeSpyConn();
        const again = makeSpyConn();
        collab.subscribe(home.user, tab);
        collab.subscribe(guest, reader);
        collab.subscribe(home.user, peer);
        try {
            const clientId = clientIdSeq++;
            const state = { user: { userId: home.user.id } };
            await collab.handleMessage(tab, awarenessFrame([{ clientId, clock: 1, state }]), async () => true);
            collab.unsubscribe(tab);
            const removal = awarenessFrame([{ clientId, clock: Number.MAX_SAFE_INTEGER, state: null }]);
            await collab.handleMessage(reader, removal, async () => false);
            const base = peer.sent.length;
            collab.subscribe(home.user, again);
            await collab.handleMessage(again, awarenessFrame([{ clientId, clock: 2, state }]), async () => true);
            expect(peer.sent.length).toBe(base + 1);
        } finally {
            for (const conn of [tab, reader, peer, again]) collab.unsubscribe(conn);
        }
    });

    test("a state sent back by the same person's other tab doesn't take the id from the tab that comes back", async () => {
        const home = await getHome(ctx.alice.user.id);
        const collab = await home.drive.getCollabDocument(aliceMountId, docId);
        const tab = makeSpyConn();
        const other = makeSpyConn();
        const again = makeSpyConn();
        collab.subscribe(home.user, tab);
        collab.subscribe(home.user, other);
        try {
            const clientId = clientIdSeq++;
            const state = { user: { userId: home.user.id } };
            const shown = awarenessFrame([{ clientId, clock: 1, state }]);
            await collab.handleMessage(tab, shown, async () => true);
            collab.unsubscribe(tab);
            await collab.handleMessage(other, shown, async () => true);
            const base = other.sent.length;
            collab.subscribe(home.user, again);
            await collab.handleMessage(again, awarenessFrame([{ clientId, clock: 2, state }]), async () => true);
            expect(other.sent.length).toBe(base + 1);
        } finally {
            for (const conn of [tab, other, again]) collab.unsubscribe(conn);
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
