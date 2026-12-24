import { afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync } from 'node:fs';
import { basename, join } from 'node:path';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { TeamAddress } from '@workspace/lib/types/settings';
import { getPublicConfig } from '../../lib/config/server-config';
import { LocalFilesystem } from '../../lib/core';
import { openZip } from '../../lib/core/zip';
import type { Home } from '../../lib/home';
import { getHome } from '../../lib/home';
import { evictHome } from '../../lib/home/get-home';
import { zipFolderPaths } from '../../lib/mail/mail-export';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import { STALL_BOUND_MS, settlesWithin } from '../fault-storage-helpers';
import { boxDir, mailboxRows, makeEml, seedMaildirFile, seedMaildirFolder } from '../mail-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    addMember,
    app,
    authedRequest,
    call,
    createTeam,
    freshAddress,
    freshUser,
    getTestContext,
    listenOnPort,
    removeMember,
    stopListening,
} from '../setup';
import { eventually, present } from '../wait-test-helpers';

const STANDARD_DIRS = ['', '.Sent', '.Drafts', '.Trash', '.Junk', '.Archive'];

const pathsOf = (dirs: readonly string[]) => {
    const pathOf = zipFolderPaths();
    return Object.fromEntries(dirs.map((dir) => [dir, pathOf(dir)]));
};

describe('folder names in the zip', () => {
    test('the standard six take the labels Eigen shows', () => {
        expect(pathsOf(STANDARD_DIRS)).toEqual({
            '': 'Inbox',
            '.Sent': 'Sent',
            '.Drafts': 'Drafts',
            '.Trash': 'Trash',
            '.Junk': 'Spam',
            '.Archive': 'Archive',
        });
    });

    test('a dot in a folder name nests, also below a parent that is not on disk', () => {
        expect(pathsOf(['', '.Clients.Acme', '.Junk.Old'])).toEqual({
            '': 'Inbox',
            '.Clients.Acme': 'Clients/Acme',
            '.Junk.Old': 'Spam/Old',
        });
    });

    test('a name in modified UTF-7 is decoded', () => {
        expect(pathsOf(['.&AMQ-rger'])).toEqual({ '.&AMQ-rger': 'Ärger' });
    });

    test('a folder below INBOX goes into the Inbox, and a bare INBOX folder beside it', () => {
        expect(pathsOf(['', '.INBOX', '.INBOX.Sub'])).toEqual({
            '': 'Inbox',
            '.INBOX': 'Inbox (2)',
            '.INBOX.Sub': 'Inbox/Sub',
        });
    });

    test('a custom Inbox or Spam is numbered beside the standard one', () => {
        expect(pathsOf([...STANDARD_DIRS, '.Inbox', '.Spam'])).toMatchObject({
            '.Inbox': 'Inbox (2)',
            '.Spam': 'Spam (2)',
        });
    });

    test('names that differ only in case are numbered, and a child follows its renamed parent', () => {
        expect(pathsOf([...STANDARD_DIRS, '.archive', '.archive.Old'])).toMatchObject({
            '.Archive': 'Archive',
            '.archive': 'Archive (2)',
            '.archive.Old': 'Archive (2)/Old',
        });
    });

    test('names that fold alike on a Mac or in another normal form are numbered', () => {
        expect(pathsOf(['.Stra&AN8-e', '.STRASSE'])).toEqual({ '.Stra&AN8-e': 'Straße', '.STRASSE': 'Straße (2)' });
        expect(pathsOf(['.&AMQ-', '.A&Awg-'])).toEqual({ '.&AMQ-': 'Ä', '.A&Awg-': 'Ä (2)' });
    });

    test.each([
        ['.A..B', 'A/_/B'],
        ['.a&AC8-b\\c', 'a_b_c'],
        ['.&AC4ALg-', '_'],
        ['.Re: a*b?c"d<e>f|g', 'Re_ a_b_c_d_e_f_g'],
        ['.a&AAk-b\x7f', 'a_b_'],
        ['.a &AC4- ', 'a'],
    ])('%p is made safe as %p', (dir, path) => {
        expect(pathsOf([dir])).toEqual({ [dir]: path });
    });

    // Modified UTF-7 writes three of these characters in 8 bytes, and the zip's UTF-8 in 9.
    test('two names that no text holds, so UTF-8 writes them alike, are numbered', () => {
        expect(Object.values(pathsOf(['.&2AA-', '.&2AE-']))).toEqual(['\uFFFD', '\uFFFD (2)']);
    });

    test('a name that grows past what a disk takes when it is decoded is cut', () => {
        const path = zipFolderPaths()(`.&${'Ti1OLU4t'.repeat(30)}-`);
        expect(path).toMatch(/^(中中中|.)+$/u);
        expect(Buffer.byteLength(path)).toBeLessThanOrEqual(255);
    });
});

let ctx: TestContext;

beforeAll(async () => {
    ctx = await getTestContext();
});

afterEach(() => mock.restore());

// A person whose mailbox is open, so its Maildir and standard folders are on disk, and nothing watches them.
async function mailUser(name: string): Promise<TestUser> {
    const user = await freshUser(name);
    await getHome(user.id);
    return user;
}

function download(user: TestUser, ownerId = user.id): Promise<Response> {
    return authedRequest(user.sessionToken, `/mail/${ownerId}/export`);
}

async function zipOf(res: Response) {
    expect(res.status).toBe(200);
    const bytes = await res.bytes();
    return { zip: openZip(bytes), bytes };
}

async function namesOf(user: TestUser): Promise<string[]> {
    return (await zipOf(await download(user))).zip.names().toSorted();
}

// A message no parse takes: more parts than the parser allows, so it never gets a row in the index.
function unparsable(): string {
    const parts = Array.from({ length: 1001 }, () => '--b\r\n\r\nx\r\n').join('');
    return `Subject: Broken\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n${parts}--b--\r\n`;
}

// The DOS date and time of each entry in the central directory, as the UTC date they stand for.
function zipDates(zip: Buffer): Map<string, Date> {
    const dates = new Map<string, Date>();
    for (let at = zip.readUInt32LE(zip.length - 22 + 16); zip.readUInt32LE(at) === 0x02014b50; ) {
        const nameEnd = at + 46 + zip.readUInt16LE(at + 28);
        const [time, day] = [zip.readUInt16LE(at + 12), zip.readUInt16LE(at + 14)];
        const date = Date.UTC(
            (day >> 9) + 1980,
            ((day >> 5) & 15) - 1,
            day & 31,
            time >> 11,
            (time >> 5) & 63,
            (time & 31) * 2,
        );
        dates.set(zip.toString('utf8', at + 46, nameEnd), new Date(date));
        at = nameEnd + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    }
    return dates;
}

async function setAddress(teamId: string, address: string, mailbox: boolean): Promise<void> {
    const body: TeamAddress = { address, mailbox, internalOnly: false };
    expect((await call(ctx.alice.user, 'PUT', `/team/${teamOwnerId(teamId)}/address`, body)).status).toBe(200);
}

// A team with a mailbox of its own and `member` in it.
async function teamMailbox(member: TestUser): Promise<{ teamId: string; ownerId: string; address: string }> {
    const orgId = getPublicConfig().orgId;
    const teamId = await createTeam(ctx, orgId, `Export ${crypto.randomUUID().slice(0, 8)}`);
    await addMember(ctx, teamId, member.id);
    const address = freshAddress('export');
    await setAddress(teamId, address, true);
    return { teamId, ownerId: teamOwnerId(teamId), address };
}

async function deliver(to: string, eml: string): Promise<string> {
    const res = await app.handle(new Request(`http://localhost/mail/deliver/${to}`, { method: 'POST', body: eml }));
    expect(res.status).toBe(200);
    return res.text();
}

describe('what goes in', () => {
    test('a fresh mailbox holds its six folders and the welcome mail', async () => {
        const names = await namesOf(await mailUser('Fresh'));
        const folders = names.filter((name) => name.endsWith('/'));
        expect(folders).toEqual(['Archive/', 'Drafts/', 'Inbox/', 'Sent/', 'Spam/', 'Trash/']);
        expect(names.filter((name) => !name.endsWith('/'))).toEqual([expect.stringMatching(/^Inbox\/.+\.eml$/)]);
    });

    test('a message in each standard folder goes in under its label, byte for byte', async () => {
        const user = await mailUser('Standard');
        const labels = {
            INBOX: 'Inbox',
            Sent: 'Sent',
            Drafts: 'Drafts',
            Trash: 'Trash',
            Junk: 'Spam',
            Archive: 'Archive',
        };
        const files = Object.entries(labels).map(([mailbox, label]) => ({
            name: `${label}/${mailbox}.1.eml`,
            path: seedMaildirFile(user.id, mailbox, `${mailbox}.1`, makeEml(`In ${mailbox}`, { body: 'Grüße\r\n' })),
        }));
        const { zip } = await zipOf(await download(user));
        for (const { name, path } of files) expect(zip.read(name)).toEqual(new Uint8Array(readFileSync(path)));
    });

    test('custom, nested and UTF-7 folders go in, and so does one Eigen refuses to list', async () => {
        const user = await mailUser('Custom');
        for (const mailbox of ['Projects', 'Clients.Acme', '&AMQ-rger', ' lead']) {
            seedMaildirFolder(user.id, mailbox);
            seedMaildirFile(user.id, mailbox, 'm.1', makeEml(mailbox));
        }
        mkdirSync(join(boxDir(user.id, 'Projects'), 'cur', 'not-a-message'));
        const listed = await authedRequest(user.sessionToken, `/mail/${user.id}/mailboxes`).then((res) => res.json());
        expect(JSON.stringify(listed)).not.toContain(' lead');
        expect(await namesOf(user)).toEqual(
            expect.arrayContaining([
                'Projects/',
                'Projects/m.1.eml',
                'Clients/Acme/',
                'Clients/Acme/m.1.eml',
                'Ärger/',
                'Ärger/m.1.eml',
                ' lead/',
                ' lead/m.1.eml',
            ]),
        );
    });

    test('a message that does not parse, and so has no row, goes in', async () => {
        const user = await mailUser('Broken');
        seedMaildirFolder(user.id, 'Broken');
        seedMaildirFile(user.id, 'Broken', 'good.1', makeEml('Good'));
        seedMaildirFile(user.id, 'Broken', 'bad.1', unparsable());
        const rows = await eventually(async () => {
            const page = await mailboxRows(await authedRequest(user.sessionToken, `/mail/${user.id}/mailbox/Broken`));
            return page.length > 0 ? page : undefined;
        }, 'the good message indexed');
        expect(rows.map((row) => row.id)).toEqual(['good.1']);
        expect(await namesOf(user)).toEqual(expect.arrayContaining(['Broken/good.1.eml', 'Broken/bad.1.eml']));
    });

    test('a message in new/ goes in once and stays in new/', async () => {
        const user = await mailUser('Unread');
        seedMaildirFolder(user.id, 'Later');
        const file = seedMaildirFile(user.id, 'Later', 'new.1', makeEml('Unread'), { dir: 'new' });
        const names = await namesOf(user);
        expect(names.filter((name) => name.startsWith('Later/'))).toEqual(['Later/', 'Later/new.1.eml']);
        expect(existsSync(file)).toBe(true);
    });

    test('a message moved from new/ to cur/ before it is read goes in once', async () => {
        const user = await mailUser('Moved');
        const file = seedMaildirFile(user.id, 'INBOX', 'moved.1', makeEml('Moved'), { dir: 'new' });
        const stat = LocalFilesystem.prototype.stat;
        let moved = false;
        spyOn(LocalFilesystem.prototype, 'stat').mockImplementation(function (this: LocalFilesystem, path: string) {
            if (!moved && path.endsWith(join('new', basename(file)))) {
                renameSync(file, join(boxDir(user.id, 'INBOX'), 'cur', `${basename(file)}:2,`));
                moved = true;
            }
            return stat.call(this, path);
        });
        const names = await namesOf(user);
        expect(moved).toBe(true);
        expect(names.filter((name) => name.includes('moved.1'))).toEqual(['Inbox/moved.1.eml']);
    });

    test('a message in new/ and cur/ at once, as while Dovecot moves it, goes in once', async () => {
        const user = await mailUser('Linked');
        const file = seedMaildirFile(user.id, 'INBOX', 'linked.1', makeEml('Linked'), { dir: 'new' });
        linkSync(file, join(boxDir(user.id, 'INBOX'), 'cur', `${basename(file)}:2,`));
        const names = await namesOf(user);
        expect(names.filter((name) => name.includes('linked.1'))).toEqual(['Inbox/linked.1.eml']);
    });

    test('a message renamed by a flag change before it is read goes in once, in a folder Eigen refuses too', async () => {
        const user = await mailUser('Flagged');
        seedMaildirFolder(user.id, ' lead');
        const file = seedMaildirFile(user.id, ' lead', 'flag.1', makeEml('Flagged'));
        const stat = LocalFilesystem.prototype.stat;
        let renamed = false;
        spyOn(LocalFilesystem.prototype, 'stat').mockImplementation(function (this: LocalFilesystem, path: string) {
            if (!renamed && path.endsWith(basename(file))) {
                renameSync(file, `${file}F`);
                renamed = true;
            }
            return stat.call(this, path);
        });
        const names = await namesOf(user);
        expect(renamed).toBe(true);
        expect(names.filter((name) => name.startsWith(' lead/'))).toEqual([' lead/', ' lead/flag.1.eml']);
    });

    test('a folder deleted after the listing is left out, and the rest goes in', async () => {
        const user = await mailUser('Deleted');
        seedMaildirFolder(user.id, 'Gone');
        seedMaildirFile(user.id, 'Gone', 'gone.1', makeEml('Gone'));
        const stat = LocalFilesystem.prototype.stat;
        let deleted = false;
        spyOn(LocalFilesystem.prototype, 'stat').mockImplementation(function (this: LocalFilesystem, path: string) {
            if (!deleted && path.endsWith('.Gone')) {
                rmSync(boxDir(user.id, 'Gone'), { recursive: true });
                deleted = true;
            }
            return stat.call(this, path);
        });
        const names = await namesOf(user);
        expect(deleted).toBe(true);
        expect(names.filter((name) => name.startsWith('Gone'))).toEqual([]);
        expect(names).toContain('Archive/');
    });

    test('a message renamed between its check and its read goes in once', async () => {
        const user = await mailUser('Late');
        const path = seedMaildirFile(user.id, 'Sent', 'late.1', makeEml('Late'));
        const file = LocalFilesystem.prototype.file;
        let renamed = false;
        spyOn(LocalFilesystem.prototype, 'file').mockImplementation(function (this: LocalFilesystem, name: string) {
            if (!renamed && name.endsWith(basename(path))) {
                renameSync(path, `${path}F`);
                renamed = true;
            }
            return file.call(this, name);
        });
        const names = await namesOf(user);
        expect(renamed).toBe(true);
        expect(names.filter((name) => name.includes('late.1'))).toEqual(['Sent/late.1.eml']);
    });

    test('a folder renamed while it is read goes in under its new name too, so no message is missing', async () => {
        const user = await mailUser('Renamed');
        seedMaildirFolder(user.id, 'Old');
        for (let i = 0; i < 4; i++) seedMaildirFile(user.id, 'Old', `kept.${i}`, makeEml('Kept'));
        onFirstMessage(['kept.0', 'kept.1', 'kept.2', 'kept.3'], async () => {
            if (existsSync(boxDir(user.id, 'Old'))) renameSync(boxDir(user.id, 'Old'), boxDir(user.id, 'New'));
        });
        const names = await namesOf(user);
        expect(names.filter((name) => name.startsWith('New/'))).toEqual([
            'New/',
            ...[0, 1, 2, 3].map((i) => `New/kept.${i}.eml`),
        ]);
    });

    test('a message moved into a folder already read goes in', async () => {
        const user = await mailUser('Mover');
        seedMaildirFolder(user.id, 'Later');
        const file = seedMaildirFile(user.id, 'Later', 'move.1', makeEml('Moved'));
        onFirstMessage(['move.1'], async () => {
            if (existsSync(file)) renameSync(file, join(boxDir(user.id, 'INBOX'), 'cur', basename(file)));
        });
        expect((await namesOf(user)).filter((name) => name.includes('move.1'))).toEqual(['Inbox/move.1.eml']);
    });

    test('a copy Dovecot made as a hard link, so one inode under two ids, goes in twice', async () => {
        const user = await mailUser('Linked');
        const eml = makeEml('Linked');
        const original = seedMaildirFile(user.id, 'Sent', 'linked.1', eml, { flags: 'S' });
        linkSync(original, join(boxDir(user.id, 'Sent'), 'cur', `linked.2,S=${Buffer.byteLength(eml)}:2,S`));
        const names = await namesOf(user);
        expect(names.filter((name) => name.startsWith('Sent/linked.'))).toEqual([
            'Sent/linked.1.eml',
            'Sent/linked.2.eml',
        ]);
    });

    test('each entry is dated by its file or folder, in UTC', async () => {
        const user = await mailUser('Dated');
        const [received, changed] = [new Date('2025-03-04T05:06:08Z'), new Date('2024-11-12T13:14:16Z')];
        utimesSync(seedMaildirFile(user.id, 'Archive', 'dated.1', makeEml('Dated')), received, received);
        utimesSync(boxDir(user.id, 'Archive'), changed, changed);
        const dates = zipDates(Buffer.from((await zipOf(await download(user))).bytes));
        expect(dates.get('Archive/dated.1.eml')).toEqual(received);
        expect(dates.get('Archive/')).toEqual(changed);
    });

    test('the answer is a zip named after the address, which no cache keeps', async () => {
        const user = await mailUser('Answer');
        const res = await download(user);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('application/zip');
        expect(res.headers.get('content-disposition')).toContain(`${user.email}.zip`);
        expect(res.headers.get('cache-control')).toBe('private, no-store');
        await res.body?.cancel();
    });

    test("a member gets the team mailbox's zip, named after the team's address", async () => {
        const member = await mailUser('Member');
        const { ownerId, address } = await teamMailbox(member);
        const id = await deliver(address, makeEml('For the team'));
        const res = await download(member, ownerId);
        expect(res.headers.get('content-disposition')).toContain(`${address}.zip`);
        expect((await zipOf(res)).zip.names()).toContain(`Inbox/${id}.eml`);
    });
});

// The downloads that hold the home: the holders that asked to hear of its close.
function countDownloads(home: Home): { open: number; taken: number } {
    const count = { open: 0, taken: 0 };
    const hold = home.hold.bind(home);
    spyOn(home, 'hold').mockImplementation((onClosing) => {
        const release = hold(onClosing);
        if (!onClosing) return release;
        count.open++;
        count.taken++;
        let released = false;
        return () => {
            if (!released) count.open--;
            released = true;
            release();
        };
    });
    return count;
}

// Runs `act` when the walk opens the first of these messages, and records every message file it reads.
function onFirstMessage(ids: readonly string[], act: () => Promise<unknown>): { read: string[] } {
    const isMessage = (path: string) => ids.some((id) => basename(path).startsWith(`${id},`));
    const stat = LocalFilesystem.prototype.stat;
    const file = LocalFilesystem.prototype.file;
    const seen = { read: [] as string[] };
    spyOn(LocalFilesystem.prototype, 'stat').mockImplementation(async function (this: LocalFilesystem, path: string) {
        if (isMessage(path) && seen.read.length === 0) await act();
        return stat.call(this, path);
    });
    spyOn(LocalFilesystem.prototype, 'file').mockImplementation(function (this: LocalFilesystem, path: string) {
        if (isMessage(path)) seen.read.push(basename(path));
        return file.call(this, path);
    });
    return seen;
}

// Reads the whole body, keeping what was sent before it failed.
async function readUntilFailed(res: Response): Promise<{ sent: string; error: Error }> {
    const body = present(res.body, 'a body').getReader();
    let sent = '';
    const readAll = async () => {
        for (let next = await body.read(); !next.done; next = await body.read()) {
            sent += Buffer.from(next.value).toString('latin1');
        }
    };
    const error = await rejectionOf(readAll());
    return { sent, error };
}

const BODIES = ['first body', 'second body', 'third body'];

describe('a download and its access', () => {
    const signOut = async ({ sessionToken }: TestUser) => {
        expect((await authedRequest(sessionToken, '/auth/sign-out', { method: 'POST' })).status).toBe(200);
    };
    const deleteAccount = ({ id }: TestUser) => deleteUserCompletely(id);

    // A deleted account's own Home closes with it, so its download ends there; a team's Home stays open.
    test.each([
        ['a sign-out', 'their own mailbox', signOut],
        ['a deleted account', 'a team mailbox', deleteAccount],
    ] as const)('%s ends the download of %s before the next message is sent', async (_, where, end) => {
        const user = await mailUser('Session');
        let ownerId = user.id;
        const ids: string[] = [];
        if (where === 'a team mailbox') {
            const team = await teamMailbox(user);
            ownerId = team.ownerId;
            for (const body of BODIES) ids.push(await deliver(team.address, makeEml('Team', { body })));
        } else {
            for (const [i, body] of BODIES.entries()) {
                ids.push(`three.${i}`);
                seedMaildirFile(user.id, 'Archive', `three.${i}`, makeEml('Three', { body }));
            }
        }
        const seen = onFirstMessage(ids, () => end(user));
        const { sent, error } = await readUntilFailed(await download(user, ownerId));
        expect(error).toMatchObject({ status: 401 });
        expect(seen.read).toHaveLength(1);
        expect(BODIES.filter((body) => sent.includes(body))).toEqual([]);
    });

    test('a member removed from the team gets no later message', async () => {
        const member = await mailUser('Leaver');
        const { teamId, ownerId, address } = await teamMailbox(member);
        const ids = [];
        for (const body of BODIES) ids.push(await deliver(address, makeEml('Team', { body })));
        const remove = () => removeMember(ctx, teamId, member.id);
        const seen = onFirstMessage(ids, remove);
        const { sent, error } = await readUntilFailed(await download(member, ownerId));
        expect(error).toMatchObject({ status: 403, message: 'Not a member of this team' });
        expect(seen.read).toHaveLength(1);
        expect(BODIES.filter((body) => sent.includes(body))).toEqual([]);
    });

    test('a team switched to copies ends the download', async () => {
        const member = await mailUser('Copies');
        const { teamId, ownerId, address } = await teamMailbox(member);
        const ids = [];
        for (const body of BODIES) ids.push(await deliver(address, makeEml('Team', { body })));
        onFirstMessage(ids, () => setAddress(teamId, address, false));
        const { error } = await readUntilFailed(await download(member, ownerId));
        expect(error).toMatchObject({ message: 'The mailbox closed during a download' });
    });
});

describe('a download and the Home it holds', () => {
    let user: TestUser;
    let downloads: { open: number; taken: number };

    beforeAll(async () => {
        user = await mailUser('Hold');
        // Past what a stream and a socket hold between them, so a download nobody reads can't finish.
        const big = makeEml('Big', { body: 'x'.repeat(4 * 1024 * 1024) });
        for (let i = 0; i < 6; i++) seedMaildirFile(user.id, 'Archive', `big.${i}`, big);
    });

    beforeEach(async () => {
        downloads = countDownloads(await getHome(user.id));
    });

    test('a download read to its end comes whole and lets go', async () => {
        const { zip } = await zipOf(await download(user));
        expect(zip.names()).toContain('Archive/big.5.eml');
        expect(downloads).toEqual({ open: 0, taken: 1 });
    });

    test.each([0, 3])('a cancel after %i reads lets go', async (reads) => {
        const body = present((await download(user)).body, 'a body').getReader();
        for (let i = 0; i < reads; i++) await body.read();
        expect(downloads.open).toBe(1);
        await body.cancel();
        expect(downloads.open).toBe(0);
    });

    test('a HEAD reads no message and holds nothing', async () => {
        const seen = onFirstMessage(['big.0', 'big.5'], async () => {});
        try {
            // Only Bun's server, so a real socket, leaves out the body.
            const res = await fetch(`http://localhost:${listenOnPort()}/mail/${user.id}/export`, {
                method: 'HEAD',
                headers: { cookie: `better-auth.session_token=${user.sessionToken}` },
            });
            expect(res.status).toBe(200);
            expect(res.headers.get('content-type')).toBe('application/zip');
            expect(downloads.taken).toBe(1);
            await eventually(() => downloads.open === 0, 'the download to let go');
            expect(seen.read).toEqual([]);
        } finally {
            await stopListening();
        }
    });

    test('a close of the Home ends the paused download at once', async () => {
        const body = present((await download(user)).body, 'a body').getReader();
        await body.read();
        expect(downloads.open).toBe(1);
        expect(await settlesWithin([evictHome(user.id)], 10 * STALL_BOUND_MS)).toBe(true);
        expect(downloads.open).toBe(0);
        expect(await rejectionOf(body.read())).toMatchObject({ message: 'The mailbox closed during a download' });
    });

    test('a read that fails ends the download, and the zip never looks whole', async () => {
        const stat = LocalFilesystem.prototype.stat;
        spyOn(LocalFilesystem.prototype, 'stat').mockImplementation(function (this: LocalFilesystem, path: string) {
            if (basename(path).startsWith('big.2,')) {
                return Promise.reject(Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }));
            }
            return stat.call(this, path);
        });
        const { sent, error } = await readUntilFailed(await download(user));
        expect(error.message).toContain('EIO');
        expect(() => openZip(Buffer.from(sent, 'latin1'))).toThrow();
        expect(downloads).toEqual({ open: 0, taken: 1 });
    });
});
