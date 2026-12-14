import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from '../../cli/install';

// Dovecot's login helper, run as Dovecot runs it: the login and password on fd 3, and the program to start on a yes as
// its argument, which here prints the session it was handed. A curl of our own answers for the API.
const SCRIPT = join(ROOT, 'docker/dovecot/eigen-checkpassword');
const PERSON = 'a'.repeat(32);
const TEAM = 'B7'.repeat(16);
const scratch = mkdtempSync(join(tmpdir(), 'eigen-checkpassword-'));
const requestFile = join(scratch, 'request');

writeFileSync(
    join(scratch, 'curl'),
    `#!/bin/sh
while [ $# -gt 0 ]; do
    [ "$1" = -d ] && printf '%s' "$2" >"${requestFile}"
    shift
done
[ "$CURL_EXIT" = 0 ] || exit "$CURL_EXIT"
printf '%s\\n%s' "$ANSWER" "$STATUS"
`,
);
chmodSync(join(scratch, 'curl'), 0o755);

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

type Outcome = { exit: number; session: Record<string, string> };

async function signIn(answer: string | object, status = 200, curlExit = 0): Promise<Outcome> {
    const credentials = join(scratch, 'credentials');
    writeFileSync(credentials, 'Typed@Test.Eigen.is\0pass"word\0');
    const proc = Bun.spawn(['bash', '-c', 'exec bash "$0" env 3<"$1"', SCRIPT, credentials], {
        env: {
            PATH: `${scratch}:${process.env['PATH']}`,
            ANSWER: typeof answer === 'string' ? answer : JSON.stringify(answer),
            STATUS: String(status),
            CURL_EXIT: String(curlExit),
            TCPREMOTEIP: '198.51.100.70',
        },
        stdout: 'pipe',
        stderr: 'ignore',
    });
    const printed = await new Response(proc.stdout).text();
    const session = [...printed.matchAll(/^(USER|HOME|userdb_\w+)=(.*)$/gm)].map(([, name, value]) => [name, value]);
    return { exit: await proc.exited, session: Object.fromEntries(session) };
}

const sessionAt = (email: string, home: string) => ({
    exit: 0,
    session: {
        USER: email,
        HOME: `/data/${home}/eigen.mail`,
        userdb_uid: '1000',
        userdb_gid: '1000',
        userdb_home: `/data/${home}/eigen.mail`,
        userdb_mail: `maildir:/data/${home}/eigen.mail/Maildir`,
    },
});

describe("Dovecot's login helper", () => {
    test("opens a person's home as their stored address", async () => {
        const email = 'typed@test.eigen.is';
        const home = `home/${PERSON}`;
        expect(await signIn({ userId: PERSON, email, home })).toEqual(sessionAt(email, home));
        expect(JSON.parse(readFileSync(requestFile, 'utf8'))).toEqual({
            email: 'Typed@Test.Eigen.is',
            password: 'pass"word',
            ip: '198.51.100.70',
        });
    });

    test("opens a team's home as the team's address", async () => {
        const email = 'support@test.eigen.is';
        const home = `team/${TEAM}`;
        expect(await signIn({ email, home })).toEqual(sessionAt(email, home));
    });

    const email = 'a@test.eigen.is';
    const userId = PERSON;
    const broken: [string, string | object][] = [
        ['no home, as an older API answers', { userId, email }],
        ['no email', { userId, home: `home/${PERSON}` }],
        ['a home of another kind', { userId, email, home: `guest/${PERSON}` }],
        ['a home with no id', { userId, email, home: 'team/' }],
        ['a home that climbs out', { userId, email, home: `home/../team/${TEAM}` }],
        ['a home with a deeper path', { userId, email, home: `home/${PERSON}/mounts` }],
        ['an absolute home', { userId, email, home: `/home/${PERSON}` }],
        ['a home on two lines', { userId, email, home: `home/${PERSON}\nhome/${PERSON}` }],
        ['what is no JSON', '<html>'],
    ];
    for (const [name, answer] of broken) {
        test(`a yes with ${name} is temporary trouble, never an open door`, async () => {
            expect(await signIn(answer)).toEqual({ exit: 111, session: {} });
        });
    }

    test('a refusal exits 1, and an unwell or unreachable API 111', async () => {
        for (const status of [401, 403, 429]) expect((await signIn('Unauthorized', status)).exit).toBe(1);
        for (const status of [404, 500, 503]) expect((await signIn('', status)).exit).toBe(111);
        expect((await signIn('', 0, 7)).exit).toBe(111);
    });
});
