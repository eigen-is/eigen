import { beforeAll, describe, expect, test } from 'bun:test';
import { MAILBOX_INBOX } from '@workspace/lib/constants/mailboxes';
import { testRef } from '@workspace/lib/test/reference';
import type { Email } from '@workspace/lib/types/mail';
import { updateServerConfig } from '../../lib/config/server-config';
import { getHome } from '../../lib/home';
import { makeEml } from '../mail-test-helpers';
import type { TestContext } from '../setup';
import { assertJson, authedRequest, createTestUser, getTestContext } from '../setup';
import { eventually } from '../wait-test-helpers';

// Only mail that arrived after the member's account was made names them, so old mail from a deleted member never
// shows the address's new holder.
describe('the sender of a message', () => {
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

    // The account holds the `xn--` form, and the mail reader shows the readable one.
    test('is the member on an international domain, in either spelling', async () => {
        await updateServerConfig({ memberDomains: { 'xn--mnchen-3ya.de': true } });
        const local = `mia-${crypto.randomUUID()}`;
        const mia = await createTestUser(`${local}@xn--mnchen-3ya.de`, 'testpassword123', 'Mia');
        expect((await read(mia.email)).senderRef).toBe(testRef(mia.id));
        expect((await read(`${local}@münchen.de`)).senderRef).toBe(testRef(mia.id));
    });

    test('is nobody for an address no member holds', async () => {
        expect((await read('stranger@example.com')).senderRef).toBeUndefined();
        expect((await read('nobody-here@test.eigen.is')).senderRef).toBeUndefined();
    });
});
