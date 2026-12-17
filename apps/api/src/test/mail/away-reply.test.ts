// The away reply answers a sender's first mail since it started. The index lookup finds that earlier mail: by the
// sender's address without case, from the start on, outside Junk, and only mail with the person's own address in To or
// Cc. The delivery tests then drive the whole reply through Postfix's route.
import { beforeAll, describe, expect, test } from 'bun:test';
import { MAILBOX_JUNK, MAILBOX_TRASH } from '@workspace/lib/constants/mailboxes';
import { wireAddress } from '@workspace/lib/validation';
import { getHome } from '../../lib/home';
import { makeEml } from '../mail-test-helpers';
import type { TestUser } from '../setup';
import { ensureServer, freshUser } from '../setup';

let user: TestUser;

beforeAll(async () => {
    await ensureServer();
    user = await freshUser('Away Lookup');
});

describe('the earlier mail an away reply looks for', () => {
    // On a whole second, so the index's seconds and the lookup's milliseconds agree.
    const SINCE = new Date('2026-12-01T09:00:00Z');
    const own = () => new Set([wireAddress(user.email)]);

    async function deliver(from: string, receivedAt: Date, to = user.email): Promise<string> {
        const home = await getHome(user.id);
        return home.mail.mailboxDeliver(Buffer.from(makeEml(`From ${from}`, { from, to })), receivedAt);
    }

    async function hasMail(from: string, since = SINCE): Promise<boolean> {
        return (await getHome(user.id)).mail.hasMailFromSince(from, since, own());
    }

    test('is found whatever the capitals of either address', async () => {
        await deliver('Anna@Example.com', new Date(SINCE.getTime() + 10_000), user.email.toUpperCase());
        expect(await hasMail('anna@example.COM')).toBe(true);
    });

    test('is not mail from before the start', async () => {
        await deliver('older@example.com', new Date(SINCE.getTime() - 10_000));
        expect(await hasMail('older@example.com')).toBe(false);
    });

    // The index keeps whole seconds, so a mail from earlier in the start's own second counts as mail since then.
    test('is mail from a second before the start only from that same second on', async () => {
        await deliver('edge@example.com', new Date(SINCE.getTime() - 1000));
        expect(await hasMail('edge@example.com')).toBe(false);
        expect(await hasMail('edge@example.com', new Date(SINCE.getTime() - 500))).toBe(true);
    });

    test('is not mail to another address, such as a team copy', async () => {
        await deliver('team@example.com', new Date(SINCE.getTime() + 10_000), 'all@test.eigen.is');
        expect(await hasMail('team@example.com')).toBe(false);
    });

    test('is not mail from an address that only starts the same', async () => {
        await deliver('carl@example.com.au', new Date(SINCE.getTime() + 10_000));
        expect(await hasMail('carl@example.com')).toBe(false);
        expect(await hasMail('carl@example.com.au')).toBe(true);
    });

    test('is not mail in Junk, but is mail in Trash', async () => {
        const home = await getHome(user.id);
        const junk = await deliver('junk@example.com', new Date(SINCE.getTime() + 10_000));
        const trash = await deliver('trash@example.com', new Date(SINCE.getTime() + 10_000));
        await home.mail.messagesMove([junk], MAILBOX_JUNK);
        await home.mail.messagesMove([trash], MAILBOX_TRASH);
        expect(await hasMail('junk@example.com')).toBe(false);
        expect(await hasMail('trash@example.com')).toBe(true);
    });

    test('throws for an address the index holds no word of', async () => {
        await expect(hasMail('@.')).rejects.toThrow();
    });
});
