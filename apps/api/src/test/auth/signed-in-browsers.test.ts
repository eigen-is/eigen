// Space's Signed-in browsers page runs on better-auth's own session routes. A session of any age lists the account's
// sessions, which needs better-auth's freshAge at 0; the revocations were already open to any session, so their cases
// pin what the page relies on: a revoked session is out at its next request, since nothing caches it, and the
// trusted browsers and app passwords stay, which is why the page's note exists. The last case pins the two routes
// whose own age check freshAge 0 turns off: both stay closed.
import { beforeAll, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { session } from '../../../auth-schema';
import { app } from '../../app';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { verifyProtocolAuth } from '../../lib/auth/protocol-auth';
import type { TestUser } from '../setup';
import { assertJson, authedRequest, createTestUser, extractSessionToken, getTestContext, sessionIdOf } from '../setup';
import { loginsOf } from '../sso-test-helpers';
import type { Browser } from '../two-factor-test-helpers';
import { asksForCode, PASSWORD, setUpTotp, signedInBrowser, signInTrusted } from '../two-factor-test-helpers';

const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000;
const FIREFOX = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:133.0) Gecko/20100101 Firefox/133.0';

type Listed = { id: string; token: string; ipAddress: string | null; userAgent: string | null };

function address(local: string): string {
    return `${local}-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`;
}

// A password sign-in over HTTP, as a browser at that address sends it, so the session keeps both.
async function signInFrom(email: string, ip: string, userAgent: string): Promise<string> {
    const res = await app.handle(
        new Request('http://localhost/auth/sign-in/email', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Real-IP': ip, 'User-Agent': userAgent },
            body: JSON.stringify({ email, password: PASSWORD }),
        }),
    );
    expect(res.status).toBe(200);
    return extractSessionToken(res.headers);
}

// Signed in long ago, as a browser left open for days is.
async function age(token: string): Promise<void> {
    const id = await sessionIdOf(token);
    getAuthDrizzleDb()
        .update(session)
        .set({ createdAt: new Date(Date.now() - TWO_DAYS_MS) })
        .where(eq(session.id, id))
        .run();
}

function post(token: string, path: string, body: object): Promise<Response> {
    return authedRequest(token, path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

async function listSessions(token: string): Promise<Listed[]> {
    return assertJson<Listed[]>(await authedRequest(token, '/auth/list-sessions'));
}

// The token better-auth lists for the session behind a cookie, which is what a revocation takes.
async function listedToken(token: string, cookie: string): Promise<string> {
    const id = await sessionIdOf(cookie);
    const row = (await listSessions(token)).find((listed) => listed.id === id);
    if (!row) throw new Error('the session is not listed');
    return row.token;
}

// An Eigen route behind the auth macro, which reads the session on every request.
function settingsOf(user: TestUser, token: string): Promise<Response> {
    return authedRequest(token, `/space/${user.id}/settings`);
}

describe('Signed-in browsers', () => {
    beforeAll(async () => {
        await getTestContext();
    });

    test('a session signed in two days ago lists every session of the account, with its address and browser', async () => {
        const ada = await createTestUser(address('ada'), PASSWORD, 'Ada');
        const laptop = await signInFrom(ada.email, '203.0.113.7', FIREFOX);
        await age(ada.sessionToken);

        const listed = await listSessions(ada.sessionToken);
        const laptopId = await sessionIdOf(laptop);
        const stored = getAuthDrizzleDb().select().from(session).where(eq(session.userId, ada.id)).all();
        expect(stored.length).toBeGreaterThan(2);
        expect(listed.map((row) => row.id).sort()).toEqual(stored.map((row) => row.id).sort());
        expect(listed.find((row) => row.id === laptopId)).toMatchObject({
            ipAddress: '203.0.113.7',
            userAgent: FIREFOX,
        });
    });

    // Pins existing behaviour: better-auth has no cookie cache here, so the revoked session is out at once.
    test('signing out another session ends it at its next request and keeps this one', async () => {
        const ben = await createTestUser(address('ben'), PASSWORD, 'Ben');
        const phone = await signInFrom(ben.email, '198.51.100.4', FIREFOX);
        expect((await settingsOf(ben, phone)).status).toBe(200);

        const token = await listedToken(ben.sessionToken, phone);
        expect((await post(ben.sessionToken, '/auth/revoke-session', { token })).status).toBe(200);

        expect((await settingsOf(ben, phone)).status).toBe(401);
        expect((await settingsOf(ben, ben.sessionToken)).status).toBe(200);
    });

    // Pins existing behaviour: better-auth deletes a session by token only when it is the caller's own.
    test("another person's session token signs nobody out", async () => {
        const cat = await createTestUser(address('cat'), PASSWORD, 'Cat');
        const dan = await createTestUser(address('dan'), PASSWORD, 'Dan');

        const token = await listedToken(dan.sessionToken, dan.sessionToken);
        await post(cat.sessionToken, '/auth/revoke-session', { token });

        expect((await settingsOf(dan, dan.sessionToken)).status).toBe(200);
    });

    // The revocation pins existing behaviour: it has no age check of its own, and leaves app passwords and trust.
    // Reading the list back from the old session is the new part.
    test('signing out the others from an old session keeps this one, the app passwords and the trusted browsers', async () => {
        const eve = await createTestUser(address('eve'), PASSWORD, 'Eve');
        const appPassword = await auth.api.createApiKey({
            body: { name: 'phone' },
            headers: { cookie: `better-auth.session_token=${eve.sessionToken}` },
        });
        const tablet = await signInFrom(eve.email, '198.51.100.9', FIREFOX);
        // Turning 2FA on hands the desk a new session, which the browser keeps.
        const desk = signedInBrowser(eve);
        const secret = await setUpTotp(desk);
        const laptop: Browser = new Map();
        await signInTrusted(laptop, eve.email, secret);
        const own = desk.get('better-auth.session_token') ?? '';
        await age(own);

        expect((await post(own, '/auth/revoke-other-sessions', {})).status).toBe(200);

        expect((await settingsOf(eve, tablet)).status).toBe(401);
        expect((await listSessions(own)).map((row) => row.id)).toEqual([await sessionIdOf(own)]);
        expect((await verifyProtocolAuth(eve.email, appPassword.key, 'mail')).id).toBe(eve.id);
        expect(await asksForCode(laptop, eve.email)).toBe(false);
    });

    // Pins existing behaviour: both routes check the session's age themselves, which freshAge 0 turns off, so a
    // version of better-auth or a setting that opens either must fail here.
    test('an old session finds no unlink-account and no delete-user', async () => {
        const fay = await createTestUser(address('fay'), PASSWORD, 'Fay');
        await age(fay.sessionToken);

        const [password] = loginsOf(fay.id);
        const unlink = await post(fay.sessionToken, '/auth/unlink-account', { accountId: password.id });
        const deleted = await post(fay.sessionToken, '/auth/delete-user', {});

        expect([unlink.status, deleted.status]).toEqual([404, 404]);
        expect((await settingsOf(fay, fay.sessionToken)).status).toBe(200);
    });
});
