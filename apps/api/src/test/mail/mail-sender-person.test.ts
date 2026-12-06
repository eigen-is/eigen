// A message names its sender as a member only when the From address is a member's today and the message reached the
// mailbox after that member's account was made, so old mail from a deleted member never shows the address's new holder.
import { beforeAll, describe, expect, test } from 'bun:test';
import { MAILBOX_INBOX } from '@workspace/lib/constants/mailboxes';
import type { Email } from '@workspace/lib/types/mail';
import { getHome } from '../../lib/home';
import { makeEml } from '../mail-test-helpers';
import { testRef } from '../reference-test-helpers';
import type { TestContext } from '../setup';
import { assertJson, authedRequest, eventually, getTestContext } from '../setup';

const isWindows = process.platform === 'win32';

describe.skipIf(isWindows)('the sender of a message', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    const read = async (from: string, receivedAt?: Date): Promise<Email> => {
        const home = await getHome(ctx.alice.user.id);
        const eml = makeEml(`From ${from}`, { from, to: ctx.alice.user.email });
        const id = await home.mail.mailboxDeliver(Buffer.from(eml), receivedAt);
        // A delivery's sync can coalesce with a watcher's and miss the file, so a read drives another.
        await eventually(async () => {
            await home.mail.mailboxGet(MAILBOX_INBOX);
            return home.mail.messageGetSummary(id);
        }, `${from} indexed`);
        const res = await authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/message/${id}`);
        return assertJson<Email>(res);
    };

    test("is the member who holds the address, for mail that came after the member's account", async () => {
        expect((await read(ctx.bob.user.email)).senderRef).toBe(testRef(ctx.bob.user.id));
    });

    test("is nobody for mail that came before the member's account was made", async () => {
        expect((await read(ctx.bob.user.email, new Date('2020-01-01T00:00:00Z'))).senderRef).toBeUndefined();
    });

    test('is nobody for an address no member holds', async () => {
        expect((await read('stranger@example.com')).senderRef).toBeUndefined();
        expect((await read('nobody-here@test.eigen.is')).senderRef).toBeUndefined();
    });
});
