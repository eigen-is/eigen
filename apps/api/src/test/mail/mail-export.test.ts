import { afterEach, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test';
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { TeamAddress } from '@workspace/lib/types/settings';
import { getServerConfig } from '../../lib/config/server-config';
import { LocalFilesystem } from '../../lib/core';
import { openZip } from '../../lib/core/zip';
import { getHome } from '../../lib/home';
import { zipFolderPaths, zipMessagePaths, zipSafeName } from '../../lib/mail/mail-export';
import { boxDir, mailboxRows, makeEml, seedMaildirFile, seedMaildirFolder } from '../mail-test-helpers';
import type { TestContext, TestUser } from '../setup';
import { addMember, app, authedRequest, call, createTeam, createTestUser, eventually, getTestContext } from '../setup';

const STANDARD_DIRS = ['', '.Sent', '.Drafts', '.Trash', '.Junk', '.Archive'];

const pathsOf = (dirs: readonly string[]) => {
    const pathOf = zipFolderPaths(dirs);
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
    ])('%p becomes %p', (name, safe) => {
        expect(zipSafeName(name)).toBe(safe);
    });

    test('is composed, and a lone surrogate becomes a replacement character', () => {
        expect(zipSafeName(`A${String.fromCharCode(0x308)}`)).toBe('Ä');
        expect(zipSafeName(`a${String.fromCharCode(0xd800)}`)).toBe(`a${String.fromCharCode(0xfffd)}`);
    });
});

describe('message names in the zip', () => {
    test('a message is named after its id, and a second one of that id is numbered', () => {
        const pathOf = zipMessagePaths();
        expect(pathOf('Inbox', '1.M2P3Q4.host')).toBe('Inbox/1.M2P3Q4.host.eml');
        expect(pathOf('Inbox', '1.M2P3Q4.HOST')).toBe('Inbox/1.M2P3Q4.HOST (2).eml');
        expect(pathOf('Sent', '1.M2P3Q4.host')).toBe('Sent/1.M2P3Q4.host.eml');
    });

    test('an id with a character a zip refuses is made safe', () => {
        expect(zipMessagePaths()('Inbox', '1.M2.my\\057host')).toBe('Inbox/1.M2.my_057host.eml');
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
            if (!moved && path.endsWith(join('new', 'moved.1,S=' + readFileSync(file).length))) {
                renameSync(file, join(boxDir(user.id, 'INBOX'), 'cur', `${file.split('/').at(-1)}:2,`));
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
        linkSync(file, join(boxDir(user.id, 'INBOX'), 'cur', `${file.split('/').at(-1)}:2,`));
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
            if (!renamed && path.endsWith(file.split('/').at(-1) ?? '')) {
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

    test('two files in cur/ with one id both go in, the second numbered', async () => {
        const user = await mailUser('Twice');
        const eml = makeEml('Twice');
        seedMaildirFile(user.id, 'Sent', 'twice.1', eml, { flags: 'S' });
        seedMaildirFile(user.id, 'Sent', 'twice.1', eml, { flags: 'FS' });
        const names = await namesOf(user);
        expect(names.filter((name) => name.includes('twice.1'))).toEqual(['Sent/twice.1 (2).eml', 'Sent/twice.1.eml']);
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
        const orgId = getServerConfig()?.orgId ?? '';
        await call(ctx.alice.user, 'POST', '/auth/organization/set-active', { organizationId: orgId });
        const member = await mailUser('Member');
        const teamId = await createTeam(ctx, orgId, `Export ${crypto.randomUUID().slice(0, 8)}`);
        await addMember(ctx, teamId, member.id);
        const address = fresh('export');
        const body: TeamAddress = { address, mailbox: true, internalOnly: false };
        expect((await call(ctx.alice.user, 'PUT', `/team/${teamOwnerId(teamId)}/address`, body)).status).toBe(200);
        const delivered = await app.handle(
            new Request(`http://localhost/mail/deliver/${address}`, { method: 'POST', body: makeEml('For the team') }),
        );
        const id = await delivered.text();
        const res = await download(member, teamOwnerId(teamId));
        expect(res.headers.get('content-disposition')).toContain(`${address}.zip`);
        expect((await zipOf(res)).zip.names()).toContain(`Inbox/${id}.eml`);
    });
});
