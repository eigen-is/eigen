import { eq } from 'drizzle-orm';
import type { BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import { account, ssoProvider, user as userSchema } from '../../auth-schema';
import { app } from '../app';
import { auth, getAuthDrizzleDb } from '../lib/auth/auth';
import { assertJson } from './setup';
import { SSO_STUB_ORIGIN } from './test-env';

export type Profile = { sub: string; email: string; name?: string };

export function registerProvider(sessionToken: string, providerId: string, domain: string, issuer = SSO_STUB_ORIGIN) {
    return auth.api.registerSSOProvider({
        body: {
            providerId,
            issuer,
            domain,
            oidcConfig: {
                clientId: 'eigen',
                clientSecret: 'secret',
                skipDiscovery: true,
                authorizationEndpoint: `${issuer}/authorize`,
                tokenEndpoint: `${issuer}/token`,
                userInfoEndpoint: `${issuer}/userinfo`,
                jwksEndpoint: `${issuer}/jwks`,
            },
        },
        headers: new Headers({ cookie: `better-auth.session_token=${sessionToken}` }),
    });
}

// The DNS check asks public DNS, so a test writes the proof as the plugin writes it, in this process's database or
// in that of an API it spawned.
export function setDomainVerified(
    providerId: string,
    verified: boolean,
    db: Pick<BunSQLiteDatabase, 'update'> = getAuthDrizzleDb(),
): void {
    db.update(ssoProvider).set({ domainVerified: verified }).where(eq(ssoProvider.providerId, providerId)).run();
}

// A role list such as "admin,member" is no OrgRole, so it is written as raw SQL.
export function setOrgRole(userId: string, role: string): void {
    getAuthDrizzleDb().$client.run('UPDATE "member" SET "role" = ? WHERE "user_id" = ?', [role, userId]);
}

// Who each code belongs to. A test hands the callback a code, and the stub's token endpoint gives it back as the
// access token, beside an ID token for that person.
const profiles = new Map<string, Profile>();

// Every code a token endpoint was sent, with the endpoint's path, so a test sees where a code went.
export const codesSent: { at: string; code: string }[] = [];

// The stub signs its ID tokens as authentik and Keycloak do, with RS256 and a key it lists at its keys address.
const signingKey = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
);
const publicJwk = { ...(await crypto.subtle.exportKey('jwk', signingKey.publicKey)), kid: 'stub', alg: 'RS256' };

async function idTokenFor(profile: Profile): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const claims = { ...profile, iss: SSO_STUB_ORIGIN, aud: 'eigen', iat: now, exp: now + 300 };
    const signed = `${part({ alg: 'RS256', typ: 'JWT', kid: 'stub' })}.${part(claims)}`;
    const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signingKey.privateKey, Buffer.from(signed));
    return `${signed}.${Buffer.from(signature).toString('base64url')}`;
}

const addresses = {
    issuer: SSO_STUB_ORIGIN,
    authorization_endpoint: `${SSO_STUB_ORIGIN}/authorize`,
    token_endpoint: `${SSO_STUB_ORIGIN}/token`,
    jwks_uri: `${SSO_STUB_ORIGIN}/jwks`,
    userinfo_endpoint: `${SSO_STUB_ORIGIN}/userinfo`,
};

const WELL_KNOWN = '/.well-known/openid-configuration';

// The settings page by the issuer's path: the real one, and the odd ones an add must read.
const settingsPages: Record<string, object> = {
    '': addresses,
    '/slash': { ...addresses, issuer: `${SSO_STUB_ORIGIN}/slash/` },
    '/post': { ...addresses, token_endpoint_auth_methods_supported: ['client_secret_post'] },
    '/private': { ...addresses, jwks_uri: 'http://10.255.255.1/jwks' },
    '/incomplete': { ...addresses, jwks_uri: undefined },
    '/plain': { ...addresses, jwks_uri: 'http://login.example.com/jwks' },
    '/common': { ...addresses, issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0' },
};

// A login system as small as the plugin needs: its settings page, which lists its addresses, its keys, and a token and
// a userinfo endpoint. Under /moved the settings page is a redirect to the real one.
async function answerAsLoginSystem(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    const page = pathname.endsWith(WELL_KNOWN) && settingsPages[pathname.slice(0, -WELL_KNOWN.length)];
    if (page) return Response.json(page);
    if (pathname === `/moved${WELL_KNOWN}`) return Response.redirect(`${SSO_STUB_ORIGIN}${WELL_KNOWN}`, 302);
    if (pathname === '/jwks') return Response.json({ keys: [publicJwk] });
    const code = pathname.endsWith('/token') ? (new URLSearchParams(await request.text()).get('code') ?? '') : '';
    if (code) codesSent.push({ at: pathname, code });
    if (pathname === '/token') {
        const profile = profiles.get(code);
        if (!profile) return Response.json({ error: 'invalid_grant' }, { status: 400 });
        const idToken = await idTokenFor(profile);
        return Response.json({
            access_token: code,
            refresh_token: code,
            id_token: idToken,
            token_type: 'Bearer',
            expires_in: 3600,
        });
    }
    if (pathname === '/userinfo') {
        const profile = profiles.get(request.headers.get('authorization')?.replace('Bearer ', '') ?? '');
        return profile ? Response.json(profile) : new Response('unknown token', { status: 401 });
    }
    return new Response('not found', { status: 404 });
}

// Started in a file's beforeAll and stopped in its afterAll, on the port the test env lists as a private origin.
export function startLoginSystem(): ReturnType<typeof Bun.serve> {
    const port = Number(new URL(SSO_STUB_ORIGIN).port);
    return Bun.serve({ hostname: '127.0.0.1', port, fetch: answerAsLoginSystem });
}

// An app's login page, the one way back the sign-in start takes, as a dev checkout serves Space's.
export const LOGIN_PAGE = 'http://localhost:3004/space/login';

export function startSignIn(providerId: string): Promise<Response> {
    return app.handle(
        new Request('http://localhost/auth/sign-in/sso', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ providerId, callbackURL: LOGIN_PAGE, errorCallbackURL: LOGIN_PAGE }),
        }),
    );
}

export type SignInStart = { redirectUri: string; state: string; cookies: string };

// A sign-in as the browser holds it while the person is at the login system.
export async function beginSignIn(providerId: string): Promise<SignInStart> {
    const start = await startSignIn(providerId);
    const authorize = new URL((await assertJson<{ url: string }>(start)).url).searchParams;
    const cookies = start.headers.getSetCookie().map((cookie) => cookie.split(';')[0]);
    return {
        redirectUri: authorize.get('redirect_uri') ?? '',
        state: authorize.get('state') ?? '',
        cookies: cookies.join('; '),
    };
}

// The stub's code for the person, as its token endpoint will redeem it.
export function codeFor(profile: Profile): string {
    const code = crypto.randomUUID();
    profiles.set(code, profile);
    return code;
}

// The browser's way back from the login system to the redirect address, with the code.
export function returnWith(signIn: SignInStart, code: string): Promise<Response> {
    const callback = new URL(signIn.redirectUri);
    callback.searchParams.set('code', code);
    callback.searchParams.set('state', signIn.state);
    return app.handle(new Request(callback, { headers: { cookie: signIn.cookies } }));
}

// Signs in through the stub as the person, the way a browser does: start, then come back with a code.
export async function signInAs(providerId: string, profile: Profile): Promise<Response> {
    return returnWith(await beginSignIn(providerId), codeFor(profile));
}

// A refused sign-in is sent to the login page with the reason in the address.
export function refusal(res: Response): string | null {
    return new URL(res.headers.get('location') ?? '', 'http://localhost').searchParams.get('error');
}

export function loginsOf(userId: string) {
    return getAuthDrizzleDb().select().from(account).where(eq(account.userId, userId)).all();
}

export function mark(userId: string): void {
    getAuthDrizzleDb().update(userSchema).set({ emailVerified: true }).where(eq(userSchema.id, userId)).run();
}

// The column as Admin's Deactivate leaves it, past the route, for the checks at sign-in; null reactivates.
export function setDeactivatedAt(userId: string, at: Date | null): void {
    getAuthDrizzleDb().update(userSchema).set({ deactivatedAt: at }).where(eq(userSchema.id, userId)).run();
}
