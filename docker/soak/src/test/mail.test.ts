import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Stack } from '../client';
import { ipOf, makeClient } from '../client';
import type { OpRow, Run, User, Window } from '../harness';
import { isTolerated, lines, readKnobs, sha256, tools } from '../harness';
import { makeMail } from '../mail';
import type { Found, Mailbox } from '../mail-beliefs';
import { compareMail, drafted, flagged, mailMarkerOf, moved, newMailbox, sent, unsureMarks } from '../mail-beliefs';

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
    expect(compareMail(b[1], [found('soak-u0-1', 'INBOX')], [])).toEqual([]);
    expect(compareMail(b[0], [found('soak-u0-1', 'Sent')], [])).toEqual([]);
});

test('moves, flags and deletes change what they name', () => {
    const b = boxes();
    sent(b, 0, [1], 'm1');
    sent(b, 0, [1], 'm2');
    moved(b[1], ['m1'], 'Archive');
    flagged(b[1], ['m1'], { flagged: true });
    flagged(b[1], ['m2'], { read: true });
    expect(compareMail(b[1], [found('m1', 'Archive', false, true), found('m2', 'INBOX', true, false)], [])).toEqual([]);
    moved(b[1], ['m1'], 'Trash');
    moved(b[1], ['m1'], 'gone');
    expect(compareMail(b[1], [found('m2', 'INBOX', true)], [])).toEqual([]);
});

test('compare names a missing marker, one in the wrong folder, in two folders, of wrong flags, unknown or not gone', () => {
    const b = boxes();
    for (const m of ['a', 'b', 'c', 'd', 'e']) sent(b, 0, [1], m);
    moved(b[1], ['e'], 'gone');
    const problems = compareMail(
        b[1],
        [
            found('b', 'Trash'),
            found('c', 'INBOX'),
            found('c', 'Archive'),
            found('d', 'INBOX', true),
            found('e', 'Trash'),
            found('zz', 'INBOX'),
        ],
        [],
    );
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
    expect(compareMail(b[0], [found('a', 'Sent', false, true)], [])).toEqual([]);
});

test('an uncertain marker may be in any one folder, but never in two', () => {
    const b = boxes();
    sent(b, 0, [1], 'a');
    sent(b, 0, [1], 'b');
    unsureMarks(b[1], ['a', 'b']);
    const problems = compareMail(b[1], [found('a', 'Drafts'), found('b', 'INBOX'), found('b', 'Trash')], []);
    expect(problems.map((p) => p.what)).toEqual(['uncertain', 'mail markers', 'uncertain']);
});

test('only an uncertain send or delete for good may leave a marker nowhere', () => {
    const b = boxes();
    sent(b, 0, [1], 'a');
    sent(b, 0, [1], 'b');
    unsureMarks(b[1], ['a']);
    unsureMarks(b[1], ['b'], true);
    const problems = compareMail(b[1], [], []);
    expect(problems.map((p) => p.what)).toEqual(['uncertain', 'mail markers', 'uncertain']);
});

test('a message an IMAP move raced with a flag change may sit in either folder, and in two only by name', () => {
    const b = boxes();
    for (const m of ['a', 'b', 'c']) sent(b, null, [1], m);
    raced(b[1], ['a', 'b']);
    const problems = compareMail(
        b[1],
        [
            found('a', 'Archive', false, true),
            found('b', 'INBOX'),
            found('b', 'Archive'),
            found('c', 'INBOX'),
            found('c', 'Archive'),
        ],
        [],
    );
    expect(problems.map((p) => [p.what, p.detail])).toEqual([
        ['uncertain', 'u1 mail a'],
        ['DOVECOT_TWO_FOLDERS', 'u1 b in two folders: INBOX, Archive'],
        ['uncertain', 'u1 mail b'],
        ['mail markers', 'u1 c in two folders: INBOX, Archive'],
    ]);
    expect(problems.filter(isTolerated).map((p) => p.what)).toEqual(['uncertain', 'DOVECOT_TWO_FOLDERS', 'uncertain']);
});

test('a raced message may sit in INBOX and Archive, the move it raced, but in no other two folders', () => {
    const b = boxes();
    for (const m of ['a', 'b']) sent(b, null, [1], m);
    raced(b[1], ['a', 'b']);
    const problems = compareMail(
        b[1],
        [found('a', 'Archive'), found('a', 'INBOX'), found('b', 'INBOX'), found('b', 'Trash')],
        [],
    );
    expect(problems.filter((p) => p.what !== 'uncertain').map((p) => [p.what, p.detail])).toEqual([
        ['DOVECOT_TWO_FOLDERS', 'u1 a in two folders: Archive, INBOX'],
        ['mail markers', 'u1 b in two folders: INBOX, Trash'],
    ]);
});

test('a raced message still has to be somewhere', () => {
    const b = boxes();
    sent(b, null, [1], 'a');
    raced(b[1], ['a']);
    expect(compareMail(b[1], [], []).map((p) => p.detail)).toEqual([
        'u1 mail a',
        'u1 a uncertain but not gone for good, missing',
    ]);
});

test('a copy whose hand-off from Postfix may have run into a kill may come twice, but only then', () => {
    const kill: Window = { kind: 'kill', start: 80_000, back: 85_000, end: 90_000 };
    const b = boxes();
    for (const m of ['a', 'b']) sent(b, 0, [1], m, kill.start - 1000);
    for (const m of ['c', 'd']) sent(b, 0, [1], m, kill.back + 1000);
    moved(b[1], ['a', 'c'], 'gone');
    const twice = [found('a', 'INBOX'), found('b', 'Trash'), found('b', 'INBOX'), found('c', 'INBOX')];
    const problems = compareMail(b[1], [...twice, found('d', 'INBOX'), found('d', 'INBOX')], [kill]);
    expect(problems.map((p) => [p.what, p.detail])).toEqual([
        ['REDELIVERED', 'u1 a believed deleted for good, in INBOX'],
        ['REDELIVERED', 'u1 b in two folders: Trash, INBOX'],
        ['mail markers', 'u1 c believed deleted for good, in INBOX'],
        ['mail markers', 'u1 d in two folders: INBOX, INBOX'],
    ]);
    expect(problems.filter(isTolerated).map((p) => p.what)).toEqual(['REDELIVERED', 'REDELIVERED']);
    const sender = compareMail(b[0], [found('a', 'Sent'), found('a', 'Sent')], [kill]);
    expect(sender.find((p) => p.detail.startsWith('u0 a '))?.what).toBe('mail markers');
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

type Seen = { method: string; path: string; body: string };

// Users u0 and up against a fake Eigen that answers `answer`, with the mail beliefs `boxes`; each user's random
// tools answer `rand`.
function mailRun(boxes: object[], rand: number, answer: (seen: Seen) => Response | Promise<Response>, imapsPort = 0) {
    const seen: Seen[] = [];
    const eigen = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch: async (request) => {
            const row = { method: request.method, path: new URL(request.url).pathname, body: await request.text() };
            seen.push(row);
            return answer(row);
        },
    });
    const dir = mkdtempSync(join(root, 'run-'));
    const saves = boxes.map((_, i) => `s${i}`);
    writeFileSync(join(dir, 'mail.json'), JSON.stringify({ counter: 1, boxes, canaries: [], saves }));
    const stack: Stack = {
        run: 'test',
        base: `http://127.0.0.1:${eigen.port}`,
        origin: 'http://localhost',
        api: '',
        minio: '',
        postfix: '',
        dovecot: '',
        imapsPort,
        adminEmail: '',
        adminPassword: '',
        s3: { endpoint: '', bucket: '', prefix: '', accessKeyId: '', secretAccessKey: '', region: '' },
    };
    const user = (i: number): User => ({
        ...makeClient({ dir, stack, name: `u${i}`, ip: ipOf(i), ratePerMin: 600 }),
        id: `u${i}`,
        email: `u${i}@eigen.test`,
        appPassword: 'pw',
        i,
        tools: tools(() => rand),
    });
    const users = boxes.map((_, i) => user(i));
    const run: Run = { dir, stack, knobs: readKnobs(), admin: users[0], outsider: users[0], users, windows: [] };
    const mail = makeMail(run);
    const op = async (name: string, by: number) => {
        await mail.ops.find((o) => o.name === name)?.run(users[by]);
        mail.save();
    };
    const saved = (): Mailbox[] => JSON.parse(readFileSync(join(dir, 'mail.json'), 'utf8')).boxes;
    const rows = (i: number) => lines<OpRow>(join(dir, `ops-w${i}.jsonl`));
    return { op, saved, rows, seen, stop: () => eigen.stop(true) };
}

// One INBOX message the user believes it appended with UID 7; `rand` decides whether Eigen flags it during the move.
async function imapMoveOnce(move: string | null, rand: number) {
    const dovecot = fakeDovecot(move);
    const box = {
        ...newMailbox(0),
        marks: { 'soak-u0-1': { folder: 'INBOX', read: false, flagged: false } },
        uids: { 'soak-u0-1': 7 },
    };
    const fake = mailRun(
        [box],
        rand,
        (s) =>
            s.path.endsWith('/mailbox/INBOX')
                ? Response.json({ emails: [{ id: 'e1', subject: '[soak] soak-u0-1' }] })
                : Response.json({ failed: [] }),
        dovecot.server.port,
    );
    await fake.op('imap-move', 0);
    fake.stop();
    dovecot.server.stop(true);
    const rows = fake.rows(0).filter((row) => row.op === 'imap-move');
    return { rows, mark: fake.saved()[0].marks['soak-u0-1'], dovecot };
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

test('Dovecot refusing a raced move for any reason but an expunge fails with its text', async () => {
    const quota = 'NO [OVERQUOTA] Quota exceeded.';
    const { rows, dovecot } = await imapMoveOnce(quota, 0);
    expect(rows.map((row) => [row.cls, row.detail])).toEqual([['FAIL_STATUS', `IMAP a3: ${quota}`]]);
    await dovecot.closed;
});

test('a connection Dovecot drops is no answer, a FAIL_NET', async () => {
    const { rows, dovecot } = await imapMoveOnce(null, 0.9);
    expect(rows.map((row) => [row.cls, row.detail])).toEqual([['FAIL_NET', 'no answer']]);
    await dovecot.closed;
});

test('a draft sits in Drafts, read and unflagged, and an unclear one may be missing', () => {
    const b = boxes();
    drafted(b[0], 'a');
    drafted(b[0], 'b');
    expect(b[0].marks.a).toEqual({ folder: 'Drafts', read: true, flagged: false });
    unsureMarks(b[0], ['b'], true);
    expect(compareMail(b[0], [found('a', 'Drafts', true)], []).map((p) => p.what)).toEqual(['uncertain']);
    expect(compareMail(b[0], [found('a', 'Drafts')], []).map((p) => p.detail)).toEqual([
        'u0 a in Drafts read false flagged false, believed read true flagged false',
        'u0 mail b',
    ]);
});

const drafts = (s: Seen) => {
    if (s.path.endsWith('/draft/attachment')) return Response.json({ tempId: 't1', filename: 'x', size: 1 });
    if (s.path.endsWith('/message/draft')) return Response.json({ id: JSON.parse(s.body).mail.id ?? 'd1' });
    return Response.json({ id: 'd1' });
};

test('a draft with an attachment is re-saved by its id, then sent once and never saved again', async () => {
    const fake = mailRun([newMailbox(0), newMailbox(1)], 0.1, drafts);
    await fake.op('draft', 0);
    const [marker] = Object.keys(fake.saved()[0].drafts);
    const draft = fake.saved()[0].drafts[marker];
    const sha = expect.stringMatching(/^[0-9a-f]{64}$/);
    expect(draft).toEqual({ id: 'd1', to: [1], attachment: { name: `${marker}.bin`, sha } });
    expect(fake.saved()[0].marks[marker]).toEqual({ folder: 'Drafts', read: true, flagged: false });
    expect(JSON.parse(fake.seen[1].body).tempAttachmentIds).toEqual(['t1']);
    await fake.op('redraft', 0);
    expect(JSON.parse(fake.seen[2].body).mail).toMatchObject({ id: 'd1', subject: `[soak] ${marker}` });
    await fake.op('send draft', 0);
    expect(fake.seen[3].path).toBe('/mail/u0/message/send');
    expect(JSON.parse(fake.seen[3].body).mail).toMatchObject({ id: 'd1', subject: `[soak] ${marker}` });
    const [sender, recipient] = fake.saved();
    expect(sender.drafts).toEqual({});
    expect(sender.marks[marker].folder).toBe('Sent');
    expect(recipient.marks[marker]).toEqual({
        folder: 'INBOX',
        read: false,
        flagged: false,
        sentAt: expect.any(Number),
    });
    expect(recipient.attachments[marker]).toEqual({ name: `${marker}.bin`, sha: draft.attachment?.sha ?? '' });
    await fake.op('redraft', 0);
    fake.stop();
    expect(fake.seen.slice(4).some((s) => s.body.includes('"d1"'))).toBe(false);
    expect(fake.rows(0).map((row) => [row.op, row.cls])).toEqual([
        ['draft attachment', 'ok'],
        ['draft', 'ok'],
        ['redraft', 'ok'],
        ['send draft', 'ok'],
        ['draft attachment', 'ok'],
        ['draft', 'ok'],
    ]);
});

test('a draft sent without a clear answer stays in Drafts or Sent, may be missing at the recipient, and is dropped', async () => {
    const fake = mailRun([newMailbox(0), newMailbox(1)], 0.9, (s) =>
        s.path.endsWith('/send') ? new Response('down', { status: 500 }) : drafts(s),
    );
    await fake.op('draft', 0);
    const [marker] = Object.keys(fake.saved()[0].drafts);
    await fake.op('send draft', 0);
    fake.stop();
    const [sender, recipient] = fake.saved();
    expect(sender.drafts).toEqual({});
    expect(sender.marks[marker]).toEqual({ folder: 'Sent', read: true, flagged: false, uncertain: true });
    expect(recipient.marks[marker]).toMatchObject({ uncertain: true, mayBeGone: true });
    expect(recipient.attachments).toEqual({});
});

const bytes = new Uint8Array([1, 2, 3, 4]);

// u1 believes soak-u0-1 in its INBOX with an attachment of `bytes`; the fake serves `served` for it and `back` for
// the copy saved to Drive.
async function readAttachment(served: Uint8Array<ArrayBuffer>, back: Uint8Array<ArrayBuffer>) {
    const box = {
        ...newMailbox(1),
        marks: { 'soak-u0-1': { folder: 'INBOX', read: false, flagged: false } },
        attachments: { 'soak-u0-1': { name: 'soak-u0-1.bin', sha: sha256(bytes) } },
    };
    const fake = mailRun([newMailbox(0), box], 0.1, (s) => {
        if (s.path.endsWith('/mailbox/INBOX'))
            return Response.json({ emails: [{ id: 'e1', subject: '[soak] soak-u0-1' }] });
        if (s.path.endsWith('/attachment/0/soak-u0-1.bin')) return new Response(served);
        if (s.path.endsWith('/save-to-drive')) return Response.json([{ id: 'f1' }]);
        return new Response(back);
    });
    await fake.op('attachment', 1);
    fake.stop();
    return { rows: fake.rows(1).map((row) => [row.op, row.cls]), seen: fake.seen };
}

test('the recipient reads an attachment by its hash, saves it to its mail-saves folder and reads the copy back', async () => {
    const { rows, seen } = await readAttachment(bytes, bytes);
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual([
        'GET /mail/u1/mailbox/INBOX',
        'GET /mail/u1/message/e1/attachment/0/soak-u0-1.bin',
        'POST /mail/u1/message/e1/attachments/save-to-drive',
        'GET /drive/u1/default/file/f1/download',
    ]);
    expect(JSON.parse(seen[2].body)).toEqual({
        indexes: [0],
        targetOwnerId: 'u1',
        targetMountId: 'default',
        targetParentId: 's1',
    });
    expect(rows).toEqual([
        ['list', 'ok'],
        ['attachment', 'ok'],
        ['save to drive', 'ok'],
        ['read saved', 'ok'],
    ]);
});

test('an attachment or its saved copy with other bytes fails', async () => {
    const other = new Uint8Array([9]);
    expect((await readAttachment(other, bytes)).rows).toContainEqual(['attachment', 'FAIL_OUTCOME']);
    expect((await readAttachment(bytes, other)).rows).toContainEqual(['read saved', 'FAIL_OUTCOME']);
});

test("a listing's span runs from before its request to its answer", async () => {
    const box = { ...newMailbox(0), marks: { 'soak-u0-1': { folder: 'INBOX', read: false, flagged: false } } };
    const fake = mailRun([box], 0, async (s) => {
        await Bun.sleep(30);
        return s.path.endsWith('/mailbox/INBOX')
            ? Response.json({ emails: [{ id: 'e1', subject: '[soak] soak-u0-1' }] })
            : Response.json({ failed: [] });
    });
    await fake.op('move', 0);
    fake.stop();
    expect(fake.rows(0).find((row) => row.op === 'list')?.ms).toBeGreaterThanOrEqual(30);
});

test('the flag change an IMAP move races has its span from before its request', async () => {
    const dovecot = fakeDovecot('OK Moved.');
    const box = {
        ...newMailbox(0),
        marks: { 'soak-u0-1': { folder: 'INBOX', read: false, flagged: false } },
        uids: { 'soak-u0-1': 7 },
    };
    const fake = mailRun(
        [box],
        0,
        async (s) => {
            if (s.path.endsWith('/mailbox/INBOX'))
                return Response.json({ emails: [{ id: 'e1', subject: '[soak] soak-u0-1' }] });
            await Bun.sleep(30);
            return Response.json({ failed: [] });
        },
        dovecot.server.port,
    );
    await fake.op('imap-move', 0);
    fake.stop();
    dovecot.server.stop(true);
    expect(fake.rows(0).find((row) => row.op === 'imap-move flag')?.ms).toBeGreaterThanOrEqual(30);
});
