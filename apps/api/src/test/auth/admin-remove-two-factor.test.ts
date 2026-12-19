import { beforeAll, describe, expect, test } from 'bun:test';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import { eq } from 'drizzle-orm';
import { account, member, twoFactor, user as userSchema } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { verifyProtocolAuth } from '../../lib/auth/protocol-auth';
import { mailing } from '../mail-test-helpers';
import type { TestContext, TestUser } from '../setup';
import { assertJson, authedRequest, freshUser, getTestContext, hasSession } from '../setup';
import { setOrgRole } from '../sso-test-helpers';
import type { Browser } from '../two-factor-test-helpers';
import {
    asksForCode,
    PASSWORD,
    setUpTotp,
    signedInBrowser,
    signInTrusted,
    turnOnTwoFactor,
    twoFactorState,
} from '../two-factor-test-helpers';

function removeAs(sessionToken: string, userId: string): Promise<Response> {
    return authedRequest(sessionToken, `/settings/user/${userId}/two-factor`, { method: 'DELETE' });
}

// True when a password sign-in ends signed in, false when it stops to ask for a code.
async function signsInWithoutCode(email: string): Promise<boolean> {
    const result = await auth.api.signInEmail({ body: { email, password: PASSWORD } });
    return 'token' in result && typeof result.token === 'string';
}

describe('DELETE /settings/user/:userId/two-factor', () => {
    let ctx: TestContext;
    let admin: TestUser;

    beforeAll(async () => {
        ctx = await getTestContext();
        admin = await freshUser('Ada Admin');
        setOrgRole(admin.id, 'admin');
    });

    test('turns 2FA off, keeps sessions and app passwords', async () => {
        await mailing(async () => {
            const dana = await freshUser('Dana');
            const appPassword = await auth.api.createApiKey({
                body: { name: 'phone' },
                headers: { cookie: `better-auth.session_token=${dana.sessionToken}` },
            });
            turnOnTwoFactor(dana.id);
            expect(await signsInWithoutCode(dana.email)).toBe(false);

            const res = await removeAs(admin.sessionToken, dana.id);
            expect(res.status).toBe(200);
            expect(await res.json()).toEqual({ success: true });

            expect(twoFactorState(dana.id)).toEqual({ enabled: false, secrets: 0 });
            expect(await hasSession(dana.sessionToken)).toBe(true);
            expect((await verifyProtocolAuth(dana.email, appPassword.key, 'mail')).id).toBe(dana.id);
            expect(await signsInWithoutCode(dana.email)).toBe(true);
        });
    });

    test('a browser the person trusted asks for the code once they set 2FA up again', async () => {
        await mailing(async () => {
            const ida = await freshUser('Ida');
            const desk = signedInBrowser(ida);
            const secret = await setUpTotp(desk);
            const laptop: Browser = new Map();
            await signInTrusted(laptop, ida.email, secret);
            expect(await asksForCode(laptop, ida.email)).toBe(false);

            expect((await removeAs(admin.sessionToken, ida.id)).status).toBe(200);
            await setUpTotp(desk);
            expect(await asksForCode(laptop, ida.email)).toBe(true);
        });
    });

    // Else an admin could remove a peer admin's 2FA, set their password and sign in as them.
    test("another admin's is not an admin's to remove, nor the owner's", async () => {
        await mailing(async ({ spy: sent }) => {
            const eve = await freshUser('Eve');
            setOrgRole(eve.id, 'admin');
            turnOnTwoFactor(eve.id);
            for (const remover of [admin, ctx.alice.user]) {
                const res = await removeAs(remover.sessionToken, eve.id);
                expect(res.status).toBe(400);
                expect(await res.text()).toContain(
                    "An admin's or the owner's 2FA comes off only in Space with their own password, or on the server with ./eigen reset-2fa",
                );
            }
            expect(twoFactorState(eve.id)).toEqual({ enabled: true, secrets: 1 });
            expect(sent).not.toHaveBeenCalled();
        });
    });

    test("an account outside the org is not an admin's to remove", async () => {
        await mailing(async ({ spy: sent }) => {
            const otto = await freshUser('Otto');
            getAuthDrizzleDb().delete(member).where(eq(member.userId, otto.id)).run();
            turnOnTwoFactor(otto.id);
            const res = await removeAs(admin.sessionToken, otto.id);
            expect(res.status).toBe(400);
            expect(twoFactorState(otto.id)).toEqual({ enabled: true, secrets: 1 });
            expect(sent).not.toHaveBeenCalled();
        });
    });

    test('tells the person who removed it, by address, and when, in a mail with no link', async () => {
        await mailing(async ({ spy: sent }) => {
            const fay = await freshUser('Fay');
            turnOnTwoFactor(fay.id);
            expect((await removeAs(admin.sessionToken, fay.id)).status).toBe(200);

            expect(sent).toHaveBeenCalledTimes(1);
            const mail = sent.mock.calls[0]?.[0];
            expect(mail?.to).toEqual([{ name: 'Fay', address: fay.email }]);
            expect(mail?.from).toBeUndefined();
            expect(mail?.subject).toBe('2FA was removed from your account');
            expect(mail?.text).toContain('You now sign in with your password alone. To turn');
            const year = String(new Date().getUTCFullYear());
            for (const part of [mail?.text ?? '', mail?.html ?? '']) {
                expect(part).toContain(`${admin.email} removed`);
                expect(part).not.toContain('Ada Admin');
                expect(part).toContain(year);
                expect(part).toContain('UTC');
                expect(part).not.toMatch(/https?:|<a\s|href=/i);
            }
        });
    });

    test("an admin's name that holds a link stays out of the mail", async () => {
        await mailing(async ({ spy: sent }) => {
            const mallory = await freshUser('Mallory https://evil.example/x');
            setOrgRole(mallory.id, 'admin');
            const kai = await freshUser('Kai');
            turnOnTwoFactor(kai.id);
            expect((await removeAs(mallory.sessionToken, kai.id)).status).toBe(200);

            const mail = sent.mock.calls[0]?.[0];
            for (const part of [mail?.text, mail?.html]) {
                expect(part).toContain(mallory.email);
                expect(part).not.toContain('<a');
                expect(part).not.toContain('https://');
            }
        });
    });

    test('a failed send still removes it', async () => {
        await mailing(async ({ spy: sent }) => {
            sent.mockResolvedValue(false);
            const gus = await freshUser('Gus');
            turnOnTwoFactor(gus.id);
            const res = await removeAs(admin.sessionToken, gus.id);
            expect(res.status).toBe(200);
            expect(twoFactorState(gus.id)).toEqual({ enabled: false, secrets: 0 });
            expect(sent).toHaveBeenCalledTimes(1);
        });
    });

    test('a second call changes nothing and sends no second mail', async () => {
        await mailing(async ({ spy: sent }) => {
            const hal = await freshUser('Hal');
            turnOnTwoFactor(hal.id);
            expect((await removeAs(admin.sessionToken, hal.id)).status).toBe(200);
            expect((await removeAs(admin.sessionToken, hal.id)).status).toBe(200);
            expect(sent).toHaveBeenCalledTimes(1);
        });
    });

    test("an admin may not remove their own; Space's disable asks for the password", async () => {
        await mailing(async ({ spy: sent }) => {
            const ben = await freshUser('Ben');
            setOrgRole(ben.id, 'admin');
            turnOnTwoFactor(ben.id);
            const res = await removeAs(ben.sessionToken, ben.id);
            expect(res.status).toBe(400);
            expect(await res.text()).toContain('Turn off your own 2FA in Space, which asks for your password');
            expect(twoFactorState(ben.id)).toEqual({ enabled: true, secrets: 1 });
            expect(sent).not.toHaveBeenCalled();
        });
    });

    test("the owner's is not an admin's to remove, nor the owner's own", async () => {
        await mailing(async ({ spy: sent }) => {
            const owner = ctx.alice.user;
            turnOnTwoFactor(owner.id);
            try {
                const byAdmin = await removeAs(admin.sessionToken, owner.id);
                expect(byAdmin.status).toBe(400);
                expect(await byAdmin.text()).toContain(
                    "An admin's or the owner's 2FA comes off only in Space with their own password, or on the server with ./eigen reset-2fa",
                );
                expect((await removeAs(owner.sessionToken, owner.id)).status).toBe(400);
                expect(twoFactorState(owner.id)).toEqual({ enabled: true, secrets: 1 });
                expect(sent).not.toHaveBeenCalled();
            } finally {
                // The auth database is the whole suite's: the owner signs in without a code again afterwards.
                getAuthDrizzleDb()
                    .update(userSchema)
                    .set({ twoFactorEnabled: false })
                    .where(eq(userSchema.id, owner.id))
                    .run();
                getAuthDrizzleDb().delete(twoFactor).where(eq(twoFactor.userId, owner.id)).run();
            }
        });
    });

    test('a non-admin is refused', async () => {
        const ivy = await freshUser('Ivy');
        turnOnTwoFactor(ivy.id);
        const res = await removeAs(ctx.bob.user.sessionToken, ivy.id);
        expect(res.status).toBe(403);
        expect(twoFactorState(ivy.id)).toEqual({ enabled: true, secrets: 1 });
    });

    test('an unknown user is a 404', async () => {
        const res = await removeAs(admin.sessionToken, '00000000000000000000000000000000');
        expect(res.status).toBe(404);
    });
});

describe('the 2FA of each row on the users page', () => {
    test('is on, off, or sso for an account without a password', async () => {
        const ctx = await getTestContext();
        const on = await freshUser('Jo');
        turnOnTwoFactor(on.id);
        const off = await freshUser('Kim');
        const passwordless = await freshUser('Lea');
        getAuthDrizzleDb().delete(account).where(eq(account.userId, passwordless.id)).run();

        const rows = await assertJson<AdminUserRow[]>(
            await authedRequest(ctx.alice.user.sessionToken, '/settings/users'),
        );
        const twoFactorOf = (id: string) => rows.find((row) => row.id === id)?.twoFactor;
        expect(twoFactorOf(on.id)).toBe('on');
        expect(twoFactorOf(off.id)).toBe('off');
        expect(twoFactorOf(passwordless.id)).toBe('sso');
    });
});
