import { beforeAll, describe, expect, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { TestContext } from '../setup';
import { assertJson, authedRequest, firstMountId, getTestContext } from '../setup';

// Same rule as the drive copy route: the dedup compare runs in NFC, the form the store keeps names in.
describe('chat rooms dedupeName normalizes to NFC', () => {
    let ctx: TestContext;
    let mountId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        mountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
    });

    async function createRoom(fileName: string): Promise<Response> {
        return authedRequest(ctx.alice.user.sessionToken, `/chat/${ctx.alice.user.id}/${mountId}/rooms`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fileName, members: [ctx.bob.user.email], dedupeName: true }),
        });
    }

    test('a decomposed spelling of an existing room name gets the (2) suffix', async () => {
        const name = `Café chat ${crypto.randomUUID()}`;
        const first = await assertJson<DrivePath>(await createRoom(name));
        expect(first.name).toBe(`${name}.eigenchat`);
        const second = await assertJson<DrivePath>(await createRoom(name.normalize('NFD')));
        expect(second.name).toBe(`${name} (2).eigenchat`);
    });
});
