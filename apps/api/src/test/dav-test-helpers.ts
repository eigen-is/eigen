import { auth } from '../lib/auth/auth';
import { getUserByEmail } from '../lib/user';
import { app } from './setup';
import { present } from './wait-test-helpers';

export const basicAuth = (email: string, password: string): string => `Basic ${btoa(`${email}:${password}`)}`;

const appPasswords = new Map<string, Promise<string>>();

async function makeAppPassword(email: string): Promise<string> {
    const { id } = present(await getUserByEmail(email), email);
    return (await auth.api.createApiKey({ body: { name: 'dav-test', userId: id } })).key;
}

// The Basic header of a test user's device, whose app password is made once per file.
export async function davAuth(email: string): Promise<string> {
    const made = appPasswords.get(email) ?? makeAppPassword(email);
    appPasswords.set(email, made);
    return basicAuth(email, await made);
}

// One authenticated DAV request through the real app — the shape every suite's own put/get/report wrapper sits on.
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
