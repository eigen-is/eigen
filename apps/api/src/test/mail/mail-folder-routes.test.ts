// Making, renaming and deleting a mail folder through its routes: the Maildir++ directories, the index rows, Dovecot's
// subscriptions file and the folder list all follow, and a delete moves every message file into Trash.
import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
    isStandardMailbox,
    MAILBOX_NAME_MAX_LENGTH,
    MAILBOX_TRASH,
    mailboxDisplayName,
} from '@workspace/lib/constants/mailboxes';
import type { MaildirMailbox } from '@workspace/lib/types/mail';
import { SSEventType } from '@workspace/lib/types/sse';
import { getHome } from '../../lib/home/get-home';
import { getMailIDfromFileName } from '../../lib/mail/mailutils';
import { boxDir, maildirOf, mailRootOf, makeEml, seedMaildirFile, seedMaildirFolder } from '../mail-test-helpers';
import type { TestUser } from '../setup';
import { assertJson, call, ensureServer, freshUser } from '../setup';
import { findOrFail } from '../wait-test-helpers';

beforeAll(async () => {
    await ensureServer();
});

const EXISTS = 'A folder with this name already exists';
const TOO_LONG = 'The folder name is too long';

async function mailUser(): Promise<TestUser> {
    const user = await freshUser('Folders');
    await getHome(user.id);
    return user;
}

const at = (mailbox: string) => encodeURIComponent(mailbox);
const create = (user: TestUser, name: string) => call(user, 'POST', `/mail/${user.id}/mailboxes`, { name });
const rename = (user: TestUser, mailbox: string, name: string) =>
    call(user, 'PUT', `/mail/${user.id}/mailbox/${at(mailbox)}`, { name });
const remove = (user: TestUser, mailbox: string) => call(user, 'DELETE', `/mail/${user.id}/mailbox/${at(mailbox)}`);

// The folder directories in the Maildir root, as a mail app's server sees them.
const folders = (user: TestUser) =>
    readdirSync(maildirOf(user.id))
        .filter((name) => name.startsWith('.'))
        .map((name) => name.slice(1))
        .filter((name) => !isStandardMailbox(name))
        .toSorted();

const subscriptionsOf = (user: TestUser) => join(maildirOf(user.id), 'subscriptions');
const subscribed = (user: TestUser) =>
    existsSync(subscriptionsOf(user)) ? readFileSync(subscriptionsOf(user), 'utf-8') : '';

async function mailboxOf(user: TestUser, id: string): Promise<string | undefined> {
    return (await getHome(user.id)).mail.messageGetSummary(id)?.mailbox;
}

// Messages filed into a folder and indexed there, as a folder a mail app filled is once Eigen opened it. The first
// open of a folder without rows waits for its sync.
async function indexed(user: TestUser, mailbox: string, ...ids: string[]): Promise<void> {
    for (const id of ids) seedMaildirFile(user.id, mailbox, id, makeEml(`In ${mailbox}`));
    await (await getHome(user.id)).mail.mailboxGet(mailbox);
    for (const id of ids) expect(await mailboxOf(user, id)).toBe(mailbox);
}

describe('Making a folder', () => {
    test.each([
        ['Ärger', '&AMQ-rger'],
        ['R&D', 'R&-D'],
        ['Q1 plans', 'Q1 plans'],
        ['  A\u0308rger ', '&AMQ-rger'],
    ])('%p is a Maildir folder a mail app shows under the name typed', async (typed, path) => {
        const user = await mailUser();
        const made = await assertJson<MaildirMailbox>(await create(user, typed));
        expect(made).toEqual({ path, flags: ['\\HasNoChildren'], total: 0, unread: 0 });
        expect(mailboxDisplayName(made.path)).toBe(typed.trim().normalize('NFC'));
        expect(readdirSync(boxDir(user.id, path)).toSorted()).toEqual(['cur', 'maildirfolder', 'new', 'tmp']);
        expect(subscribed(user)).toBe(`V\t2\n\n${path}\n`);
    });

    test('a name a folder has, in any case, is refused and nothing changes', async () => {
        const user = await mailUser();
        expect((await create(user, 'Projects')).status).toBe(200);
        for (const name of ['Projects', 'projects']) {
            const res = await create(user, name);
            expect(`${res.status} ${await res.text()}`).toBe(`409 ${EXISTS}`);
        }
        expect(folders(user)).toEqual(['Projects']);
        expect(subscribed(user)).toBe('V\t2\n\nProjects\n');
    });

    test.each([
        ['', 'Add a name'],
        ['a.b', "A folder name can't contain . or /"],
        ['a/b', "A folder name can't contain . or /"],
        ['~a', "A folder name can't start with ~"],
        ['inbox', 'This name is taken by a standard folder'],
    ])('%p is refused with the reason', async (name, reason) => {
        const user = await mailUser();
        const res = await create(user, name);
        expect(`${res.status} ${await res.text()}`).toBe(`400 ${reason}`);
        expect(folders(user)).toEqual([]);
        expect(subscribed(user)).toBe('');
    });

    test('a name longer than a folder name may be is refused before anything runs', async () => {
        const user = await mailUser();
        expect((await create(user, 'a'.repeat(MAILBOX_NAME_MAX_LENGTH + 1))).status).toBe(422);
        expect(folders(user)).toEqual([]);
    });
});

describe('Renaming a folder', () => {
    // `.projects.x` and `.ProjectsOld` only start alike, so neither moves; a case-insensitive match would take the first.
    async function projectsUser() {
        const user = await mailUser();
        for (const folder of ['Projects', 'Projects.Acme', 'projects.x', 'ProjectsOld']) {
            seedMaildirFolder(user.id, folder);
        }
        writeFileSync(subscriptionsOf(user), 'V\t2\n\nProjects\nProjects\tAcme\nprojects\tx\n');
        const ids = { top: `${Date.now()}.top`, child: `${Date.now()}.child`, other: `${Date.now()}.other` };
        await indexed(user, 'Projects', ids.top);
        await indexed(user, 'Projects.Acme', ids.child);
        await indexed(user, 'projects.x', ids.other);
        return { user, ids };
    }

    test('takes its subfolders, their mail and their subscriptions along, and nothing that only starts alike', async () => {
        const { user, ids } = await projectsUser();
        const renamed = await assertJson<MaildirMailbox>(await rename(user, 'Projects', 'Work'));
        expect(renamed).toEqual({ path: 'Work', flags: ['\\HasChildren'], total: 1, unread: 0 });
        expect(folders(user)).toEqual(['ProjectsOld', 'Work', 'Work.Acme', 'projects.x']);
        expect(await mailboxOf(user, ids.top)).toBe('Work');
        expect(await mailboxOf(user, ids.child)).toBe('Work.Acme');
        expect(await mailboxOf(user, ids.other)).toBe('projects.x');
        expect(subscribed(user)).toBe('V\t2\n\nWork\nWork\tAcme\nprojects\tx\n');
    });

    test('of a subfolder keeps its parent', async () => {
        const { user, ids } = await projectsUser();
        const renamed = await assertJson<MaildirMailbox>(await rename(user, 'Projects.Acme', 'Clients'));
        expect(renamed.path).toBe('Projects.Clients');
        expect(folders(user)).toEqual(['Projects', 'Projects.Clients', 'ProjectsOld', 'projects.x']);
        expect(await mailboxOf(user, ids.child)).toBe('Projects.Clients');
    });

    test('goes along with a subfolder a mail app named with a trailing space', async () => {
        const user = await mailUser();
        seedMaildirFolder(user.id, 'Projects');
        mkdirSync(join(maildirOf(user.id), '.Projects.bad ', 'cur'), { recursive: true });
        expect((await rename(user, 'Projects', 'Work')).status).toBe(200);
        expect(folders(user)).toEqual(['Work', 'Work.bad ']);
    });

    test('to a name a folder or a subfolder of the target has is refused, and nothing moves', async () => {
        const { user } = await projectsUser();
        seedMaildirFolder(user.id, 'Work.Acme');
        const before = folders(user);
        for (const name of ['ProjectsOld', 'Work']) {
            const res = await rename(user, 'Projects', name);
            expect(`${res.status} ${await res.text()}`).toBe(`409 ${EXISTS}`);
        }
        expect(folders(user)).toEqual(before);
    });

    test('that would make a directory name too long for the disk is refused, and nothing moves', async () => {
        const user = await mailUser();
        const deep = `P.${'a'.repeat(200)}.${'b'.repeat(50)}`;
        seedMaildirFolder(user.id, 'P');
        seedMaildirFolder(user.id, deep);
        const res = await rename(user, 'P', 'Projects');
        expect(`${res.status} ${await res.text()}`).toBe(`400 ${TOO_LONG}`);
        expect(folders(user)).toEqual(['P', deep]);
    });

    test('to its own name answers the folder, and a change of case alone renames it', async () => {
        const user = await mailUser();
        seedMaildirFolder(user.id, 'projects');
        const id = `${Date.now()}.cased`;
        await indexed(user, 'projects', id);
        expect((await assertJson<MaildirMailbox>(await rename(user, 'projects', 'projects'))).path).toBe('projects');
        expect((await assertJson<MaildirMailbox>(await rename(user, 'projects', 'Projects'))).path).toBe('Projects');
        expect(folders(user)).toEqual(['Projects']);
        expect(await mailboxOf(user, id)).toBe('Projects');
    });

    test('of a standard folder or of one that is gone is refused', async () => {
        const user = await mailUser();
        expect((await rename(user, 'inbox', 'Mine')).status).toBe(400);
        expect((await rename(user, MAILBOX_TRASH, 'Bin')).status).toBe(400);
        expect((await rename(user, 'Gone', 'Here')).status).toBe(404);
        expect(folders(user)).toEqual([]);
    });
});

describe('Deleting a folder', () => {
    const trashCur = (user: TestUser) => join(boxDir(user.id, MAILBOX_TRASH), 'cur');
    const idsIn = (dir: string) => readdirSync(dir).map(getMailIDfromFileName);

    test('moves every message of it and its subfolders to Trash, and the folders are gone', async () => {
        const user = await mailUser();
        seedMaildirFolder(user.id, 'Projects');
        seedMaildirFolder(user.id, 'Projects.Acme');
        mkdirSync(join(maildirOf(user.id), '.Projects.bad ', 'cur'), { recursive: true });
        writeFileSync(subscriptionsOf(user), 'V\t2\n\nProjects\nProjects\tAcme\nKeep\n');
        // Past one chunk of the drain, so the rows of a later chunk move too.
        const parsed = Array.from({ length: 260 }, (_, i) => `${Date.now()}.p${i}`);
        await indexed(user, 'Projects', ...parsed);
        await indexed(user, 'Projects.Acme', 'acme.1');
        seedMaildirFile(user.id, 'Projects', 'broken.1', unparsable());
        seedMaildirFile(user.id, 'Projects', 'unread.1', makeEml('Unread'), { dir: 'new' });
        writeFileSync(join(boxDir(user.id, 'Projects'), 'tmp', 'staged.1'), makeEml('Being written'));
        writeFileSync(join(maildirOf(user.id), '.Projects.bad ', 'cur', 'spaced.1:2,S'), makeEml('Spaced'));

        expect((await remove(user, 'Projects')).status).toBe(200);

        const inTrash = readdirSync(trashCur(user));
        expect(inTrash.map(getMailIDfromFileName)).toEqual(
            expect.arrayContaining([...parsed, 'acme.1', 'broken.1', 'unread.1', 'spaced.1']),
        );
        expect(findOrFail(inTrash, (name) => name.startsWith('unread.1'))).toMatch(/:2,$/);
        for (const id of [...parsed, 'acme.1']) expect(await mailboxOf(user, id)).toBe(MAILBOX_TRASH);
        expect(folders(user)).toEqual([]);
        expect(subscribed(user)).toBe('V\t2\n\nKeep\n');
        const held = join(mailRootOf(user.id), 'deleted-folders');
        expect(existsSync(held) ? readdirSync(held) : []).toEqual([]);
    });

    test('keeps a message whose file name Trash already has, and the one in Trash', async () => {
        const user = await mailUser();
        seedMaildirFolder(user.id, 'Projects');
        const file = seedMaildirFile(user.id, 'Projects', 'twin.1', makeEml('In the folder'));
        await (await getHome(user.id)).mail.mailboxGet('Projects');
        writeFileSync(join(trashCur(user), basename(file)), makeEml('Already in Trash'));

        expect((await remove(user, 'Projects')).status).toBe(200);

        const subjects = readdirSync(trashCur(user)).map(
            (name) => readFileSync(join(trashCur(user), name), 'utf-8').match(/^Subject: (.*)$/m)?.[1],
        );
        expect(subjects.toSorted()).toEqual(['Already in Trash', 'In the folder']);
        expect(await mailboxOf(user, 'twin.1')).not.toBe('Projects');
    });

    test('makes Trash again when a mail app removed it', async () => {
        const user = await mailUser();
        seedMaildirFolder(user.id, 'Projects');
        seedMaildirFile(user.id, 'Projects', 'kept.1', makeEml('Kept'));
        rmSync(boxDir(user.id, MAILBOX_TRASH), { recursive: true });

        expect((await remove(user, 'Projects')).status).toBe(200);

        expect(idsIn(trashCur(user))).toEqual(['kept.1']);
    });

    test('of a standard folder or of one that is gone is refused', async () => {
        const user = await mailUser();
        expect((await remove(user, 'inbox')).status).toBe(400);
        expect((await remove(user, MAILBOX_TRASH)).status).toBe(400);
        expect((await remove(user, 'Gone')).status).toBe(404);
    });
});

describe('A change to the folders', () => {
    // Counted where the Home hands it to its tabs, since an event stream would start the folder watchers too.
    test('tells every open tab once, so each refetches the folders, its lists and its message', async () => {
        const user = await mailUser();
        const broadcast = spyOn(await getHome(user.id), 'broadcast');
        const told = () =>
            broadcast.mock.calls.filter(([event]) => event.type === SSEventType.MAIL_ACCOUNT_CHANGED).length;
        try {
            expect((await create(user, 'Projects')).status).toBe(200);
            expect(told()).toBe(1);
            expect((await rename(user, 'Projects', 'Work')).status).toBe(200);
            expect(told()).toBe(2);
            expect((await remove(user, 'Work')).status).toBe(200);
            expect(told()).toBe(3);
        } finally {
            broadcast.mockRestore();
        }
    });
});

// Past the parser's part limit, so the message has no row and only its file moves.
function unparsable(): string {
    const parts = Array.from({ length: 1001 }, () => '--b\r\n\r\nx\r\n').join('');
    return `Subject: Broken\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n${parts}--b--\r\n`;
}
