// The away reply goes to each sender once, from the person who is away, and to no list, program, bounce or spam. Every
// test delivers mail through Postfix's route. The reply goes out after the route answered, so a test that expects none
// delivers a mail that does get one behind it, and waits for that.
import type { Mock } from 'bun:test';
import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { AwayReply, TeamAddress } from '@workspace/lib/types/settings';
import { getMailDomain, getServerConfig } from '../../lib/config/server-config';
import { updateServerSettings } from '../../lib/config/server-settings';
import { getUserHome } from '../../lib/home';
import { AWAY_TOLD_MAX } from '../../lib/mail/away-reply';
import * as mailer from '../../lib/mailer/mailer';
import { restoreEnvAfterEach } from '../env-test-helpers';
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

restoreEnvAfterEach(['COMPOSE_PROFILES']);

beforeAll(async () => {
    await ensureServer();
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

    // The replies sent so far, once the one to a new sender's mail has gone out behind them.
    async function repliesBefore(person = away): Promise<ReturnType<typeof replies>> {
        const subject = `Fence ${crypto.randomUUID()}`;
        expect((await deliver(message({ to: person.email, subject }), person.email)).status).toBe(200);
        await waitUntil(() => replies().some((mail) => mail.subject === `Auto: ${subject}`), 'the reply to the fence');
        return replies().filter((mail) => !mail.subject.startsWith('Auto: Fence '));
    }

    test("answers a sender's first mail once, to its return path, in its thread", async () => {
        const from = `first-${crypto.randomUUID()}@external.com`;
        const returnPath = `bounces-${crypto.randomUUID()}@lists.external.com`;
        const messageId = `<${crypto.randomUUID()}@external.com>`;
        const first = message({ from, returnPath, messageId, headers: ['References: <earlier@external.com>'] });
        expect((await deliver(first)).status).toBe(200);
        expect(await repliesBefore()).toHaveLength(1);
        expect((await deliver(message({ from, returnPath }))).status).toBe(200);

        const answers = await repliesBefore();
        expect(answers).toHaveLength(1);
        const [reply] = answers;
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

    test('answers a sender once, whatever the capitals of their address', async () => {
        const from = `anna-${crypto.randomUUID()}@external.com`;
        expect((await deliver(message({ from }))).status).toBe(200);
        expect(await repliesBefore()).toHaveLength(1);
        expect((await deliver(message({ from: from.toUpperCase() }))).status).toBe(200);
        expect(await repliesBefore()).toHaveLength(1);
    });

    // Anna's own away reply, or her post to a list, is not a mail she got an answer to.
    test.each([
        ['an automatic mail', 'Auto-Submitted: auto-replied'],
        ['a list post', 'List-Id: <news.external.com>'],
    ])('still answers a sender whose earlier mail was %s', async (_case, header) => {
        const from = `later-${crypto.randomUUID()}@external.com`;
        expect((await deliver(message({ from, headers: [header] }))).status).toBe(200);
        expect((await deliver(message({ from, subject: 'By hand' }))).status).toBe(200);
        expect((await repliesBefore()).map((reply) => reply.subject)).toEqual(['Auto: By hand']);
    });

    // Writes to the person from one address, and says how many replies that address has by then.
    function sender(person: TestUser): () => Promise<number> {
        const from = `again-${crypto.randomUUID()}@external.com`;
        return async () => {
            expect((await deliver(message({ from, to: person.email }), person.email)).status).toBe(200);
            return (await repliesBefore(person)).length;
        };
    }

    test('a new day or switch tells everybody again, and a corrected message nobody', async () => {
        const person = await awayUser({ on: true, html: HTML });
        const write = sender(person);
        expect(await write()).toBe(1);
        await saveReply(person, { html: '<p>Away, sorry.</p>' });
        expect(await write()).toBe(1);
        await saveReply(person, { end: Date.now() + 24 * 60 * 60 * 1000 });
        expect(await write()).toBe(2);
        await saveReply(person, { start: Date.now() - 24 * 60 * 60 * 1000 });
        expect(await write()).toBe(3);
        await saveReply(person, { on: false });
        await saveReply(person, { on: true });
        expect(await write()).toBe(4);
    });

    // A second tab still shows the days from before, and saves as new what the first one saved already.
    test('the same switch and days saved again tell nobody again', async () => {
        const person = await awayUser({ on: true, html: HTML });
        const write = sender(person);
        expect(await write()).toBe(1);
        await saveReply(person, { on: true, start: null, end: null });
        expect(await write()).toBe(1);

        const days = { start: Date.now() - 24 * 60 * 60 * 1000, end: Date.now() + 24 * 60 * 60 * 1000 };
        await saveReply(person, days);
        expect(await write()).toBe(2);
        await saveReply(person, { on: true, ...days });
        expect(await write()).toBe(2);
        await saveReply(person, { start: null });
        expect(await write()).toBe(3);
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
        ['a return path that hides another address', () => ({ returnPath: '"victim@external.com>"@attacker.com' })],
        ['a sender address no mail server takes', () => ({ from: `${'a.'.repeat(200)}a@external.com` })],
        ['a list server', () => ({ from: 'listserv@external.com' })],
        ['majordomo', () => ({ from: 'Majordomo@external.com' })],
        ['bulk mail', () => ({ headers: ['Precedence: bulk'] })],
        ['mail the person got in Bcc', () => ({ to: 'someone-else@external.com' })],
        ['spam', () => ({ headers: ['X-Eigen-Spam: Yes'] })],
    ])('sends none for %s, and the mail arrives', async (_case, opts) => {
        expect((await deliver(message(opts()))).status).toBe(200);
        expect(await repliesBefore()).toEqual([]);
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
        expect(await repliesBefore()).toEqual([]);
    });

    test('sends none while the spam filter is off', async () => {
        process.env['COMPOSE_PROFILES'] = 'edge,mail';
        expect((await deliver(message())).status).toBe(200);
        process.env['COMPOSE_PROFILES'] = 'edge,mail,spam';
        expect(await repliesBefore()).toEqual([]);
    });

    test('sends none for a deactivated person', async () => {
        setDeactivatedAt(away.id, new Date());
        try {
            expect((await deliver(message())).status).toBe(200);
        } finally {
            setDeactivatedAt(away.id, null);
        }
        expect(await repliesBefore()).toEqual([]);
    });

    test('sends none before the first day, after the last, or once turned off', async () => {
        const day = 24 * 60 * 60 * 1000;
        const later = await awayUser({ on: true, start: Date.now() + day, html: HTML });
        const ended = await awayUser({ on: true, end: Date.now() - day, html: HTML });
        const off = await awayUser({ on: false, html: HTML });
        for (const person of [later, ended, off]) {
            expect((await deliver(message({ to: person.email }), person.email)).status).toBe(200);
            await saveReply(person, { on: true, start: null, end: null });
            expect(await repliesBefore(person)).toEqual([]);
            sent.mockClear();
        }
    });

    test('sends none for mail to a role address, though the admin who gets it is away', async () => {
        await saveReply(ctx.alice.user, { on: true, html: HTML });
        try {
            const to = `postmaster@${getMailDomain()}`;
            expect((await deliver(message({ to: `${to}, ${ctx.alice.user.email}` }), to)).status).toBe(200);
            expect(await repliesBefore(ctx.alice.user)).toEqual([]);
        } finally {
            await saveReply(ctx.alice.user, { on: false });
        }
    });

    test("sends none for mail to a team's mailbox, though a member is away", async () => {
        const orgId = getServerConfig()?.orgId ?? '';
        await call(ctx.alice.user, 'POST', '/auth/organization/set-active', { organizationId: orgId });
        const teamId = await createTeam(ctx, orgId, `Away ${crypto.randomUUID().slice(0, 8)}`);
        await addMember(ctx, teamId, away.id);
        const address = `away-team-${crypto.randomUUID().slice(0, 8)}@${getMailDomain()}`;
        const body: TeamAddress = { address, mailbox: true, internalOnly: false };
        expect((await call(ctx.alice.user, 'PUT', `/team/${teamOwnerId(teamId)}/address`, body)).status).toBe(200);

        expect((await deliver(message({ to: `${address}, ${away.email}` }), address)).status).toBe(200);
        expect(await repliesBefore()).toEqual([]);
    });

    test("a guest's mail is still refused as before", async () => {
        const guest = await createTestGuest('Away Guest');
        expect((await deliver(message({ to: guest.email }), guest.email)).status).toBe(404);
    });

    test('a failure before the send is logged, and the mail is stored', async () => {
        const home = await getUserHome(away.id);
        const keep = spyOn(home.settings, 'set').mockRejectedValue(new Error('the disk is full'));
        const logged = spyOn(console, 'error').mockImplementation(() => {});
        try {
            const res = await deliver(message({ subject: 'Kept' }));
            expect(res.status).toBe(200);
            expect(home.mail.messageGetSummary(await res.text())?.subject).toBe('Kept');
            await waitUntil(() => logged.mock.calls.some(([text]) => text === 'mail: an away reply failed'), 'the log');
        } finally {
            keep.mockRestore();
            logged.mockRestore();
        }
        expect(replies()).toEqual([]);
    });

    test('a send that never ends does not hold the delivery', async () => {
        sent.mockImplementation(() => new Promise<boolean>(() => {}));
        expect((await deliver(message())).status).toBe(200);
        await waitUntil(() => replies().length === 1, 'the reply');
    });

    test('a mail without a Message-ID gets a reply outside any thread', async () => {
        expect((await deliver(message({ messageId: null }))).status).toBe(200);
        const [reply] = await repliesBefore();
        expect(reply.inReplyTo).toBeUndefined();
        expect(reply.references).toBeUndefined();
    });

    test('a mail without a subject gets a reply named Automated reply', async () => {
        expect((await deliver(message({ subject: '' }))).status).toBe(200);
        expect((await repliesBefore()).map((reply) => reply.subject)).toEqual(['Automated reply']);
    });

    // A sender who wrote before takes none of the day's 100.
    test('a person gets at most 100 replies a day', async () => {
        const capped = await awayUser({ on: true, html: HTML });
        const from = `often-${crypto.randomUUID()}@external.com`;
        const write = async (opts: Message = {}) =>
            expect((await deliver(message({ ...opts, to: capped.email }), capped.email)).status).toBe(200);
        await write({ from });
        await waitUntil(() => replies().length === 1, 'the first reply');
        for (let i = 0; i < 5; i++) await write({ from });
        for (let i = 0; i < 99; i++) await write();
        await waitUntil(() => replies().length === 100, '100 replies');
        await write();
        await (await getUserHome(capped.id)).settings.settled();
        expect(await repliesBefore()).toHaveLength(100);
    });

    test('a full list of who got the reply sends no more, and none of it reaches the browser', async () => {
        const person = await awayUser({ on: true, html: HTML });
        const told = Array.from({ length: AWAY_TOLD_MAX }, (_, i) => [`told-${i}@external.com`, true as const]);
        const { settings } = await getUserHome(person.id);
        await settings.set({ awayTold: Object.fromEntries(told) });
        expect((await deliver(message({ to: person.email }), person.email)).status).toBe(200);
        await settings.settled();
        expect(await repliesBefore()).toEqual([]);

        const view = await authedRequest(person.sessionToken, `/space/${person.id}/settings`);
        expect(await view.text()).not.toContain('told-');
    });
});
