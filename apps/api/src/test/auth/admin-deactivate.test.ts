import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import { eq } from 'drizzle-orm';
import { apikey, session } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { requestOtp, verifyOtpAndSignIn } from '../../lib/auth/guest-auth';
import { verifyProtocolAuth } from '../../lib/auth/protocol-auth';
import { updateServerConfig } from '../../lib/config/server-config';
import * as mailer from '../../lib/mailer/mailer';
import { getUserById } from '../../lib/user';
import type { TestContext, TestUser } from '../setup';
import {
    app,
    assertJson,
    authedRequest,
    createTestGuest,
    createTestUser,
    getTestContext,
    hasSession,
    signsIn,
} from '../setup';
import { loginsOf, mark, setDeactivatedAt, setOrgRole } from '../sso-test-helpers';
import {
    asksForCode,
    PASSWORD,
    setUpTotp,
    signedInBrowser,
    signInTrusted,
    trustDevice,
    trustedDevices,
    turnOnTwoFactor,
    twoFactorState,
} from '../two-factor-test-helpers';

const DEACTIVATED = 'This account is deactivated. Ask your administrator.';

function address(local: string): string {
    return `${local}-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`;
}

function sessionsOf(userId: string): number {
    return getAuthDrizzleDb().select().from(session).where(eq(session.userId, userId)).all().length;
}

// A password sign-in over HTTP, as the login page sends it.
function signInByPassword(email: string): Promise<Response> {
    return app.handle(
        new Request('http://localhost/auth/sign-in/email', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password: PASSWORD }),
        }),
    );
}

// The code the guest's mail would carry, from a request as the guest page sends it.
async function guestCode(email: string, ip: string): Promise<string> {
    const send = spyOn(mailer, 'sendMail').mockResolvedValue(true);
    try {
        await requestOtp(email, ip);
        const text = send.mock.calls.at(-1)?.[0].text ?? '';
        return /\b(\d{6})\b/.exec(text)?.[1] ?? '';
    } finally {
        send.mockRestore();
    }
}

describe('a deactivated account', () => {
    beforeAll(async () => {
        await getTestContext();
    });

    test('a password sign-in answers 403 in words and makes no session', async () => {
        const dana = await createTestUser(address('dana'), PASSWORD, 'Dana');
        setDeactivatedAt(dana.id, new Date());
        const before = sessionsOf(dana.id);
        const res = await signInByPassword(dana.email);
        expect(res.status).toBe(403);
        expect((await res.json()).message).toBe(DEACTIVATED);
        expect(res.headers.getSetCookie()).toEqual([]);
        expect(sessionsOf(dana.id)).toBe(before);

        setDeactivatedAt(dana.id, null);
        expect((await signInByPassword(dana.email)).status).toBe(200);
    });

    test('a 2FA member is refused at the password step, with no cookie for the code step', async () => {
        const erin = await createTestUser(address('erin'), PASSWORD, 'Erin');
        turnOnTwoFactor(erin.id);
        setDeactivatedAt(erin.id, new Date());
        const res = await signInByPassword(erin.email);
        expect(res.status).toBe(403);
        expect((await res.json()).message).toBe(DEACTIVATED);
        expect(res.headers.getSetCookie()).toEqual([]);
    });

    test("a guest's right code answers 403 in words and makes no session", async () => {
        const gil = await createTestGuest('Gil');
        setDeactivatedAt(gil.id, new Date());
        const before = sessionsOf(gil.id);
        const ip = `198.51.100.${Math.floor(Math.random() * 250)}`;
        const res = await verifyOtpAndSignIn(gil.email, await guestCode(gil.email, ip), { ip, browser: null });
        expect(res.status).toBe(403);
        expect((await res.json()).message).toBe(DEACTIVATED);
        expect(sessionsOf(gil.id)).toBe(before);

        setDeactivatedAt(gil.id, null);
        expect(
            (await verifyOtpAndSignIn(gil.email, await guestCode(gil.email, ip), { ip, browser: null })).status,
        ).toBe(200);
    });
});

function setActiveAs(sessionToken: string, userId: string, active: unknown): Promise<Response> {
    return authedRequest(sessionToken, `/settings/user/${userId}/active`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active }),
    });
}

async function appPasswordOf(person: TestUser): Promise<{ key: string }> {
    return auth.api.createApiKey({
        body: { name: 'phone' },
        headers: { cookie: `better-auth.session_token=${person.sessionToken}` },
    });
}

function appPasswordRows(userId: string): number {
    return getAuthDrizzleDb().select().from(apikey).where(eq(apikey.referenceId, userId)).all().length;
}

function opensImap(email: string, password: string): Promise<boolean> {
    return verifyProtocolAuth(email, password, 'mail').then(
        () => true,
        () => false,
    );
}

describe('PUT /settings/user/:userId/active', () => {
    let ctx: TestContext;
    let admin: TestUser;

    beforeAll(async () => {
        ctx = await getTestContext();
        admin = await createTestUser(address('ada'), PASSWORD, 'Ada Admin');
        setOrgRole(admin.id, 'admin');
    });

    test('Deactivate ends every session and stops the password and app passwords, and deletes nothing else', async () => {
        const dana = await createTestUser(address('dana'), PASSWORD, 'Dana');
        const second = await createTestUser(dana.email, PASSWORD, 'Dana');
        const appPassword = await appPasswordOf(dana);
        trustDevice(dana.id);

        const res = await setActiveAs(admin.sessionToken, dana.id, false);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true });

        expect([await hasSession(dana.sessionToken), await hasSession(second.sessionToken)]).toEqual([false, false]);
        expect(await signsIn(dana.email, PASSWORD)).toBe(false);
        expect([await opensImap(dana.email, PASSWORD), await opensImap(dana.email, appPassword.key)]).toEqual([
            false,
            false,
        ]);
        expect(appPasswordRows(dana.id)).toBe(1);
        expect(trustedDevices(dana.id)).toHaveLength(1);
        expect(await hasSession(admin.sessionToken)).toBe(true);
    });

    test('Reactivate lets the same password and app password in again', async () => {
        const erin = await createTestUser(address('erin'), PASSWORD, 'Erin');
        const appPassword = await appPasswordOf(erin);
        expect((await setActiveAs(admin.sessionToken, erin.id, false)).status).toBe(200);

        const res = await setActiveAs(admin.sessionToken, erin.id, true);
        expect(res.status).toBe(200);
        expect((await getUserById(erin.id))?.deactivatedAt).toBeNull();
        expect(await signsIn(erin.email, PASSWORD)).toBe(true);
        expect([await opensImap(erin.email, PASSWORD), await opensImap(erin.email, appPassword.key)]).toEqual([
            true,
            true,
        ]);
    });

    test('Reactivate forgets the refusals a mail app piled up meanwhile, so the password works at once', async () => {
        // The account has the `xn--` form of its domain, and the refusals count under the readable one.
        await updateServerConfig({ memberDomains: { 'xn--mnchen-3ya.de': true } });
        const email = `kim-${crypto.randomUUID()}@xn--mnchen-3ya.de`;
        const kim = await createTestUser(email, PASSWORD, 'Kim');
        expect((await setActiveAs(admin.sessionToken, kim.id, false)).status).toBe(200);
        for (let i = 0; i < 10; i++) expect(await opensImap(kim.email, PASSWORD)).toBe(false);
        await expect(verifyProtocolAuth(kim.email, PASSWORD, 'mail')).rejects.toThrow('Too many failed');

        expect((await setActiveAs(admin.sessionToken, kim.id, true)).status).toBe(200);
        expect(await opensImap(kim.email, PASSWORD)).toBe(true);
    });

    test('a browser trusted before still skips the 2FA code after Reactivate, and 2FA stays on', async () => {
        const finn = await createTestUser(address('finn'), PASSWORD, 'Finn');
        const browser = signedInBrowser(finn);
        const secret = await setUpTotp(browser);
        await signInTrusted(browser, finn.email, secret);

        expect((await setActiveAs(admin.sessionToken, finn.id, false)).status).toBe(200);
        expect(await asksForCode(browser, finn.email).catch(() => 'refused')).toBe('refused');
        expect((await setActiveAs(admin.sessionToken, finn.id, true)).status).toBe(200);
        expect(await asksForCode(browser, finn.email)).toBe(false);
        expect(twoFactorState(finn.id)).toEqual({ enabled: true, secrets: 1 });
    });

    test("keeps a linked SSO member's login and mark, so after Reactivate SSO lets them in again", async () => {
        const lea = await createTestUser(address('lea'), PASSWORD, 'Lea');
        mark(lea.id);
        await (await auth.$context).internalAdapter.linkAccount({
            providerId: 'authentik',
            accountId: crypto.randomUUID(),
            userId: lea.id,
        });
        const providers = () => loginsOf(lea.id).map((login) => login.providerId);
        const before = providers();
        expect(before).toContain('authentik');

        for (const active of [false, true]) {
            expect((await setActiveAs(admin.sessionToken, lea.id, active)).status).toBe(200);
            expect(providers()).toEqual(before);
            expect((await getUserById(lea.id))?.emailVerified).toBe(true);
        }
    });

    test('a repeat keeps the first date, and the users list shows it', async () => {
        const gus = await createTestUser(address('gus'), PASSWORD, 'Gus');
        const first = new Date('2026-03-01T09:00:00Z');
        setDeactivatedAt(gus.id, first);
        expect((await setActiveAs(admin.sessionToken, gus.id, false)).status).toBe(200);
        expect((await getUserById(gus.id))?.deactivatedAt).toEqual(first);
        expect(await hasSession(gus.sessionToken)).toBe(false);

        const rows = await assertJson<AdminUserRow[]>(await authedRequest(admin.sessionToken, '/settings/users'));
        expect(rows.find((row) => row.id === gus.id)?.deactivatedAt).toEqual(first);
        expect(rows.find((row) => row.id === admin.id)).not.toHaveProperty('deactivatedAt');
    });

    test('deactivates and reactivates a guest, whom the guests list shows so', async () => {
        const guest = await createTestGuest('Hal');
        expect((await setActiveAs(admin.sessionToken, guest.id, false)).status).toBe(200);
        expect(await hasSession(guest.sessionToken)).toBe(false);
        const rows = await assertJson<AdminUserRow[]>(
            await authedRequest(admin.sessionToken, '/settings/users/guests'),
        );
        expect(rows.find((row) => row.id === guest.id)?.deactivatedAt).toBeInstanceOf(Date);
        expect((await setActiveAs(admin.sessionToken, guest.id, true)).status).toBe(200);
        expect((await getUserById(guest.id))?.deactivatedAt).toBeNull();
    });

    test('deactivates another admin', async () => {
        const ida = await createTestUser(address('ida'), PASSWORD, 'Ida');
        setOrgRole(ida.id, 'admin');
        expect((await setActiveAs(admin.sessionToken, ida.id, false)).status).toBe(200);
        expect(await hasSession(ida.sessionToken)).toBe(false);
    });

    test('refuses your own account, either way', async () => {
        for (const active of [false, true]) {
            const res = await setActiveAs(admin.sessionToken, admin.id, active);
            expect(res.status).toBe(400);
            expect(await res.text()).toContain("You can't change your own account's access here");
        }
        expect(await hasSession(admin.sessionToken)).toBe(true);
    });

    test("refuses the owner's, by an admin and by the owner", async () => {
        const owner = ctx.alice.user;
        for (const active of [false, true]) {
            const byAdmin = await setActiveAs(admin.sessionToken, owner.id, active);
            expect(byAdmin.status).toBe(400);
            expect(await byAdmin.text()).toContain("The owner's account can't be deactivated");
            const byOwner = await setActiveAs(owner.sessionToken, owner.id, active);
            expect(byOwner.status).toBe(400);
            expect(await byOwner.text()).toContain("You can't change your own account's access here");
        }
        expect((await getUserById(owner.id))?.deactivatedAt).toBeNull();
        expect(await hasSession(owner.sessionToken)).toBe(true);
    });

    test('an unknown user is a 404, a member who is no admin a 403, and a body without a boolean a 422', async () => {
        expect((await setActiveAs(admin.sessionToken, '00000000000000000000000000000000', false)).status).toBe(404);
        const jo = await createTestUser(address('jo'), PASSWORD, 'Jo');
        expect((await setActiveAs(ctx.bob.user.sessionToken, jo.id, false)).status).toBe(403);
        expect((await setActiveAs(admin.sessionToken, jo.id, 'no')).status).toBe(422);
        expect((await getUserById(jo.id))?.deactivatedAt).toBeNull();
        expect(await hasSession(jo.sessionToken)).toBe(true);
    });
});
