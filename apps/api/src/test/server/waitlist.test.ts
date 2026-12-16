import { afterAll, beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { MEMBER_NAME_MAX_LENGTH } from '@workspace/lib/constants/auth';
import type { ServerSettings } from '@workspace/lib/types/settings';
import type { DeepPartial } from '@workspace/lib/types/util';
import type { WaitlistEntry } from '@workspace/lib/types/waitlist';
import { mailAddress } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { getPublicConfig } from '../../lib/config/server-config';
import { getServerSettings, updateServerSettings } from '../../lib/config/server-settings';
import { welcomeMail } from '../../lib/mail/welcome';
import { getOrgRole, getUserByEmail } from '../../lib/user';
import * as members from '../../lib/user/member';
import { buildInviteEmail } from '../../lib/waitlist/waitlist';
import { securityLogLines, securityLogLinesSince } from '../security-log-test-helpers';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    createTeam,
    extractSessionToken,
    findOrFail,
    getTestContext,
    present,
    signsIn,
} from '../setup';

describe('Waitlist', () => {
    let ctx: TestContext;
    let onboardingBefore: ServerSettings['onboarding'];

    beforeAll(async () => {
        ctx = await getTestContext();
        onboardingBefore = structuredClone(getServerSettings().onboarding);
        await putOnboarding({ waitlist: { enabled: true } });
    });

    // The server settings are the whole worker's.
    afterAll(async () => {
        await updateServerSettings({ onboarding: onboardingBefore });
    });

    async function putOnboarding(onboarding: DeepPartial<ServerSettings['onboarding']>): Promise<ServerSettings> {
        return assertJson<ServerSettings>(
            await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ onboarding }),
            }),
        );
    }

    // An address, or a username, no other test or run takes.
    const newAddress = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}@example.com`;
    const newUsername = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}`;

    const submit = (email: string, notes = ''): Promise<Response> =>
        ctx.app.handle(
            new Request('http://localhost/p/waitlist', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, notes }),
            }),
        );

    async function entries(status?: string): Promise<WaitlistEntry[]> {
        const query = status ? `?status=${status}` : '';
        return assertJson<WaitlistEntry[]>(
            await authedRequest(ctx.alice.user.sessionToken, `/waitlist/entries${query}`),
        );
    }

    async function entryOf(email: string, status?: string): Promise<WaitlistEntry | undefined> {
        return (await entries(status)).find((entry) => entry.email === email);
    }

    // A pending entry for a fresh address, through the public submit.
    async function pending(name: string): Promise<WaitlistEntry> {
        const email = newAddress(name);
        expect((await submit(email)).status).toBe(200);
        return present(await entryOf(email, 'pending'), `the pending entry of ${email}`);
    }

    const ownerCall = (path: string, method = 'PUT') =>
        authedRequest(ctx.alice.user.sessionToken, `/waitlist/entries/${path}`, { method });

    // An invitation for a fresh waitlist entry, through the public submit and the owner's accept.
    async function invite(name: string): Promise<{ entry: WaitlistEntry; token: string }> {
        const entry = await pending(name);
        const accepted = await assertJson<{ inviteToken: string }>(await ownerCall(`${entry.id}/accept`));
        return { entry, token: accepted.inviteToken };
    }

    const inviteInfo = async (token: string) =>
        assertJson<{ valid: boolean; email?: string; mailDomain?: string; orgName?: string }>(
            await ctx.app.handle(new Request(`http://localhost/p/invite/${token}`)),
        );

    const register = (token: string, body: object, headers: Record<string, string> = {}): Promise<Response> =>
        ctx.app.handle(
            new Request(`http://localhost/p/invite/${token}/register`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...headers },
                body: JSON.stringify(body),
            }),
        );

    const registerAs = (token: string, username: string): Promise<Response> =>
        register(token, { name: 'Mira', username, password: 'testpassword123' });

    // -- Public submit --

    test('submit to waitlist', async () => {
        const email = newAddress('submitted');
        const res = await submit(email, 'I want in!');
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true });
        expect(await entryOf(email, 'pending')).toMatchObject({ email, notes: 'I want in!' });
    });

    test('submit deduplicates by email', async () => {
        const email = newAddress('twice');
        expect((await submit(email, 'first notes')).status).toBe(200);
        expect((await submit(email, 'Updated notes')).status).toBe(200);
        const mine = (await entries()).filter((entry) => entry.email === email);
        expect(mine.map((entry) => entry.notes)).toEqual(['Updated notes']);
    });

    test('two spellings of one address are one entry, with the domain people read', async () => {
        const local = `zoe-${crypto.randomUUID().slice(0, 8)}`;
        expect((await submit(`Z${local.slice(1)}@xn--mnchen-3ya.de`, 'first')).status).toBe(200);
        expect((await submit(`${local}@münchen.de`, 'second')).status).toBe(200);
        // A tab drops out of a folded domain, so the address is checked as written.
        expect((await submit(`${local}@mün\tchen.de`, 'third')).status).toBe(400);

        const mine = (await entries()).filter((e) => e.email.startsWith(`${local}@`));
        expect(mine.map((e) => [e.email, e.notes])).toEqual([[`${local}@münchen.de`, 'second']]);
    });

    test('submit rejects invalid email', async () => {
        expect((await submit('not-an-email')).status).toBe(400);
    });

    test('submit fails when waitlist is disabled', async () => {
        const email = newAddress('blocked');
        await putOnboarding({ waitlist: { enabled: false } });
        try {
            expect((await submit(email)).status).toBe(403);
        } finally {
            await putOnboarding({ waitlist: { enabled: true } });
        }
        expect(await entryOf(email)).toBeUndefined();
    });

    // -- Admin list --

    test('the owner can list waitlist entries', async () => {
        const email = newAddress('listed');
        expect((await submit(email, 'Listed notes')).status).toBe(200);
        expect(await entryOf(email, 'pending')).toMatchObject({ email, status: 'pending', notes: 'Listed notes' });
    });

    test('a non-owner cannot list the waitlist', async () => {
        const res = await authedRequest(ctx.bob.user.sessionToken, '/waitlist/entries');
        expect(res.status).toBe(403);
    });

    // -- Admin accept --

    test('the owner can accept an entry', async () => {
        const entry = await pending('accepted');
        const data = await assertJson<{ email: string; inviteToken: string }>(await ownerCall(`${entry.id}/accept`));
        expect(data.email).toBe(entry.email);
        expect((await inviteInfo(data.inviteToken)).email).toBe(entry.email);
    });

    test('entry is now in invited status', async () => {
        const { entry } = await invite('invited');
        const invited = findOrFail(await entries('invited'), (e) => e.id === entry.id);
        expect(invited.status).toBe('invited');
        expect(invited.invitedAt).toBeInstanceOf(Date);
        expect(present(invited.inviteExpiresAt, 'the expiry').getTime()).toBeGreaterThan(Date.now());
    });

    test('accepting already-invited entry fails', async () => {
        const { entry } = await invite('accepted-twice');
        expect((await ownerCall(`${entry.id}/accept`)).status).toBe(400);
    });

    // -- Invite token validation --

    test('valid invite token returns entry info', async () => {
        const { entry, token } = await invite('valid');
        expect(await inviteInfo(token)).toEqual({
            valid: true,
            email: entry.email,
            mailDomain: getPublicConfig().mailDomain,
            orgName: getPublicConfig().orgName,
        });
    });

    test('invalid token returns valid: false', async () => {
        expect((await inviteInfo('nonexistent-token')).valid).toBe(false);
    });

    test('an invite past its expiry no longer opens or registers', async () => {
        const { entry, token } = await invite('expired');
        const expiresAt = present(present(await entryOf(entry.email), 'the entry').inviteExpiresAt, 'the expiry');
        setSystemTime(new Date(expiresAt.getTime() + 1000));
        try {
            expect((await inviteInfo(token)).valid).toBe(false);
            expect((await registerAs(token, newUsername('late'))).status).toBe(400);
        } finally {
            setSystemTime();
        }
    });

    // -- Resend invite --

    test('the owner can resend an invite', async () => {
        const { entry, token } = await invite('resent');
        const data = await assertJson<{ email: string; inviteToken: string }>(await ownerCall(`${entry.id}/resend`));
        expect(data.inviteToken).not.toBe(token);
        expect((await inviteInfo(data.inviteToken)).email).toBe(entry.email);
    });

    test('old token is invalid after resend', async () => {
        const { entry, token } = await invite('resent-old');
        const resent = await assertJson<{ inviteToken: string }>(await ownerCall(`${entry.id}/resend`));
        expect((await inviteInfo(token)).valid).toBe(false);
        expect((await inviteInfo(resent.inviteToken)).valid).toBe(true);
    });

    // -- Register via invite --

    test('register rejects reserved username', async () => {
        const { token } = await invite('reserved');
        const res = await register(token, { name: 'Admin', username: 'admin', password: 'testpassword123' });
        expect(res.status).toBe(400);
    });

    test('register rejects short password', async () => {
        const { token } = await invite('short');
        const res = await register(token, { name: 'Test', username: newUsername('short'), password: 'short' });
        expect(res.status).toBe(422);
    });

    test("register refuses a name longer than a member's may be", async () => {
        const { token } = await invite('long-name');
        const res = await register(token, {
            name: 'W'.repeat(MEMBER_NAME_MAX_LENGTH + 1),
            username: newUsername('long'),
            password: 'testpassword123',
        });
        expect(res.status).toBe(422);
    });

    test('register with valid invite token creates account', async () => {
        const { token } = await invite('registered');
        const res = await register(
            token,
            { name: 'Waitlist User', username: newUsername('waitlistuser'), password: 'testpassword123' },
            { 'X-Real-IP': '203.0.113.7', 'User-Agent': 'Firefox' },
        );
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true });

        // Signed-in browsers shows the browser and address of this first session.
        const signedIn = await auth.api.getSession({
            headers: new Headers({ cookie: `better-auth.session_token=${extractSessionToken(res.headers)}` }),
        });
        expect(signedIn?.session).toMatchObject({ ipAddress: '203.0.113.7', userAgent: 'Firefox' });
    });

    test('entry is now registered', async () => {
        const { entry, token } = await invite('now-registered');
        expect((await registerAs(token, newUsername('now'))).status).toBe(200);
        const registered = findOrFail(await entries('registered'), (e) => e.id === entry.id);
        expect(registered.status).toBe('registered');
        expect(registered.registeredAt).toBeInstanceOf(Date);
    });

    test('a registered entry cannot be accepted again', async () => {
        const { entry, token } = await invite('accepted-after-registering');
        expect((await registerAs(token, newUsername('done'))).status).toBe(200);
        expect((await ownerCall(`${entry.id}/accept`)).status).toBe(400);
        expect((await entryOf(entry.email))?.status).toBe('registered');
    });

    test('used token is no longer valid', async () => {
        const { token } = await invite('used');
        expect((await registerAs(token, newUsername('used'))).status).toBe(200);
        expect((await inviteInfo(token)).valid).toBe(false);
    });

    test('registering with used token fails', async () => {
        const { token } = await invite('replayed');
        expect((await registerAs(token, newUsername('first'))).status).toBe(200);
        expect((await registerAs(token, newUsername('replayer'))).status).toBe(400);
    });

    test('a registration is a member of the org who signs in, and a taken username is refused', async () => {
        const username = newUsername('mira');
        expect((await registerAs((await invite('mira')).token, username)).status).toBe(200);
        const mira = present(await getUserByEmail(`${username}@${getPublicConfig().mailDomain}`), 'the new account');
        expect(await getOrgRole(mira.id)).toBe('member');
        expect(await signsIn(mira.email, 'testpassword123')).toBe(true);

        const taken = await registerAs((await invite('mira-two')).token, username);
        expect(taken.status).toBe(409);
        expect(await taken.text()).toBe('Username is already taken');
    });

    test('registering from an invite writes an ok sign-in with invite', async () => {
        const username = newUsername('logged');
        const { token } = await invite(username);
        const before = securityLogLines().length;
        expect((await registerAs(token, username)).status).toBe(200);
        const created = present(await getUserByEmail(`${username}@${getPublicConfig().mailDomain}`), 'the account');
        expect(securityLogLinesSince(before, { method: 'invite', who: created.id })).toEqual([
            expect.objectContaining({ via: 'web', method: 'invite', outcome: 'ok', who: created.id }),
        ]);
    });

    test('an invite sign-in whose response is not ok writes no ok line', async () => {
        const createMember = members.createMember;
        // The account gets another password than the one the sign-in sends, so better-auth refuses it.
        const other = spyOn(members, 'createMember').mockImplementation((input) =>
            createMember({ ...input, password: 'another-password-1' }),
        );
        const username = newUsername('refused');
        const { token } = await invite(username);
        const before = securityLogLines().length;
        try {
            expect((await registerAs(token, username)).headers.get('set-cookie')).toBeNull();
        } finally {
            other.mockRestore();
        }
        expect(securityLogLinesSince(before, { method: 'invite' })).toEqual([]);
    });

    test('one invitation makes one account, however many registrations race it', async () => {
        const { token } = await invite('racer');
        const usernames = Array.from({ length: 5 }, () => newUsername('racer'));
        const statuses = await Promise.all(
            usernames.map(async (username) => (await registerAs(token, username)).status),
        );
        expect(statuses.filter((status) => status === 200)).toHaveLength(1);
        const accounts = await Promise.all(
            usernames.map((username) => getUserByEmail(`${username}@${getPublicConfig().mailDomain}`)),
        );
        expect(accounts.filter((account) => account !== null)).toHaveLength(1);
    });

    test('a refused registration leaves the invitation open', async () => {
        const taken = newUsername('taken');
        expect((await registerAs((await invite('taker')).token, taken)).status).toBe(200);
        const { token } = await invite('second-try');
        expect((await registerAs(token, taken)).status).toBe(409);
        expect((await registerAs(token, newUsername('second-try'))).status).toBe(200);
    });

    test("a registration with a team's address is refused as a taken username, and the invitation stays open", async () => {
        const { orgId, mailDomain } = getPublicConfig();
        const teamId = await createTeam(ctx, orgId, 'Waitlist Sales');
        const sales = newUsername('sales');
        getAuthDrizzleDb()
            .insert(mailAddress)
            .values({ address: `${sales}@${mailDomain}`, teamId })
            .run();
        const { token } = await invite('sales-hopeful');

        const taken = await registerAs(token, sales);
        expect(taken.status).toBe(409);
        expect(await taken.text()).toBe('Username is already taken');
        expect((await registerAs(token, newUsername('sales-hopeful'))).status).toBe(200);
    });

    // -- Reject and delete --

    test('the owner can reject an entry', async () => {
        const entry = await pending('reject-me');
        expect((await ownerCall(`${entry.id}/reject`)).status).toBe(200);
        expect((await entryOf(entry.email, 'rejected'))?.id).toBe(entry.id);
    });

    test('rejected entry can be re-accepted', async () => {
        const entry = await pending('re-accept');
        expect((await ownerCall(`${entry.id}/reject`)).status).toBe(200);
        expect((await ownerCall(`${entry.id}/accept`)).status).toBe(200);
        expect((await entryOf(entry.email, 'invited'))?.id).toBe(entry.id);
    });

    test('the owner can delete an entry', async () => {
        const entry = await pending('delete-me');
        expect((await ownerCall(entry.id, 'DELETE')).status).toBe(200);
        expect(await entryOf(entry.email)).toBeUndefined();
    });

    // -- Waitlist disabled guard on owner routes --

    test('owner routes return 403 when waitlist is disabled', async () => {
        await putOnboarding({ waitlist: { enabled: false } });
        try {
            const res = await authedRequest(ctx.alice.user.sessionToken, '/waitlist/entries');
            expect(res.status).toBe(403);
        } finally {
            await putOnboarding({ waitlist: { enabled: true } });
        }
    });

    // -- Invite email template in settings --

    test('invite email template is in server settings', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/server');
        const data = await assertJson<ServerSettings>(res);
        expect(data.onboarding.inviteEmail.subject).toContain('{orgName}');
        expect(data.onboarding.inviteEmail.body).toContain('{inviteLink}');
    });

    test('admin can update invite email template', async () => {
        const { subject } = getServerSettings().onboarding.inviteEmail;
        try {
            const data = await putOnboarding({ inviteEmail: { subject: 'Welcome to {orgName}!' } });
            expect(data.onboarding.inviteEmail.subject).toBe('Welcome to {orgName}!');
        } finally {
            await updateServerSettings({ onboarding: { inviteEmail: { subject } } });
        }
    });

    // -- HTML body escaping (regression for HTML-injection in templated tokens) --

    test('buildInviteEmail HTML-escapes substituted tokens in the body', async () => {
        // A waitlist address is validated, but the substitution escapes anyway, as an org name may hold HTML too.
        const { body } = getServerSettings().onboarding.inviteEmail;
        await putOnboarding({ inviteEmail: { body: '<p>Hi {email} on {domain}</p>' } });
        try {
            const mail = buildInviteEmail({ email: 'a<script>@x.test', inviteToken: 'tok-abc' });
            expect(mail.html).not.toContain('a<script>@x.test');
            expect(mail.html).toContain('a&lt;script&gt;@x.test');
        } finally {
            await updateServerSettings({ onboarding: { inviteEmail: { body } } });
        }
    });

    test('welcomeMail encodes non-ASCII names in headers per RFC 2047', async () => {
        // Raw bytes in a header are what strict parsers reject, so nodemailer wraps them in encoded-words.
        const welcome = structuredClone(getServerSettings().onboarding.welcomeMail);
        await putOnboarding({ welcomeMail: { enabled: true, body: '<p>Hi {name}.</p>' } });
        try {
            const raw = present(await welcomeMail('Café Owner', 'cafe@test.eigen.is'), 'the welcome mail');
            const headerSection = raw.toString('utf8').split('\r\n\r\n')[0] ?? '';
            expect(headerSection).not.toContain('Café');
            expect(headerSection).toMatch(/=\?UTF-8\?[QB]\?[^?]+\?=/);
        } finally {
            await updateServerSettings({ onboarding: { welcomeMail: welcome } });
        }
    });

    test('welcomeMail HTML-escapes the user name when substituted into the body', async () => {
        // The text/plain part keeps the raw characters, which a mail client shows as text, so only the html part is
        // read, with nodemailer's quoted-printable soft wraps undone.
        const welcome = structuredClone(getServerSettings().onboarding.welcomeMail);
        await putOnboarding({ welcomeMail: { enabled: true, body: '<p>Hi {name}, welcome.</p>' } });
        try {
            const raw = present(await welcomeMail('Alice <script>', 'alice@test.eigen.is'), 'the welcome mail');
            const htmlPart = (raw.toString('utf8').split('Content-Type: text/html;')[1] ?? '').replace(/=\r?\n/g, '');
            expect(htmlPart).not.toContain('<script>');
            expect(htmlPart).toContain('&lt;script&gt;');
        } finally {
            await updateServerSettings({ onboarding: { welcomeMail: welcome } });
        }
    });
});
