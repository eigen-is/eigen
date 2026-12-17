// The away reply answers a sender's first mail since it started. The index lookup finds that earlier mail: by the
// sender's address without case, from the start on, outside Junk, and only mail with the person's own address in To or
// Cc. The delivery tests then drive the whole reply through Postfix's route.
import type { Mock } from 'bun:test';
import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { MAILBOX_JUNK, MAILBOX_TRASH } from '@workspace/lib/constants/mailboxes';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { AwayReply, TeamAddress } from '@workspace/lib/types/settings';
import { wireAddress } from '@workspace/lib/validation';
import { getMailDomain, getServerConfig } from '../../lib/config/server-config';
import { updateServerSettings } from '../../lib/config/server-settings';
import { getHome, getUserHome } from '../../lib/home';
import { awayReplyFor } from '../../lib/mail/away-reply';
import { Mail } from '../../lib/mail/mail-domain';
import { parseMail } from '../../lib/mail/mail-parser';
import * as mailer from '../../lib/mailer/mailer';
import { getUserById } from '../../lib/user';
import { restoreEnvAfterEach } from '../env-test-helpers';
import { makeEml } from '../mail-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    addMember,
    app,
    authedRequest,
    call,
    createTeam,
    createTestGuest,
    ensureServer,
    freshUser,
    getTestContext,
} from '../setup';
import { setDeactivatedAt } from '../sso-test-helpers';

let user: TestUser;

restoreEnvAfterEach(['COMPOSE_PROFILES']);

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

    // The index reads a combining accent as part of its word, so the lookup must not split the word there.
    test('is found for an address with a combining accent', async () => {
        const decomposed = 'rene\u0301e@example.com';
        await deliver(decomposed, new Date(SINCE.getTime() + 10_000));
        expect(await hasMail(decomposed)).toBe(true);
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

describe('an away reply on delivery', () => {
    const HTML = '<p>I am <b>away</b> until Monday.</p>';
    let ctx: TestContext;
    let away: TestUser;
    let sent: Mock<typeof mailer.sendMail>;

    beforeAll(async () => {
        ctx = await getTestContext();
        away = await awayUser({ on: true, html: HTML });
    });

    beforeEach(() => {
        process.env['COMPOSE_PROFILES'] = 'edge,mail,spam';
        sent = spyOn(mailer, 'sendMail').mockResolvedValue(true);
    });

    afterEach(() => {
        sent.mockRestore();
    });

    async function saveReply(person: TestUser, reply: AwayReply): Promise<void> {
        const res = await authedRequest(person.sessionToken, `/space/${person.id}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: { awayReply: reply } }),
        });
        expect(res.status).toBe(200);
    }

    async function awayUser(reply: AwayReply): Promise<TestUser> {
        const person = await freshUser('Away Person');
        await saveReply(person, reply);
        return person;
    }

    type Message = {
        from?: string | null;
        returnPath?: string | null;
        to?: string;
        subject?: string;
        messageId?: string | null;
        headers?: string[];
    };

    // A sender of its own for each message, so no test's mail is another's first.
    function message(opts: Message = {}): string {
        const from = opts.from === undefined ? `sender-${crypto.randomUUID()}@external.com` : opts.from;
        const returnPath = opts.returnPath === undefined ? from : opts.returnPath;
        const messageId = opts.messageId === undefined ? `<${crypto.randomUUID()}@external.com>` : opts.messageId;
        return [
            ...(returnPath === null ? [] : [`Return-Path: <${returnPath ?? ''}>`]),
            ...(from === null ? [] : [`From: Sender <${from}>`]),
            `To: ${opts.to ?? away.email}`,
            `Subject: ${opts.subject ?? 'Hello'}`,
            ...(messageId === null ? [] : [`Message-ID: ${messageId}`]),
            ...(opts.headers ?? []),
            'MIME-Version: 1.0',
            'Content-Type: text/plain',
            '',
            'Are you there?',
        ].join('\r\n');
    }

    function deliver(raw: string, to = away.email): Promise<Response> {
        return app.handle(
            new Request(`http://localhost/mail/deliver/${to}`, {
                method: 'POST',
                headers: { 'Content-Type': 'message/rfc822' },
                body: raw,
            }),
        );
    }

    const replies = () => sent.mock.calls.map(([mail]) => mail);

    test("answers a sender's first mail once, to its return path, in its thread", async () => {
        const from = `first-${crypto.randomUUID()}@external.com`;
        const returnPath = `bounces-${crypto.randomUUID()}@lists.external.com`;
        const messageId = `<${crypto.randomUUID()}@external.com>`;
        const first = message({ from, returnPath, messageId, headers: ['References: <earlier@external.com>'] });
        expect((await deliver(first)).status).toBe(200);
        expect((await deliver(message({ from, returnPath }))).status).toBe(200);

        expect(replies()).toHaveLength(1);
        const [reply] = replies();
        expect(reply).toMatchObject({
            from: { name: away.name, address: away.email },
            to: [{ name: '', address: returnPath }],
            subject: 'Auto: Hello',
            html: HTML,
            inReplyTo: messageId,
            references: ['<earlier@external.com>', messageId],
            autoReply: true,
        });
        expect(reply.text).toContain('I am away until Monday.');
    });

    test('answers a sender whose address has a combining accent once', async () => {
        const from = `rene\u0301e-${crypto.randomUUID()}@external.com`;
        expect((await deliver(message({ from }))).status).toBe(200);
        expect((await deliver(message({ from }))).status).toBe(200);
        expect(replies()).toHaveLength(1);
    });

    test.each<[string, () => Message]>([
        ['no From', () => ({ from: null, returnPath: 'someone@external.com' })],
        ["the person's own From", () => ({ from: away.email, returnPath: 'someone@external.com' })],
        ["the person's own return path", () => ({ returnPath: away.email.toUpperCase() })],
        ['an empty return path', () => ({ returnPath: '' })],
        ['no return path', () => ({ returnPath: null })],
        ['a mailer daemon', () => ({ from: 'MAILER-DAEMON@external.com' })],
        ['a list owner', () => ({ from: 'owner-news@external.com' })],
        ['a list request address', () => ({ from: 'news-request@external.com' })],
        ['a noreply return path', () => ({ returnPath: 'NoReply@external.com' })],
        ['a no-reply sender', () => ({ from: 'no-reply@external.com' })],
        ['a list server', () => ({ from: 'listserv@external.com' })],
        ['majordomo', () => ({ from: 'Majordomo@external.com' })],
        ['bulk mail', () => ({ headers: ['Precedence: bulk'] })],
        ['mail the person got in Bcc', () => ({ to: 'someone-else@external.com' })],
        ['spam', () => ({ headers: ['X-Eigen-Spam: Yes'] })],
    ])('sends none for %s, and the mail arrives', async (_case, opts) => {
        expect((await deliver(message(opts()))).status).toBe(200);
        expect(replies()).toEqual([]);
    });

    // The default sender, noreply@, is a program by its name already; an admin may name any other.
    test("sends none to the server's own sender", async () => {
        const senderAddress = `hello-${crypto.randomUUID().slice(0, 8)}@${getMailDomain()}`;
        await updateServerSettings({ mail: { senderAddress } });
        try {
            expect((await deliver(message({ returnPath: senderAddress.toUpperCase() }))).status).toBe(200);
        } finally {
            await updateServerSettings({ mail: { senderAddress: '' } });
        }
        expect(replies()).toEqual([]);
    });

    test('sends none while the spam filter is off', async () => {
        process.env['COMPOSE_PROFILES'] = 'edge,mail';
        expect((await deliver(message())).status).toBe(200);
        expect(replies()).toEqual([]);
    });

    test('sends none for a deactivated person', async () => {
        setDeactivatedAt(away.id, new Date());
        try {
            expect((await deliver(message())).status).toBe(200);
        } finally {
            setDeactivatedAt(away.id, null);
        }
        expect(replies()).toEqual([]);
    });

    test('sends none before the first day, after the last, or once turned off', async () => {
        const day = 24 * 60 * 60 * 1000;
        const later = await awayUser({ on: true, start: Date.now() + day, html: HTML });
        const ended = await awayUser({ on: true, end: Date.now() - day, html: HTML });
        const off = await awayUser({ on: false, html: HTML });
        for (const person of [later, ended, off]) {
            expect((await deliver(message({ to: person.email }), person.email)).status).toBe(200);
        }
        expect(replies()).toEqual([]);
    });

    test('sends none for mail to a role address, though the admin who gets it is away', async () => {
        await saveReply(ctx.alice.user, { on: true, html: HTML });
        try {
            const to = `postmaster@${getMailDomain()}`;
            expect((await deliver(message({ to }), to)).status).toBe(200);
        } finally {
            await saveReply(ctx.alice.user, { on: false });
        }
        expect(replies()).toEqual([]);
    });

    test("sends none for mail to a team's mailbox, though a member is away", async () => {
        const orgId = getServerConfig()?.orgId ?? '';
        await call(ctx.alice.user, 'POST', '/auth/organization/set-active', { organizationId: orgId });
        const teamId = await createTeam(ctx, orgId, `Away ${crypto.randomUUID().slice(0, 8)}`);
        await addMember(ctx, teamId, away.id);
        const address = `away-team-${crypto.randomUUID().slice(0, 8)}@${getMailDomain()}`;
        const body: TeamAddress = { address, mailbox: true, internalOnly: false };
        expect((await call(ctx.alice.user, 'PUT', `/team/${teamOwnerId(teamId)}/address`, body)).status).toBe(200);

        expect((await deliver(message({ to: address }), address)).status).toBe(200);
        expect(replies()).toEqual([]);
    });

    test("a guest's mail is still refused as before", async () => {
        const guest = await createTestGuest('Away Guest');
        expect((await deliver(message({ to: guest.email }), guest.email)).status).toBe(404);
    });

    test('a failed lookup sends none and still stores the mail', async () => {
        const lookup = spyOn(Mail.prototype, 'hasMailFromSince').mockImplementation(() => {
            throw new Error('the index is gone');
        });
        try {
            const res = await deliver(message({ subject: 'Kept' }));
            expect(res.status).toBe(200);
            expect((await getHome(away.id)).mail.messageGetSummary(await res.text())?.subject).toBe('Kept');
        } finally {
            lookup.mockRestore();
        }
        expect(replies()).toEqual([]);
    });

    test('a send that never ends does not hold the delivery', async () => {
        sent.mockImplementation(() => new Promise<boolean>(() => {}));
        expect((await deliver(message())).status).toBe(200);
        expect(replies()).toHaveLength(1);
    });

    test('a mail without a Message-ID gets a reply outside any thread', async () => {
        expect((await deliver(message({ messageId: null }))).status).toBe(200);
        expect(replies()).toHaveLength(1);
        expect(replies()[0].inReplyTo).toBeUndefined();
        expect(replies()[0].references).toBeUndefined();
    });

    test('a mail without a subject gets a reply named Automated reply', async () => {
        expect((await deliver(message({ subject: '' }))).status).toBe(200);
        expect(replies()[0].subject).toBe('Automated reply');
    });

    // The settings route refuses such a reply, so this one is handed over directly.
    test('sends none for a reply whose message has no words', async () => {
        const person = await getUserById(away.id);
        if (!person) throw new Error('test user missing');
        const home = await getUserHome(away.id);
        for (const html of [undefined, '', ' <p> </p> ', '<p><br></p>']) {
            const parsed = parseMail(Buffer.from(message()));
            expect(awayReplyFor(home.mail, { user: person, reply: { on: true, html } }, parsed, Date.now())).toBeNull();
        }
    });

    test('a person gets at most 100 replies a day', async () => {
        const capped = await awayUser({ on: true, html: HTML });
        const person = await getUserById(capped.id);
        if (!person) throw new Error('test user missing');
        const home = await getUserHome(capped.id);
        const reply = home.settings.get().email?.awayReply;
        const answers = Array.from({ length: 101 }, () =>
            awayReplyFor(
                home.mail,
                { user: person, reply },
                parseMail(Buffer.from(message({ to: capped.email }))),
                Date.now(),
            ),
        );
        expect(answers.filter(Boolean)).toHaveLength(100);
        expect(answers.at(-1)).toBeNull();
    });
});
