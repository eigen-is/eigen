// Fills the empty server of the calls proof of concept through its own API: finishes the setup, makes three colleagues,
// and shares a document between two of them. start.sh runs it once, when the server asks to be set up.

const BASE = 'http://localhost:3010';
const PASSWORD = 'calls-poc-123';

type Row = { id: string };

async function call(path: string, method: string, body?: object, cookie = '') {
    const response = await fetch(`${BASE}/eigen${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Origin: BASE, cookie },
        body: body && JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    return response;
}

async function signIn(email: string): Promise<string> {
    const response = await call('/auth/sign-in/email', 'POST', { email, password: PASSWORD });
    return response.headers
        .getSetCookie()
        .map((cookie) => cookie.split(';')[0])
        .join('; ');
}

const log = await Bun.file('.calls-poc/logs/api.log').text();
const setupToken = [...log.matchAll(/Finish the setup at \S+#\w+=(\S+)/g)].at(-1)?.[1];
if (!setupToken) throw new Error('No setup link in .calls-poc/logs/api.log');

const setup = await call('/setup/complete', 'POST', {
    setupToken,
    orgName: 'Eigen calls',
    storageType: 'local-id',
    adminUsername: 'anna',
    adminPassword: PASSWORD,
    adminName: 'Anna de Vries',
});
const { user: anna }: { user: Row & { email: string } } = JSON.parse(await setup.text());
const cookie = await signIn(anna.email);

async function rowOf(path: string, method: string, body?: object): Promise<Row> {
    return JSON.parse(await (await call(path, method, body, cookie)).text());
}

const people = [
    { name: 'Tom Bakker', email: 'tom@eigen.localhost' },
    { name: 'Kim Jansen', email: 'kim@eigen.localhost' },
];
const [tom] = await Promise.all(
    people.map((person) => rowOf('/settings/users', 'POST', { ...person, password: PASSWORD, role: 'member' })),
);

const drive = `/drive/${anna.id}/default`;
const root = await rowOf(`${drive}/root`, 'GET');
const document = await rowOf(`${drive}/folder/${root.id}/create/doc`, 'POST', { fileName: 'Budget 2027' });
const share = { add: [{ id: tom?.id, read: true, write: true }] };
await call(`${drive}/path/${document.id}/acl`, 'PUT', share, cookie);

console.log(`Made anna@, tom@ and kim@eigen.localhost, password ${PASSWORD}`);
