import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { FAILED_RESTORE_SUFFIX, PRE_RESTORE_SUFFIX } from '@workspace/lib/validation';
import { buildRestoreStagingDir } from '../../lib/backup/paths';
import { recoverRestoresAfterRestart } from '../../lib/backup/recovery';
import { CALENDAR_DB_CONFIG } from '../../lib/calendar/db-config';
import { PATHS } from '../../lib/config/paths';
import { ApiError } from '../../lib/core';
import { openLocalDatabase } from '../../lib/core/managed-database';
import { clearHomeRestoring, openHome } from '../../lib/home/get-home';
import { runUpdatePass } from '../../lib/home/update-pass';
import { NOTIFICATION_CENTER_DB_CONFIG } from '../../lib/notification-center/db-config';
import { NotConvertedError } from '../../lib/user/update-accounts';
import { readRows, runOn, schemaVersionAt } from '../db-test-helpers';
import { restoreEnvAfterEach } from '../env-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import { ensureServer } from '../setup';
import { testUnlessRoot, whileUnreadable } from '../unreadable-test-helpers';
import {
    addOldHistoryRow,
    calendarDbPath,
    historyIn,
    mountDbPath,
    newDataRoot,
    notificationsDbPath,
    notificationsIn,
    onDataRoot,
    registryPath,
    registryRows,
    share,
    sharesIn,
    writeAccounts,
    writeOldCalendar,
    writeOldMount,
    writeOldNotifications,
    writeOldRegistry,
} from '../update-pass-test-helpers';

const id = (name: string, fill: string) => name.padEnd(32, fill);
const ANNA = { id: id('anna', 'A'), email: 'anna@test.eigen.is' };
const BEN = { id: id('ben', 'B'), email: 'Ben@test.eigen.is' };
// A member whose address is outside the mail domain is a member like any other.
const FREELANCER = { id: id('freelancer', 'C'), email: 'freelancer@other.test' };
const GUEST = { id: id('guest', 'D'), email: 'guest@other.test', role: 'guest' };
// A member deleted before the update, whose history rows still hold the id.
const GONE_ID = id('gone', 'H');
const ACCOUNTS = [ANNA, BEN, FREELANCER, GUEST];
const TEAM_ID = id('TeamOps', 'E');
const TEAM = `team_${TEAM_ID}`;
const MEMBERS_TEAM = `team_${id('TeamAll', 'F')}`;

const roots: string[] = [];
function dataRoot(name: string): string {
    const root = newDataRoot(`update-pass-${name}`);
    roots.push(root);
    return root;
}

const pass = (root: string) => onDataRoot(root, runUpdatePass);

// The bytes and the write time of a file, which a database nobody wrote to keeps.
const stateOf = (filePath: string) => `${Bun.hash(readFileSync(filePath))} ${statSync(filePath).mtimeMs}`;

function quiet(method: 'log' | 'warn' | 'error') {
    return spyOn(console, method).mockImplementation(() => {});
}

afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe('the update pass on a new install', () => {
    test('with no home and a users3.db that has no tables, it returns and leaves eigen.db at 2', async () => {
        const root = dataRoot('new-install');
        writeFileSync(join(root, 'server', 'users3.db'), '');

        await pass(root);

        expect(schemaVersionAt(registryPath(root))).toBe(2);
        expect(registryRows(root)).toEqual([]);
    });
});

describe('the update pass on a data root from before 0.5.0', () => {
    const root = dataRoot('converts');
    const anna = mountDbPath(root, 'home', ANNA.id);
    const switchedOff = mountDbPath(root, 'home', ANNA.id, 'archive');
    const team = mountDbPath(root, 'team', TEAM_ID);
    const guest = mountDbPath(root, 'guest', GUEST.id);
    // An org's home has no database today, and one it gets later is converted like any other.
    const org = mountDbPath(root, 'org', id('org', 'G'));
    const setAside = mountDbPath(root, 'home', `${ANNA.id}${PRE_RESTORE_SUFFIX}20260101-000000`);
    const failed = mountDbPath(root, 'home', `${BEN.id}${FAILED_RESTORE_SUFFIX}20260101-000000`);
    const staged = mountDbPath(root, 'home', '.restore-job1');
    const calendar = calendarDbPath(root, 'home', ANNA.id);
    const guestNotifications = notificationsDbPath(root, 'guest', GUEST.id);
    let warnings: string[];

    beforeAll(async () => {
        writeAccounts(root, ACCOUNTS);
        writeOldMount(
            anna,
            {
                'to-member': [share('ben@test.eigen.is')],
                'to-outside-member': [share('freelancer@other.test')],
                'to-outsider': [share('jan@other.test')],
                'to-guest': [share('guest@other.test')],
                'to-leftover': [share('gone@test.eigen.is'), share('jan@other.test')],
                'to-team': [share(TEAM)],
            },
            { budget: [share('sheet-only@other.test')] },
        );
        writeOldMount(switchedOff, { 'to-member': [share('BEN@test.eigen.is')] });
        const mounts = {
            default: { storageType: 'local', enabled: true },
            archive: { storageType: 'local', enabled: false },
        };
        writeFileSync(join(root, 'home', ANNA.id, PATHS.SETTINGS), JSON.stringify({ mounts }));
        writeOldMount(guest, { 'to-member': [share(BEN.email)] });
        writeOldMount(org, { 'to-member': [share(ANNA.email)] });
        writeOldMount(team, { 'to-outsider': [share('kim@other.test')], 'to-team': [share(MEMBERS_TEAM)] });
        writeOldMount(setAside, { 'to-outsider': [share('piet@other.test')], 'to-member': [share(ANNA.email)] });
        writeOldMount(failed, { 'to-member': [share(ANNA.email)] });
        writeOldMount(staged, { 'to-member': [share(ANNA.email)] });
        writeOldCalendar(calendar, [TEAM, 'jan@other.test']);
        const row = (id: string, actor: { id: string; email: string }, more?: object) =>
            addOldHistoryRow(anna, {
                id,
                pathId: 'to-member',
                actorUserId: actor.id,
                actorEmail: actor.email,
                ...more,
            });
        row('by-member', BEN);
        row('by-deleted-member', { id: GONE_ID, email: 'gone@test.eigen.is' });
        row('by-guest', GUEST);
        row('by-outside-member', FREELANCER);
        row('shared', ANNA, {
            eventType: 'acl-changed',
            details: { added: ['ben@test.eigen.is', 'jan@other.test'], removed: ['gone@test.eigen.is', TEAM] },
        });
        row('assigned', ANNA, { eventType: 'assigned', details: { assignee: 'Ben@test.eigen.is', card: 'Plan' } });
        writeOldNotifications(notificationsDbPath(root, 'home', ANNA.id), [
            { id: 'request', type: 'access-request', actorEmail: BEN.email, tag: `access-request:o:m:p:${BEN.email}` },
            { id: 'mail', type: 'mail', actorEmail: 'jan@other.test', tag: 'mail:new' },
        ]);
        writeOldNotifications(guestNotifications, [{ id: 'shared', type: 'share', actorEmail: ANNA.email }]);
        writeOldRegistry(root, [
            [ANNA.id, 'ben@test.eigen.is'],
            [ANNA.id, TEAM.toLowerCase()],
            [ANNA.id, 'invited@other.test'],
        ]);
        const warned = quiet('warn');
        const logged = quiet('log');
        try {
            await pass(root);
            warnings = warned.mock.calls.map((call) => String(call[0]));
        } finally {
            warned.mockRestore();
            logged.mockRestore();
        }
    });

    test('a share entry names a member by id, keeps an outside address and a team, and loses a leftover', () => {
        expect(schemaVersionAt(anna)).toBe(16);
        expect(sharesIn(anna)).toEqual({
            'to-member': [BEN.id],
            'to-outside-member': [FREELANCER.id],
            'to-outsider': ['jan@other.test'],
            'to-guest': ['guest@other.test'],
            'to-leftover': ['jan@other.test'],
            'to-team': [TEAM],
            budget: ['sheet-only@other.test'],
        });
        expect(warnings.some((line) => line.includes('gone@test.eigen.is') && line.includes('to-leftover'))).toBe(true);
    });

    test('a mount its settings switch off, a team home, a guest home and an org home are converted like any other', () => {
        expect(sharesIn(switchedOff)).toEqual({ 'to-member': [BEN.id] });
        expect(sharesIn(team)).toEqual({ 'to-outsider': ['kim@other.test'], 'to-team': [MEMBERS_TEAM] });
        expect(sharesIn(guest)).toEqual({ 'to-member': [BEN.id] });
        expect(sharesIn(org)).toEqual({ 'to-member': [ANNA.id] });
    });

    test("a history row's actor is a member's id, a deleted member's too, and a guest's address", () => {
        expect(historyIn(anna)).toEqual({
            'by-member': { actor: BEN.id, details: null },
            'by-deleted-member': { actor: GONE_ID, details: null },
            'by-guest': { actor: GUEST.email, details: null },
            'by-outside-member': { actor: FREELANCER.id, details: null },
            shared: {
                actor: ANNA.id,
                details: { added: [BEN.id, 'jan@other.test'], removed: ['gone@test.eigen.is', TEAM] },
            },
            assigned: { actor: ANNA.id, details: { assignee: BEN.id, card: 'Plan' } },
        });
    });

    test("a notification names its actor and an access request's tag its requester by reference, and a mail no one", () => {
        expect(notificationsIn(notificationsDbPath(root, 'home', ANNA.id))).toEqual({
            request: { actor: BEN.id, tag: `access-request:o:m:p:${BEN.id}` },
            mail: { actor: null, tag: 'mail:new' },
        });
        expect(schemaVersionAt(guestNotifications)).toBe(3);
        expect(notificationsIn(guestNotifications)).toEqual({ shared: { actor: ANNA.id, tag: null } });
    });

    test('the sheets are listed and the calendar is emptied', () => {
        expect(readRows(anna, 'SELECT pathId FROM old_sheets')).toEqual([{ pathId: 'budget' }]);
        expect(schemaVersionAt(calendar)).toBe(CALENDAR_DB_CONFIG.currentVersion);
        expect(readRows(calendar, 'SELECT * FROM events')).toEqual([]);
        expect(readRows(calendar, 'SELECT shares FROM calendars')).toEqual([{ shares: null }]);
    });

    test('a copy a restore set aside is converted, and a failed or staged folder is left as it is', () => {
        expect(sharesIn(setAside)).toEqual({ 'to-outsider': ['piet@other.test'], 'to-member': [ANNA.id] });
        expect(schemaVersionAt(failed)).toBe(9);
        expect(schemaVersionAt(staged)).toBe(9);
    });

    test('the registry holds one row per share with an address or a team, from the homes in place only', () => {
        expect(schemaVersionAt(registryPath(root))).toBe(2);
        expect(registryRows(root)).toEqual(
            [
                `${ANNA.id} → jan@other.test`,
                `${ANNA.id} → guest@other.test`,
                `${ANNA.id} → ${TEAM}`,
                `${TEAM} → kim@other.test`,
                `${TEAM} → ${MEMBERS_TEAM}`,
            ].sort(),
        );
    });

    // The mount deletes a listed sheet when it next opens, and a row would let its guest ask for a sign-in code.
    test('a share of a listed sheet gives the registry no row', () => {
        expect(registryRows(root).filter((row) => row.includes('sheet-only@other.test'))).toEqual([]);
    });

    test('a second run changes nothing', async () => {
        const files = [anna, switchedOff, team, setAside, calendar, guestNotifications, registryPath(root)];
        const before = files.map(stateOf);

        await pass(root);

        expect(files.map(stateOf)).toEqual(before);
    });
});

describe('the update pass and its mark', () => {
    test('with eigen.db at 3 the pass does not run', async () => {
        const root = dataRoot('later-version');
        const mount = mountDbPath(root, 'home', ANNA.id);
        writeAccounts(root, ACCOUNTS);
        writeOldMount(mount, { 'to-member': [share(BEN.email)] }, { budget: [] });
        writeOldRegistry(root);
        const before = stateOf(mount);
        // A later release's eigen.db: the stamp is all the pass reads.
        runOn(registryPath(root), 'UPDATE __schema_version SET version = 3');

        await pass(root);

        expect(stateOf(mount)).toBe(before);
    });

    test('with no eigen.db and nothing converted yet, it converts with the accounts', async () => {
        const root = dataRoot('no-registry');
        const mount = mountDbPath(root, 'home', ANNA.id);
        writeAccounts(root, ACCOUNTS);
        writeOldMount(mount, { 'to-member': [share(BEN.email)] });
        const logged = quiet('log');

        try {
            await pass(root);
        } finally {
            logged.mockRestore();
        }

        expect(sharesIn(mount)).toEqual({ 'to-member': [BEN.id] });
        expect(schemaVersionAt(registryPath(root))).toBe(2);
    });

    test('an eigen.db that is no database refuses the start by name and with the way out, and removing it lets the pass run', async () => {
        const root = dataRoot('damaged-registry');
        const mount = mountDbPath(root, 'home', ANNA.id);
        writeAccounts(root, ACCOUNTS);
        writeOldMount(mount, { 'to-member': [share(BEN.email)] });
        writeFileSync(registryPath(root), 'these bytes are no database');
        const logged = quiet('log');

        try {
            const refusal = await rejectionOf(pass(root));

            expect(refusal.message).toContain(registryPath(root));
            expect(refusal.message).toContain('Remove it');
            expect(schemaVersionAt(mount)).toBe(9);

            rmSync(registryPath(root));
            await pass(root);

            expect(sharesIn(mount)).toEqual({ 'to-member': [BEN.id] });
            expect(schemaVersionAt(registryPath(root))).toBe(2);
        } finally {
            logged.mockRestore();
        }
    });

    // The mark was lost after the update, such as by a removed file. The accounts are a later day's, so nothing is
    // converted with them.
    test('with no eigen.db and a converted home, a folder from before 0.5.0 is not converted and the start goes on', async () => {
        const root = dataRoot('lost-mark');
        const converted = mountDbPath(root, 'home', ANNA.id);
        const putBack = mountDbPath(root, 'home', BEN.id);
        writeAccounts(root, ACCOUNTS);
        writeOldMount(converted, { 'to-outsider': [share('jan@other.test')], 'to-team': [share(TEAM)] });
        writeOldCalendar(calendarDbPath(root, 'home', ANNA.id), []);
        writeOldRegistry(root);
        const logged = quiet('log');
        const warned = quiet('warn');
        try {
            await pass(root);
            runOn(
                calendarDbPath(root, 'home', ANNA.id),
                `UPDATE calendars SET shares = '[{"targetId":"${MEMBERS_TEAM}","permission":"read"}]'`,
            );
            writeOldMount(putBack, { 'to-member': [share(ANNA.email)], 'to-outsider': [share('kim@other.test')] });
            for (const suffix of ['', '-wal', '-shm']) rmSync(`${registryPath(root)}${suffix}`, { force: true });
            const before = stateOf(converted);

            await pass(root);

            expect(sharesIn(putBack)).toEqual({ 'to-member': [ANNA.email], 'to-outsider': ['kim@other.test'] });
            // Listing its sheets needs no accounts, so only the share entries wait.
            expect(schemaVersionAt(putBack)).toBe(10);
            expect(stateOf(converted)).toBe(before);
            expect(schemaVersionAt(registryPath(root))).toBe(2);
            // Built again from the share entries and the calendar shares of the converted homes.
            expect(registryRows(root)).toEqual(
                [`${ANNA.id} → jan@other.test`, `${ANNA.id} → ${TEAM}`, `${ANNA.id} → ${MEMBERS_TEAM}`].sort(),
            );
            expect(warned.mock.calls.map((call) => String(call[0])).some((line) => line.includes(putBack))).toBe(true);
        } finally {
            logged.mockRestore();
            warned.mockRestore();
        }
    });
});

// A notifications.db from 0.5.0 is at 3, so with eigen.db gone it says the mark was lost, as a converted mount does.
describe('the update pass and a lost mark that only a notifications.db shows', () => {
    test('a folder from before 0.5.0 is not converted, and the start goes on', async () => {
        const root = dataRoot('lost-mark-notifications');
        const converted = notificationsDbPath(root, 'home', ANNA.id);
        const putBack = mountDbPath(root, 'home', BEN.id);
        writeAccounts(root, ACCOUNTS);
        writeOldNotifications(converted, []);
        await (await openLocalDatabase(NOTIFICATION_CENTER_DB_CONFIG, converted)).close();
        writeOldMount(putBack, { 'to-member': [share(ANNA.email)] });
        const logged = quiet('log');
        const warned = quiet('warn');

        try {
            await pass(root);
        } finally {
            logged.mockRestore();
            warned.mockRestore();
        }

        expect(sharesIn(putBack)).toEqual({ 'to-member': [ANNA.email] });
        expect(schemaVersionAt(putBack)).toBe(10);
        expect(schemaVersionAt(registryPath(root))).toBe(2);
    });
});

describe('the update pass and a folder under the team homes that is no team id', () => {
    test('it converts the folder and the team beside it, and the folder gives the registry no row', async () => {
        const root = dataRoot('odd-team-folder');
        const team = mountDbPath(root, 'team', TEAM_ID);
        const odd = mountDbPath(root, 'team', 'not-a-team-id');
        writeAccounts(root, ACCOUNTS);
        writeOldMount(team, { 'to-outsider': [share('outsider@other.test')] });
        writeOldMount(odd, { 'to-member': [share(BEN.email)], 'to-outsider': [share('odd@other.test')] });
        const logged = quiet('log');

        try {
            await pass(root);
        } finally {
            logged.mockRestore();
        }

        expect(sharesIn(team)).toEqual({ 'to-outsider': ['outsider@other.test'] });
        expect(sharesIn(odd)).toEqual({ 'to-member': [BEN.id], 'to-outsider': ['odd@other.test'] });
        expect(registryRows(root)).toEqual([`${TEAM} → outsider@other.test`]);
        expect(schemaVersionAt(registryPath(root))).toBe(2);
    });
});

describe('the update pass when a database cannot be converted', () => {
    test('it converts every other file, names the one that failed and sets no mark, and the next run converts only that one', async () => {
        const root = dataRoot('one-fails');
        const good = mountDbPath(root, 'home', ANNA.id);
        const other = mountDbPath(root, 'home', BEN.id);
        const damaged = mountDbPath(root, 'home', ANNA.id, 'archive');
        writeAccounts(root, ACCOUNTS);
        writeOldMount(good, { 'to-member': [share(BEN.email)] });
        writeOldMount(other, { 'to-member': [share(ANNA.email)] });
        writeOldRegistry(root, [[ANNA.id, 'ben@test.eigen.is']]);
        mkdirSync(dirname(damaged), { recursive: true });
        writeFileSync(damaged, 'these bytes are no database');
        const logged = quiet('log');
        const errors = quiet('error');

        try {
            const refusal = await rejectionOf(pass(root));

            expect(refusal.message).toContain('1 database');
            expect(sharesIn(good)).toEqual({ 'to-member': [BEN.id] });
            expect(sharesIn(other)).toEqual({ 'to-member': [ANNA.id] });
            expect(schemaVersionAt(registryPath(root))).toBe(1);
            expect(registryRows(root)).toEqual([`${ANNA.id} → ben@test.eigen.is`]);
            const lines = errors.mock.calls.map((call) => String(call[0]));
            const named = lines.filter((line) => line.includes(damaged));
            expect(named.length).toBe(1);
            // The ways out, and what moving the folder out costs.
            expect(named[0]).toContain('./eigen rollback');
            expect(named[0]).toContain(dirname(dirname(dirname(damaged))));
            expect(named[0]).toContain('does not come back whole');

            rmSync(damaged);
            writeOldMount(damaged, { 'to-member': [share(BEN.email)] });
            const before = [good, other].map(stateOf);

            await pass(root);

            expect(sharesIn(damaged)).toEqual({ 'to-member': [BEN.id] });
            expect([good, other].map(stateOf)).toEqual(before);
            expect(schemaVersionAt(registryPath(root))).toBe(2);
        } finally {
            logged.mockRestore();
            errors.mockRestore();
        }
    });

    // A pass that skipped it would set the mark, and what it skipped could never be opened again.
    testUnlessRoot.each([
        ['home folder', (mount: string) => dirname(dirname(dirname(mount)))],
        ['mount folder', dirname],
    ])(
        'a %s it cannot read stops the start by name, and once it reads the pass converts it',
        async (_what, folderOf) => {
            const root = dataRoot('unreadable');
            const mount = mountDbPath(root, 'home', ANNA.id);
            writeAccounts(root, ACCOUNTS);
            writeOldMount(mount, { 'to-member': [share(BEN.email)] });
            writeOldRegistry(root);
            const logged = quiet('log');
            const errors = quiet('error');

            try {
                await whileUnreadable(folderOf(mount), 'file', async () => {
                    const refusal = await rejectionOf(pass(root));
                    expect([refusal.message, ...errors.mock.calls.map(String)].join()).toContain(folderOf(mount));
                });
                expect(schemaVersionAt(registryPath(root))).toBe(1);

                await pass(root);

                expect(sharesIn(mount)).toEqual({ 'to-member': [BEN.id] });
            } finally {
                logged.mockRestore();
                errors.mockRestore();
            }
        },
    );

    // No migration answers "not converted" to the accounts today. One a later conversion adds must not pass as skipped.
    test('with the accounts in hand, a database that answers "not converted" is a failure', async () => {
        const root = dataRoot('not-converted');
        const calendar = calendarDbPath(root, 'home', ANNA.id);
        writeAccounts(root, ACCOUNTS);
        writeOldCalendar(calendar, []);
        writeOldRegistry(root);
        const emptying = spyOn(CALENDAR_DB_CONFIG.migrations[2], 'up').mockImplementation(() => {
            throw new NotConvertedError();
        });
        const logged = quiet('log');
        const warned = quiet('warn');
        const errors = quiet('error');

        try {
            const refusal = await rejectionOf(pass(root));

            expect(refusal.message).toContain('1 database');
            expect(errors.mock.calls.some((call) => String(call[0]).includes(calendar))).toBe(true);
            expect(schemaVersionAt(calendar)).toBe(2);
            expect(schemaVersionAt(registryPath(root))).toBe(1);
        } finally {
            emptying.mockRestore();
            logged.mockRestore();
            warned.mockRestore();
            errors.mockRestore();
        }
    });
});

describe('the update pass that stops halfway', () => {
    // eigen.db is written at 1 before the first conversion, so converted homes beside a missing mark never follow.
    test('with no eigen.db at the start, a run that fails leaves it at 1 and the next run converts the rest with the accounts', async () => {
        const root = dataRoot('stops-halfway');
        const first = mountDbPath(root, 'home', ANNA.id);
        const second = mountDbPath(root, 'home', BEN.id);
        writeAccounts(root, ACCOUNTS);
        writeOldMount(first, { 'to-member': [share(BEN.email)] });
        mkdirSync(dirname(second), { recursive: true });
        writeFileSync(second, 'these bytes are no database');
        const logged = quiet('log');
        const errors = quiet('error');

        try {
            await rejectionOf(pass(root));

            expect(sharesIn(first)).toEqual({ 'to-member': [BEN.id] });
            expect(schemaVersionAt(registryPath(root))).toBe(1);

            rmSync(second);
            writeOldMount(second, { 'to-member': [share(ANNA.email)], 'to-leftover': [share('gone@test.eigen.is')] });
            const warned = quiet('warn');
            const before = stateOf(first);
            try {
                await pass(root);
            } finally {
                warned.mockRestore();
            }

            expect(sharesIn(second)).toEqual({ 'to-member': [ANNA.id] });
            expect(stateOf(first)).toBe(before);
            expect(schemaVersionAt(registryPath(root))).toBe(2);
        } finally {
            logged.mockRestore();
            errors.mockRestore();
        }
    });
});

describe('the update pass and a home an unfinished restore holds shut', () => {
    const owner = id('heldshut', 'G');

    afterAll(() => clearHomeRestoring(owner));

    test('it converts the folder in place and the copy where they lie, and the home answers 503 as before', async () => {
        const root = dataRoot('held-shut');
        const aside = `${owner}${PRE_RESTORE_SUFFIX}20260101-000000`;
        const parked = `${owner}${FAILED_RESTORE_SUFFIX}20260101-000000`;
        const inPlace = mountDbPath(root, 'home', owner);
        const copy = mountDbPath(root, 'home', aside);
        const failed = mountDbPath(root, 'home', parked);
        writeAccounts(root, ACCOUNTS);
        writeOldMount(inPlace, { 'to-member': [share(ANNA.email)] });
        writeOldMount(copy, { 'to-member': [share(ANNA.email)] });
        // The name the unfinished folder would be parked under is taken, so the restart cannot put the copy back.
        writeOldMount(failed, { 'to-member': [share(ANNA.email)] });
        writeOldRegistry(root);
        const staging = buildRestoreStagingDir(join(root, 'home', owner), 'job-cut-off');
        mkdirSync(staging, { recursive: true });
        writeFileSync(
            join(staging, 'restoring.json'),
            JSON.stringify({ ownerId: owner, preRestoreName: aside, parkName: parked }),
        );
        const staged = mountDbPath(root, 'home', '.restore-job-cut-off');
        writeOldMount(staged, { 'to-member': [share(ANNA.email)] });
        const errors = quiet('error');
        const logged = quiet('log');

        try {
            await onDataRoot(root, recoverRestoresAfterRestart);
            await pass(root);
        } finally {
            errors.mockRestore();
            logged.mockRestore();
        }

        expect(schemaVersionAt(registryPath(root))).toBe(2);
        expect(sharesIn(inPlace)).toEqual({ 'to-member': [ANNA.id] });
        expect(sharesIn(copy)).toEqual({ 'to-member': [ANNA.id] });
        expect(schemaVersionAt(failed)).toBe(9);
        expect(schemaVersionAt(staged)).toBe(9);
        expect(existsSync(join(staging, 'restoring.json'))).toBe(true);
        const refusal = await rejectionOf(openHome(owner));
        expect(refusal).toBeInstanceOf(ApiError);
        expect(refusal.message).toBe('Restore in progress');
    });
});

describe('the update pass and the mail domain', () => {
    restoreEnvAfterEach(['MAIL_DOMAIN']);

    test('outside production too, a MAIL_DOMAIN unlike the recorded one stops it before anything is written', async () => {
        await ensureServer();
        const root = dataRoot('mail-domain');
        const mount = mountDbPath(root, 'home', ANNA.id);
        const calendar = calendarDbPath(root, 'home', ANNA.id);
        writeAccounts(root, ACCOUNTS);
        writeOldMount(mount, { 'to-member': [share(BEN.email)] }, { budget: [] });
        writeOldCalendar(calendar, [TEAM]);
        const before = [mount, calendar].map(stateOf);
        process.env['MAIL_DOMAIN'] = 'renamed.example';

        const refusal = await rejectionOf(pass(root));

        expect(refusal.message).toContain('MAIL_DOMAIN is renamed.example');
        expect(refusal.message).toContain('test.eigen.is');
        expect([mount, calendar].map(stateOf)).toEqual(before);
        expect(schemaVersionAt(mount)).toBe(9);
        expect(schemaVersionAt(calendar)).toBe(2);
        expect(existsSync(registryPath(root))).toBe(false);
    });
});
