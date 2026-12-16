import { afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import type { Dirent } from 'node:fs';
import {
    existsSync,
    linkSync,
    mkdirSync,
    readFileSync,
    renameSync,
    rmSync,
    symlinkSync,
    utimesSync,
    writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { TeamAddress } from '@workspace/lib/types/settings';
import { getServerConfig } from '../../lib/config/server-config';
import { LocalFilesystem } from '../../lib/core';
import { openZip } from '../../lib/core/zip';
import type { Home } from '../../lib/home';
import { getHome } from '../../lib/home';
import { evictHome } from '../../lib/home/get-home';
import { zipFolders, zipMessagePaths, zipSafeName } from '../../lib/mail/mail-export';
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
    createTestUser,
    eventually,
    getTestContext,
    present,
} from '../setup';

const STANDARD_DIRS = ['', '.Sent', '.Drafts', '.Trash', '.Junk', '.Archive'];

const pathsOf = (dirs: readonly string[]) => {
    const folderOf = zipFolders(dirs);
    return Object.fromEntries(dirs.map((dir) => [dir, folderOf(dir).path]));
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
            '.archive': 'archive (2)',
            '.archive.Old': 'archive (2)/Old',
        });
    });

    test('names that fold alike on a Mac or in another normal form are numbered', () => {
        expect(pathsOf(['.Stra&AN8-e', '.STRASSE'])).toEqual({ '.Stra&AN8-e': 'Straße', '.STRASSE': 'STRASSE (2)' });
        expect(pathsOf(['.&AMQ-', '.A&Awg-'])).toEqual({ '.&AMQ-': 'Ä', '.A&Awg-': 'Ä (2)' });
    });

    test('an empty segment becomes a _', () => {
        expect(pathsOf(['.A..B'])).toEqual({ '.A..B': 'A/_/B' });
    });
});

describe('a name made safe for a zip', () => {
    test.each([
        ['a/b', 'a_b'],
        ['a\\b', 'a_b'],
        ['a:b*c?d"e<f>g|h', 'a_b_c_d_e_f_g_h'],
        ['a\tb\x7fc', 'a_b_c'],
        ['..', '_'],
        ['.', '_'],
        ['', '_'],
        ['a.', 'a'],
        ['a .. ', 'a'],
        ['CON', 'CON_'],
        ['nul.txt', 'nul_.txt'],
        ['com1', 'com1_'],
        ['Lpt9.a.b', 'Lpt9_.a.b'],
        ['CONSOLE', 'CONSOLE'],
        ['COM0', 'COM0'],
        ['CONIN$', 'CONIN$_'],
        ['conout$.txt', 'conout$_.txt'],
        ['COM¹', 'COM¹_'],
        ['lpt³.eml', 'lpt³_.eml'],
    ])('%p becomes %p', (name, safe) => {
        expect(zipSafeName(name)).toBe(safe);
    });

    test('is composed, and a lone surrogate becomes a replacement character', () => {
        expect(zipSafeName(`A${String.fromCharCode(0x308)}`)).toBe('Ä');
        expect(zipSafeName(`a${String.fromCharCode(0xd800)}`)).toBe(`a${String.fromCharCode(0xfffd)}`);
    });
});

describe('message names in the zip', () => {
    const inbox = () => zipMessagePaths(zipFolders([''])(''));

    test('a message is named after its id, and a second one of that id is numbered', () => {
        const pathOf = inbox();
        expect(pathOf('1.M2P3Q4.host')).toBe('Inbox/1.M2P3Q4.host.eml');
        expect(pathOf('1.M2P3Q4.HOST')).toBe('Inbox/1.M2P3Q4.HOST (2).eml');
    });

    test('a message named as a child folder is numbered', () => {
        const folderOf = zipFolders(['', '.INBOX.x&AC4-eml']);
        expect(folderOf('.INBOX.x&AC4-eml').path).toBe('Inbox/x.eml');
        expect(zipMessagePaths(folderOf(''))('x')).toBe('Inbox/x (2).eml');
    });

    test('an id with a character a zip refuses is made safe', () => {
        expect(inbox()('1.M2.my\\057host')).toBe('Inbox/1.M2.my_057host.eml');
    });
});

let ctx: TestContext;

beforeAll(async () => {
    ctx = await getTestContext();
});

afterEach(() => mock.restore());

const fresh = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`;

// A person whose mailbox is open, so its Maildir and standard folders are on disk, and nothing watches them.
async function mailUser(name: string): Promise<TestUser> {
    const user = await createTestUser(fresh(name.toLowerCase()), 'testpassword123', name);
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

// Lists every directory by name, ascending for 1 and descending for -1, as a file system may list in any order.
function listInOrder(order: number): void {
    const readdir = LocalFilesystem.prototype.readdir;
    const byName = (a: string, b: string) => order * a.localeCompare(b);
    function sorted(this: LocalFilesystem, dir: string): Promise<string[]>;
    function sorted(this: LocalFilesystem, dir: string, options: { withFileTypes: true }): Promise<Dirent[]>;
    async function sorted(this: LocalFilesystem, dir: string, options?: { withFileTypes: true }) {
        const list = readdir.bind(this);
        if (!options) return (await list(dir)).toSorted(byName);
        return (await list(dir, options)).toSorted((a, b) => byName(a.name, b.name));
    }
    spyOn(LocalFilesystem.prototype, 'readdir').mockImplementation(sorted);
}

async function setAddress(teamId: string, address: string, mailbox: boolean): Promise<void> {
    const body: TeamAddress = { address, mailbox, internalOnly: false };
    expect((await call(ctx.alice.user, 'PUT', `/team/${teamOwnerId(teamId)}/address`, body)).status).toBe(200);
}

// A team with a mailbox of its own and `member` in it.
async function teamMailbox(member: TestUser): Promise<{ teamId: string; ownerId: string; address: string }> {
    const orgId = getServerConfig()?.orgId ?? '';
    await call(ctx.alice.user, 'POST', '/auth/organization/set-active', { organizationId: orgId });
    const teamId = await createTeam(ctx, orgId, `Export ${crypto.randomUUID().slice(0, 8)}`);
    await addMember(ctx, teamId, member.id);
    const address = fresh('export');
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

    test('a linked cur/ or message file, which can point out of the Maildir, is passed by', async () => {
        const user = await mailUser('Linked');
        seedMaildirFolder(user.id, 'Linked');
        const outside = join(boxDir(user.id, 'INBOX'), '..', `outside-${crypto.randomUUID().slice(0, 8)}`);
        mkdirSync(outside);
        writeFileSync(join(outside, 'out.1,S=9:2,S'), makeEml('Outside'));
        rmSync(join(boxDir(user.id, 'Linked'), 'cur'), { recursive: true });
        symlinkSync(outside, join(boxDir(user.id, 'Linked'), 'cur'));
        symlinkSync(join(outside, 'out.1,S=9:2,S'), join(boxDir(user.id, 'Linked'), 'new', 'out.2,S=9'));
        const names = await namesOf(user);
        expect(names.filter((name) => name.startsWith('Linked/'))).toEqual(['Linked/']);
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

    test('a message named as a folder beside it is numbered, so neither hides the other', async () => {
        const user = await mailUser('Clash');
        seedMaildirFolder(user.id, 'INBOX.x&AC4-eml');
        seedMaildirFile(user.id, 'INBOX', 'x', makeEml('Clash'));
        const names = await namesOf(user);
        expect(names.filter((name) => name.startsWith('Inbox/x'))).toEqual(['Inbox/x (2).eml', 'Inbox/x.eml/']);
    });

    test('two files in cur/ with one id both go in, the second numbered', async () => {
        const user = await mailUser('Twice');
        const eml = makeEml('Twice');
        seedMaildirFile(user.id, 'Sent', 'twice.1', eml, { flags: 'S' });
        seedMaildirFile(user.id, 'Sent', 'twice.1', eml, { flags: 'FS' });
        const names = await namesOf(user);
        expect(names.filter((name) => name.includes('twice.1'))).toEqual(['Sent/twice.1 (2).eml', 'Sent/twice.1.eml']);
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

    // The order a folder lists in decides which file the walk reads second, so both orders are pinned.
    test.each([1, -1])('of two files with one id, one renamed before its read goes in (order %i)', async (order) => {
        const user = await mailUser('Renamed');
        seedMaildirFile(user.id, 'Sent', 'twice.1', makeEml('Twice', { body: 'first body' }), { flags: 'S' });
        seedMaildirFile(user.id, 'Sent', 'twice.1', makeEml('Twice', { body: 'other body' }), { flags: 'FS' });
        listInOrder(order);
        const stat = LocalFilesystem.prototype.stat;
        const statted = new Set<string>();
        let renamed = false;
        spyOn(LocalFilesystem.prototype, 'stat').mockImplementation(function (this: LocalFilesystem, path: string) {
            if (basename(path).startsWith('twice.1,')) statted.add(path);
            if (!renamed && statted.size === 2) {
                renameSync(this.absolutePath(path), `${this.absolutePath(path)}T`);
                renamed = true;
            }
            return stat.call(this, path);
        });
        const { zip } = await zipOf(await download(user));
        const bodies = zip
            .names()
            .filter((name) => name.includes('twice.1'))
            .map((name) => (Buffer.from(present(zip.read(name), name)).includes('first body') ? 'first' : 'other'));
        expect(renamed).toBe(true);
        expect(bodies.toSorted()).toEqual(['first', 'other']);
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
    ] as const)('%s ends the download of %s before the next message is read', async (_, where, end) => {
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
        expect(BODIES.filter((body) => sent.includes(body))).toHaveLength(1);
    });

    test('a member removed from the team gets no later message', async () => {
        const member = await mailUser('Leaver');
        const { teamId, ownerId, address } = await teamMailbox(member);
        const ids = [];
        for (const body of BODIES) ids.push(await deliver(address, makeEml('Team', { body })));
        const remove = () =>
            call(ctx.alice.user, 'POST', '/auth/organization/remove-team-member', { teamId, userId: member.id });
        const seen = onFirstMessage(ids, remove);
        const { sent, error } = await readUntilFailed(await download(member, ownerId));
        expect(error).toMatchObject({ status: 403, message: 'Not a member of this team' });
        expect(seen.read).toHaveLength(1);
        expect(BODIES.filter((body) => sent.includes(body))).toHaveLength(1);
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
        const res = await authedRequest(user.sessionToken, `/mail/${user.id}/export`, { method: 'HEAD' });
        expect(res.status).toBe(405);
        expect(res.headers.get('allow')).toBe('GET');
        expect(seen.read).toEqual([]);
        expect(downloads.taken).toBe(0);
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
