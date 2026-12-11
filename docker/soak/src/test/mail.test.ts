import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Stack } from '../client';
import { ipOf, makeClient } from '../client';
import type { OpRow, Run, User } from '../lib';
import { isTolerated, lines, readKnobs, tools } from '../lib';
import { makeMail } from '../mail';
import type { Found, Mailbox } from '../mail-beliefs';
import { compareMail, flagged, mailMarkerOf, moved, newMailbox, sent, unsureMarks } from '../mail-beliefs';

// As an IMAP move racing a flag change in Eigen leaves them.
function raced(box: Mailbox, markers: readonly string[]): void {
    unsureMarks(box, markers);
    for (const marker of markers) box.marks[marker].raced = true;
}

function boxes(): Mailbox[] {
    return [newMailbox(0), newMailbox(1), newMailbox(2)];
}
const found = (marker: string, folder: string, read = false, flag = false): Found => ({
    marker,
    folder,
    read,
    flagged: flag,
});

test('a marker sits in the subject', () => {
    expect(mailMarkerOf('[soak] soak-u3-57')).toBe('soak-u3-57');
    expect(mailMarkerOf('Re: [soak] soak-u12-1')).toBe('soak-u12-1');
    expect(mailMarkerOf('[canary] cnry0a1b2c3d4e5f6a7b')).toBe('cnry0a1b2c3d4e5f6a7b');
    expect(mailMarkerOf('Welcome to Eigen')).toBeUndefined();
});

test('a send puts the marker in the sender Sent and in each recipient INBOX, unread', () => {
    const b = boxes();
    sent(b, 0, [1, 2], 'soak-u0-1');
    expect(b[0].marks['soak-u0-1']).toEqual({ folder: 'Sent', read: true, flagged: false });
    expect(b[1].marks['soak-u0-1']).toEqual({ folder: 'INBOX', read: false, flagged: false });
    expect(b[2].marks['soak-u0-1'].folder).toBe('INBOX');
    expect(compareMail(b[1], [found('soak-u0-1', 'INBOX')])).toEqual([]);
    expect(compareMail(b[0], [found('soak-u0-1', 'Sent')])).toEqual([]);
});

test('moves, flags and deletes change what they name', () => {
    const b = boxes();
    sent(b, 0, [1], 'm1');
    sent(b, 0, [1], 'm2');
    moved(b[1], ['m1'], 'Archive');
    flagged(b[1], ['m1'], { flagged: true });
    flagged(b[1], ['m2'], { read: true });
    expect(compareMail(b[1], [found('m1', 'Archive', false, true), found('m2', 'INBOX', true, false)])).toEqual([]);
    moved(b[1], ['m1'], 'Trash');
    moved(b[1], ['m1'], 'gone');
    expect(compareMail(b[1], [found('m2', 'INBOX', true)])).toEqual([]);
});

test('compare names a missing marker, one in the wrong folder, in two folders, of wrong flags, unknown or not gone', () => {
    const b = boxes();
    for (const m of ['a', 'b', 'c', 'd', 'e']) sent(b, 0, [1], m);
    moved(b[1], ['e'], 'gone');
    const problems = compareMail(b[1], [
        found('b', 'Trash'),
        found('c', 'INBOX'),
        found('c', 'Archive'),
        found('d', 'INBOX', true),
        found('e', 'Trash'),
        found('zz', 'INBOX'),
    ]);
    expect(problems.map((p) => [p.what, p.detail])).toEqual([
        ['mail markers', 'u1 a believed in INBOX, missing'],
        ['mail markers', 'u1 b in Trash, believed in INBOX'],
        ['mail markers', 'u1 c in two folders: INBOX, Archive'],
        ['mail markers', 'u1 d in INBOX read true flagged false, believed read false flagged false'],
        ['mail markers', 'u1 e believed deleted for good, in Trash'],
        ['mail markers', 'u1 zz in INBOX, never believed'],
    ]);
});

test('Sent is compared by presence alone', () => {
    const b = boxes();
    sent(b, 0, [1], 'a');
    expect(compareMail(b[0], [found('a', 'Sent', false, true)])).toEqual([]);
});

test('an uncertain marker may be in any one folder, but never in two', () => {
    const b = boxes();
    sent(b, 0, [1], 'a');
    sent(b, 0, [1], 'b');
    unsureMarks(b[1], ['a', 'b']);
    const problems = compareMail(b[1], [found('a', 'Drafts'), found('b', 'INBOX'), found('b', 'Trash')]);
    expect(problems.map((p) => p.what)).toEqual(['uncertain', 'mail markers', 'uncertain']);
});

test('only an uncertain send or delete for good may leave a marker nowhere', () => {
    const b = boxes();
    sent(b, 0, [1], 'a');
    sent(b, 0, [1], 'b');
    unsureMarks(b[1], ['a']);
    unsureMarks(b[1], ['b'], true);
    const problems = compareMail(b[1], []);
    expect(problems.map((p) => p.what)).toEqual(['uncertain', 'mail markers', 'uncertain']);
});

test('a message an IMAP move raced with a flag change may sit in either folder, and in two only by name', () => {
    const b = boxes();
    for (const m of ['a', 'b', 'c']) sent(b, null, [1], m);
    raced(b[1], ['a', 'b']);
    const problems = compareMail(b[1], [
        found('a', 'Archive', false, true),
        found('b', 'INBOX'),
        found('b', 'Archive'),
        found('c', 'INBOX'),
        found('c', 'Archive'),
    ]);
    expect(problems.map((p) => [p.what, p.detail])).toEqual([
        ['uncertain', 'u1 mail a'],
        ['DOVECOT_TWO_FOLDERS', 'u1 b in two folders: INBOX, Archive'],
        ['uncertain', 'u1 mail b'],
        ['mail markers', 'u1 c in two folders: INBOX, Archive'],
    ]);
    expect(problems.filter(isTolerated).map((p) => p.what)).toEqual(['uncertain', 'DOVECOT_TWO_FOLDERS', 'uncertain']);
});

test('a raced message still has to be somewhere', () => {
    const b = boxes();
    sent(b, null, [1], 'a');
    raced(b[1], ['a']);
    expect(compareMail(b[1], []).map((p) => p.detail)).toEqual([
        'u1 mail a',
        'u1 a uncertain but not gone for good, missing',
    ]);
});

// An imap-move against a fake Eigen and a fake Dovecot, whose certificate the client does not check.
const root = mkdtempSync(join(tmpdir(), 'soak-mail-test-'));
const cert = { key: join(root, 'key.pem'), cert: join(root, 'cert.pem') };
beforeAll(() => {
    const made = Bun.spawnSync([
        'openssl',
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
        '-keyout',
        cert.key,
        '-out',
        cert.cert,
    ]);
    expect(made.exitCode).toBe(0);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

// Answers every command OK but a UID MOVE, which gets `move`, or a closed connection when that is null.
function fakeDovecot(move: string | null) {
    const seen: string[] = [];
    const closed = Promise.withResolvers<void>();
    const server = Bun.listen({
        hostname: '127.0.0.1',
        port: 0,
        tls: { key: Bun.file(cert.key), cert: Bun.file(cert.cert) },
        socket: {
            open: (socket) => {
                socket.write('* OK Dovecot ready.\r\n');
            },
            data: (socket, chunk) => {
                for (const line of chunk
                    .toString()
                    .split('\r\n')
                    .filter((l) => l !== '')) {
                    const [tag, command, sub] = line.split(' ');
                    const name = command === 'UID' ? `UID ${sub}` : command;
                    seen.push(name);
                    if (name === 'UID MOVE' && move === null) socket.end();
                    else if (name === 'UID MOVE') socket.write(`${tag} ${move}\r\n`);
                    else if (name === 'LOGOUT') socket.end(`* BYE Logging out\r\n${tag} OK Logout completed.\r\n`);
                    else socket.write(`${tag} OK Done.\r\n`);
                }
            },
            close: () => closed.resolve(),
        },
    });
    return { server, seen, closed: closed.promise };
}

// One INBOX message the user believes it appended with UID 7; `rand` decides whether Eigen flags it during the move.
async function imapMoveOnce(move: string | null, rand: number) {
    const dovecot = fakeDovecot(move);
    const eigen = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch: (request) =>
            new URL(request.url).pathname.endsWith('/mailbox/INBOX')
                ? Response.json({ emails: [{ id: 'e1', subject: '[soak] soak-u0-1' }] })
                : Response.json({ failed: [] }),
    });
    const dir = mkdtempSync(join(root, 'run-'));
    const box = {
        user: 0,
        marks: { 'soak-u0-1': { folder: 'INBOX', read: false, flagged: false } },
        uids: { 'soak-u0-1': 7 },
    };
    writeFileSync(join(dir, 'mail.json'), JSON.stringify({ counter: 1, boxes: [box], canaries: [] }));
    const stack: Stack = {
        run: 'test',
        project: 'test',
        base: `http://127.0.0.1:${eigen.port}`,
        origin: 'http://localhost',
        api: '',
        minio: '',
        postfix: '',
        dovecot: '',
        imapsPort: dovecot.server.port,
        adminEmail: '',
        adminPassword: '',
        s3: { endpoint: '', bucket: '', prefix: '', accessKeyId: '', secretAccessKey: '', region: '' },
    };
    const client = (name: string) => ({
        ...makeClient({ dir, stack, name, ip: ipOf(0), ratePerMin: 600 }),
        id: name,
        email: `${name}@eigen.test`,
        password: 'pw',
    });
    const user: User = { ...client('u0'), i: 0, tools: tools(() => rand) };
    const run: Run = {
        dir,
        stack,
        knobs: readKnobs(),
        admin: client('admin'),
        outsider: client('outsider'),
        users: [user],
        windows: [],
    };
    const mail = makeMail(run);
    await mail.ops.find((op) => op.name === 'imap-move')?.run(user);
    mail.save();
    eigen.stop(true);
    dovecot.server.stop(true);
    const rows = lines<OpRow>(join(dir, 'ops-w0.jsonl')).filter((row) => row.op === 'imap-move');
    const saved: { boxes: Mailbox[] } = JSON.parse(readFileSync(join(dir, 'mail.json'), 'utf8'));
    return { rows, mark: saved.boxes[0].marks['soak-u0-1'], dovecot };
}

const EXPUNGED = 'NO [EXPUNGEISSUED] Some of the requested messages no longer exist.';

test('Dovecot refusing a move Eigen raced is the known race: counted with its text, the session closed', async () => {
    const { rows, mark, dovecot } = await imapMoveOnce(EXPUNGED, 0);
    expect(rows.map((row) => [row.cls, row.detail])).toEqual([['DOVECOT_RACE', `IMAP a3: ${EXPUNGED}`]]);
    expect(mark.uncertain).toBe(true);
    expect(dovecot.seen).toEqual(['LOGIN', 'SELECT', 'UID MOVE', 'LOGOUT']);
    await dovecot.closed;
});

test('Dovecot refusing a move nothing raced fails with its text, and the session still closes', async () => {
    const { rows, mark, dovecot } = await imapMoveOnce(EXPUNGED, 0.9);
    expect(rows.map((row) => [row.cls, row.detail])).toEqual([['FAIL_STATUS', `IMAP a3: ${EXPUNGED}`]]);
    expect(mark.uncertain).toBe(true);
    expect(dovecot.seen).toEqual(['LOGIN', 'SELECT', 'UID MOVE', 'LOGOUT']);
    await dovecot.closed;
});

test('a connection Dovecot drops is no answer, a FAIL_NET', async () => {
    const { rows, dovecot } = await imapMoveOnce(null, 0.9);
    expect(rows.map((row) => [row.cls, row.detail])).toEqual([['FAIL_NET', 'no answer']]);
    await dovecot.closed;
});
