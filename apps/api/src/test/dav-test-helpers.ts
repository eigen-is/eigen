// The DAV requests the CalDAV and CardDAV suites send through the real app, such as a calendar REPORT or a vCard
// PUT. Each signs in by Basic auth with an app password of the test user's own, made once per file.

import { auth } from '../lib/auth/auth';
import { getUserByEmail } from '../lib/user';
import { app } from './setup';
import { present } from './wait-test-helpers';

export const basicAuth = (email: string, password: string): string => `Basic ${btoa(`${email}:${password}`)}`;

const appPasswords = new Map<string, Promise<string>>();

async function makeAppPassword(email: string): Promise<string> {
    const { id } = present(await getUserByEmail(email), `the user ${email}`);
    return (await auth.api.createApiKey({ body: { name: 'dav-test', userId: id } })).key;
}

// The Basic header of a test user's device, whose app password is made once per file.
export async function davAuth(email: string): Promise<string> {
    const made = appPasswords.get(email) ?? makeAppPassword(email);
    appPasswords.set(email, made);
    return basicAuth(email, await made);
}

export async function davRequest(
    method: string,
    path: string,
    opts: { email: string; headers?: Record<string, string>; body?: BodyInit },
): Promise<Response> {
    return app.handle(
        new Request(`http://localhost${path}`, {
            method,
            headers: { Authorization: await davAuth(opts.email), ...opts.headers },
            body: opts.body,
        }),
    );
}
