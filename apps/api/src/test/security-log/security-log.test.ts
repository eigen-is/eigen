import { afterEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { testRef } from '@workspace/lib/test/reference';
import type { SecurityLogEvent, SignInMethod } from '@workspace/lib/types/security-log';
import { getServerDataPath, SERVER_FILES } from '../../lib/config/paths';
import { getServerSettings, updateServerSettings } from '../../lib/config/server-settings';
import {
    ACCOUNT_SIGN_INS_PER_DAY,
    FIELD_MAX_LENGTH,
    getFailedSignIns,
    OWN_CHANGES_PER_DAY,
    readSecurityLogDay,
    sweepSecurityLog,
    UNKNOWN_ADDRESS_FAILURES_PER_DAY,
    writeSecurityLog,
} from '../../lib/security-log/security-log';
import { securityLogDayFile, securityLogLines, securityLogText } from '../security-log-test-helpers';

// Each test sets a day of its own, so its file and the day's counters hold only its lines.
afterEach(() => setSystemTime());

function member() {
    return testRef(crypto.randomUUID().replaceAll('-', ''));
}

function failedProtocol(who?: ReturnType<typeof member>): SecurityLogEvent {
    return { kind: 'sign-in', via: 'mail', outcome: 'failed', reason: 'app-password-needed', who, ip: '192.0.2.1' };
}

function signedIn(who: ReturnType<typeof member>): SecurityLogEvent {
    return { kind: 'sign-in', via: 'web', method: 'password', outcome: 'ok', who, ip: '192.0.2.1', browser: 'Firefox' };
}

function ownChange(
    who: ReturnType<typeof member>,
    change: 'app-password-deleted' | 'two-factor-off',
): SecurityLogEvent {
    const line = { kind: 'own-change', who, ip: '192.0.2.1', browser: null } as const;
    return change === 'two-factor-off' ? { ...line, change } : { ...line, change, keyId: 'key' };
}

function failedWeb(who?: ReturnType<typeof member>, browser = 'Firefox'): SecurityLogEvent {
    return {
        kind: 'sign-in',
        via: 'web',
        method: 'password',
        outcome: 'failed',
        reason: 'INVALID_EMAIL_OR_PASSWORD',
        who,
        ip: '192.0.2.1',
        browser,
    };
}

// A refused web sign-in that names no account, such as an SSO callback or a guest's code.
function refusedUnnamed(method: SignInMethod, provider?: string): SecurityLogEvent {
    const line = { kind: 'sign-in', via: 'web', method, outcome: 'failed', ip: '192.0.2.1', browser: null } as const;
    return { ...line, reason: 'refused', ...(provider && { provider }) };
}

describe('the security log', () => {
    test('writes each event as one JSON line in the file of its UTC day', () => {
        setSystemTime(new Date('2031-01-10T12:00:00Z'));
        const who = member();
        writeSecurityLog(failedProtocol(who));
        writeSecurityLog({ kind: 'started', version: '9.9.9' });
        expect(securityLogText('2031-01-10').split('\n')).toHaveLength(3);
        expect(securityLogLines('2031-01-10')).toEqual([
            { at: '2031-01-10T12:00:00.000Z', ...failedProtocol(who) },
            { at: '2031-01-10T12:00:00.000Z', kind: 'started', version: '9.9.9' },
        ]);
    });

    test('a line just before and one just after midnight UTC land in two files', () => {
        setSystemTime(new Date('2031-01-11T23:59:59.999Z'));
        writeSecurityLog({ kind: 'started', version: 'before' });
        setSystemTime(new Date('2031-01-12T00:00:00.000Z'));
        writeSecurityLog({ kind: 'started', version: 'after' });
        expect(securityLogLines('2031-01-11').map((line) => line['version'])).toEqual(['before']);
        expect(securityLogLines('2031-01-12').map((line) => line['version'])).toEqual(['after']);
    });

    test('cuts a field past 256 characters and removes control characters', () => {
        setSystemTime(new Date('2031-01-13T12:00:00Z'));
        const long = `${'é'.repeat(FIELD_MAX_LENGTH)}tail`;
        writeSecurityLog(failedWeb(undefined, long));
        writeSecurityLog(failedWeb(undefined, 'Evil\r\n{"kind":"admin"}\u001b[31m'));
        const [cut, clean] = securityLogLines('2031-01-13');
        expect(cut?.['browser']).toBe(`${'é'.repeat(FIELD_MAX_LENGTH)}…`);
        expect(clean?.['browser']).toBe('Evil{"kind":"admin"}[31m');
        expect(securityLogText('2031-01-13').split('\n')).toHaveLength(3);
    });

    test('a character above U+FFFF that the cut would split is left out whole', () => {
        setSystemTime(new Date('2031-01-27T12:00:00Z'));
        const smile = String.fromCodePoint(0x1f600);
        writeSecurityLog(failedWeb(undefined, `${'a'.repeat(FIELD_MAX_LENGTH - 1)}${smile}${smile}`));
        expect(securityLogLines('2031-01-27')[0]?.['browser']).toBe(`${'a'.repeat(FIELD_MAX_LENGTH - 1)}…`);
    });

    test('removes line and paragraph separators and bidi controls, so no reader splits or reverses a line', () => {
        setSystemTime(new Date('2031-01-21T12:00:00Z'));
        const hidden = [0x2028, 0x2029, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069];
        writeSecurityLog(failedWeb(undefined, `a${String.fromCharCode(...hidden)}b`));
        expect(securityLogLines('2031-01-21')[0]?.['browser']).toBe('ab');
        for (const code of hidden) expect(securityLogText('2031-01-21')).not.toContain(String.fromCharCode(code));
    });

    test('stops failures of addresses no account has at one shared cap a channel, with one cap-reached line', () => {
        setSystemTime(new Date('2031-01-14T12:00:00Z'));
        const before = getFailedSignIns().mail;
        for (let i = 0; i < UNKNOWN_ADDRESS_FAILURES_PER_DAY + 10; i++) writeSecurityLog(failedProtocol());
        // The monitor's counter goes on where the log stops.
        expect(getFailedSignIns().mail - before).toBe(UNKNOWN_ADDRESS_FAILURES_PER_DAY + 10);
        writeSecurityLog(failedWeb());
        const lines = securityLogLines('2031-01-14');
        expect(lines).toHaveLength(UNKNOWN_ADDRESS_FAILURES_PER_DAY + 2);
        expect(lines.at(-2)).toEqual({
            at: '2031-01-14T12:00:00.000Z',
            kind: 'cap-reached',
            counted: 'mail-failed',
            cap: UNKNOWN_ADDRESS_FAILURES_PER_DAY,
        });
        expect(lines.at(-1)).toMatchObject({ kind: 'sign-in', via: 'web', outcome: 'failed' });
    });

    test("a flood of made-up addresses hides no SSO, guest's code or used-up 2FA refusal", () => {
        setSystemTime(new Date('2031-01-23T12:00:00Z'));
        for (let i = 0; i < UNKNOWN_ADDRESS_FAILURES_PER_DAY + 10; i++) writeSecurityLog(failedWeb());
        for (const method of ['sso', 'guest-code', 'totp', 'backup-code'] as const) {
            writeSecurityLog(refusedUnnamed(method, method === 'sso' ? 'acme' : undefined));
        }
        const lines = securityLogLines('2031-01-23');
        expect(lines.at(-5)).toMatchObject({ kind: 'cap-reached', counted: 'web-password-failed' });
        expect(lines.slice(-4).map((line) => line['method'])).toEqual(['sso', 'guest-code', 'totp', 'backup-code']);
    });

    test('counts SSO refusals apart per provider, those that name none together, and names the provider when full', () => {
        setSystemTime(new Date('2031-01-24T12:00:00Z'));
        for (let i = 0; i < UNKNOWN_ADDRESS_FAILURES_PER_DAY + 10; i++)
            writeSecurityLog(refusedUnnamed('sso', 'forged'));
        for (let i = 0; i < UNKNOWN_ADDRESS_FAILURES_PER_DAY + 10; i++) writeSecurityLog(refusedUnnamed('sso'));
        writeSecurityLog(refusedUnnamed('sso', 'acme'));
        const reached = securityLogLines('2031-01-24').filter((line) => line['kind'] === 'cap-reached');
        expect(reached).toEqual([
            {
                at: expect.any(String),
                kind: 'cap-reached',
                counted: 'web-sso-failed',
                provider: 'forged',
                cap: UNKNOWN_ADDRESS_FAILURES_PER_DAY,
            },
            {
                at: expect.any(String),
                kind: 'cap-reached',
                counted: 'web-sso-failed',
                cap: UNKNOWN_ADDRESS_FAILURES_PER_DAY,
            },
        ]);
        expect(securityLogLines('2031-01-24').at(-1)).toMatchObject({ method: 'sso', provider: 'acme' });
    });

    test("counts each account's failures apart per channel, names it when full, and starts again the next UTC day", () => {
        setSystemTime(new Date('2031-01-15T12:00:00Z'));
        const who = member();
        for (const event of [failedWeb(who), failedProtocol(who)]) {
            for (let i = 0; i < ACCOUNT_SIGN_INS_PER_DAY + 5; i++) writeSecurityLog(event);
        }
        const reached = securityLogLines('2031-01-15').filter((line) => line['kind'] === 'cap-reached');
        expect(reached).toEqual([
            {
                at: expect.any(String),
                kind: 'cap-reached',
                counted: 'web-password-failed',
                who,
                cap: ACCOUNT_SIGN_INS_PER_DAY,
            },
            {
                at: expect.any(String),
                kind: 'cap-reached',
                counted: 'mail-failed',
                who,
                cap: ACCOUNT_SIGN_INS_PER_DAY,
            },
        ]);
        expect(securityLogLines('2031-01-15')).toHaveLength(2 * (ACCOUNT_SIGN_INS_PER_DAY + 1));

        setSystemTime(new Date('2031-01-16T00:00:01Z'));
        writeSecurityLog(failedWeb(who));
        expect(securityLogLines('2031-01-16')).toEqual([expect.objectContaining({ kind: 'sign-in', who })]);
    });

    test("a flood of failures against one account, even the attacker's own, hides none against another", () => {
        setSystemTime(new Date('2031-01-17T12:00:00Z'));
        const decoy = member();
        const victim = member();
        for (let i = 0; i < UNKNOWN_ADDRESS_FAILURES_PER_DAY + 1; i++) writeSecurityLog(failedWeb(decoy));
        for (let i = 0; i < UNKNOWN_ADDRESS_FAILURES_PER_DAY + 1; i++) writeSecurityLog(failedProtocol());
        for (let i = 0; i < 50; i++) writeSecurityLog(failedWeb(victim));
        expect(securityLogLines('2031-01-17').filter((line) => line['who'] === victim)).toHaveLength(50);
    });

    test("caps one account's successful sign-ins with one cap-reached line naming it", () => {
        setSystemTime(new Date('2031-01-22T12:00:00Z'));
        const busy = member();
        const other = member();
        for (let i = 0; i < ACCOUNT_SIGN_INS_PER_DAY + 10; i++) writeSecurityLog(signedIn(busy));
        writeSecurityLog(signedIn(other));
        const lines = securityLogLines('2031-01-22');
        expect(lines.filter((line) => line['who'] === busy)).toHaveLength(ACCOUNT_SIGN_INS_PER_DAY + 1);
        expect(lines.at(-2)).toEqual({
            at: '2031-01-22T12:00:00.000Z',
            kind: 'cap-reached',
            counted: 'web-password-ok',
            who: busy,
            cap: ACCOUNT_SIGN_INS_PER_DAY,
        });
        expect(lines.at(-1)).toMatchObject({ kind: 'sign-in', outcome: 'ok', who: other });
    });

    test('a flood of password-right attempts on a 2FA account hides none of its real sign-ins', () => {
        setSystemTime(new Date('2031-01-25T12:00:00Z'));
        const who = member();
        const line = { kind: 'sign-in', via: 'web', method: 'password', who, ip: '192.0.2.1', browser: null } as const;
        for (let i = 0; i < ACCOUNT_SIGN_INS_PER_DAY + 10; i++) writeSecurityLog({ ...line, outcome: 'code-needed' });
        writeSecurityLog(signedIn(who));
        const lines = securityLogLines('2031-01-25');
        expect(lines.at(-2)).toMatchObject({ kind: 'cap-reached', counted: 'web-password-code-needed', who });
        expect(lines.at(-1)).toMatchObject({ kind: 'sign-in', outcome: 'ok', who });
    });

    test("a flood of wrong passwords hides none of the account's wrong 2FA codes", () => {
        setSystemTime(new Date('2031-01-26T12:00:00Z'));
        const who = member();
        for (let i = 0; i < ACCOUNT_SIGN_INS_PER_DAY + 10; i++) writeSecurityLog(failedWeb(who));
        writeSecurityLog({
            kind: 'sign-in',
            via: 'web',
            method: 'totp',
            outcome: 'failed',
            reason: 'INVALID_CODE',
            who,
            ip: '192.0.2.1',
            browser: null,
        });
        const lines = securityLogLines('2031-01-26');
        expect(lines.at(-2)).toMatchObject({ kind: 'cap-reached', counted: 'web-password-failed', who });
        expect(lines.at(-1)).toMatchObject({ kind: 'sign-in', method: 'totp', outcome: 'failed', who });
    });

    test("stops one account's own changes of one kind at the cap with one cap-reached line, and hides no other kind", () => {
        setSystemTime(new Date('2031-01-20T12:00:00Z'));
        const hijacked = member();
        const other = member();
        for (let i = 0; i < OWN_CHANGES_PER_DAY + 10; i++)
            writeSecurityLog(ownChange(hijacked, 'app-password-deleted'));
        writeSecurityLog(ownChange(hijacked, 'two-factor-off'));
        writeSecurityLog(ownChange(other, 'app-password-deleted'));
        const lines = securityLogLines('2031-01-20');
        expect(lines.filter((line) => line['who'] === hijacked)).toHaveLength(OWN_CHANGES_PER_DAY + 2);
        expect(lines.at(-3)).toEqual({
            at: '2031-01-20T12:00:00.000Z',
            kind: 'cap-reached',
            counted: 'app-password-deleted',
            who: hijacked,
            cap: OWN_CHANGES_PER_DAY,
        });
        expect(lines.at(-2)).toMatchObject({ kind: 'own-change', who: hijacked, change: 'two-factor-off' });
        expect(lines.at(-1)).toMatchObject({ kind: 'own-change', who: other });
    });

    test('a write that fails does not throw, reports the first failure and then at most once an hour with a count', () => {
        const folder = getServerDataPath(SERVER_FILES.securityLog);
        const aside = `${folder}.aside-${crypto.randomUUID()}`;
        mkdirSync(folder, { recursive: true });
        renameSync(folder, aside);
        writeFileSync(folder, 'not a folder');
        const reported = spyOn(console, 'error').mockImplementation(() => {});
        try {
            setSystemTime(new Date('2031-01-18T12:00:00Z'));
            expect(() => writeSecurityLog(failedProtocol())).not.toThrow();
            expect(reported).toHaveBeenCalledTimes(1);
            writeSecurityLog(failedProtocol());
            setSystemTime(new Date('2031-01-18T12:59:00Z'));
            writeSecurityLog(failedProtocol());
            expect(reported).toHaveBeenCalledTimes(1);
            setSystemTime(new Date('2031-01-18T13:00:01Z'));
            writeSecurityLog(failedProtocol());
            expect(reported).toHaveBeenCalledTimes(2);
            expect(String(reported.mock.calls[1]?.[0])).toContain('3');
        } finally {
            reported.mockRestore();
            rmSync(folder);
            renameSync(aside, folder);
        }
    });

    test('a failed write marks the log as failing since then, and the next good write clears it', async () => {
        setSystemTime(new Date('2031-01-25T11:00:00Z'));
        writeSecurityLog(failedProtocol());
        expect((await readSecurityLogDay('2031-01-25')).failingSinceAt).toBeNull();
        const folder = getServerDataPath(SERVER_FILES.securityLog);
        const aside = `${folder}.aside-${crypto.randomUUID()}`;
        mkdirSync(folder, { recursive: true });
        renameSync(folder, aside);
        writeFileSync(folder, 'not a folder');
        const reported = spyOn(console, 'error').mockImplementation(() => {});
        try {
            setSystemTime(new Date('2031-01-25T12:00:00Z'));
            writeSecurityLog(failedProtocol());
            setSystemTime(new Date('2031-01-25T12:05:00Z'));
            writeSecurityLog(failedProtocol());
            expect((await readSecurityLogDay('2031-01-25')).failingSinceAt).toEqual(new Date('2031-01-25T12:00:00Z'));
        } finally {
            reported.mockRestore();
            rmSync(folder);
            renameSync(aside, folder);
        }
        writeSecurityLog(failedProtocol());
        expect((await readSecurityLogDay('2031-01-25')).failingSinceAt).toBeNull();
    });

    test('makes the folder 0700 and a day file 0600', () => {
        setSystemTime(new Date('2031-01-19T12:00:00Z'));
        writeSecurityLog(failedProtocol());
        expect(statSync(getServerDataPath(SERVER_FILES.securityLog)).mode & 0o777).toBe(0o700);
        expect(statSync(securityLogDayFile('2031-01-19')).mode & 0o777).toBe(0o600);
    });

    // A day is kept while it is one of the logDays whole days before today, so every line stays that long.
    describe('the sweep', () => {
        const folder = () => getServerDataPath(SERVER_FILES.securityLog);
        const dayFile = (day: string) => join(folder(), `${day}.jsonl`);
        const daysBefore = (days: number) =>
            new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

        afterEach(async () => {
            await updateServerSettings({ security: { logDays: 90 } });
        });

        test('by default deletes day files more than 90 days old and keeps the 90 days before today', () => {
            mkdirSync(folder(), { recursive: true });
            for (const day of ['2031-02-28', '2031-03-01', '2031-05-29', '2031-05-30']) {
                writeFileSync(dayFile(day), '{}\n');
            }
            setSystemTime(new Date('2031-05-30T08:00:00Z'));
            expect(getServerSettings().security.logDays).toBe(90);
            sweepSecurityLog();
            expect(existsSync(dayFile('2031-02-28'))).toBe(false);
            expect(existsSync(dayFile('2031-03-01'))).toBe(true);
            expect(existsSync(dayFile('2031-05-29'))).toBe(true);
            expect(existsSync(dayFile('2031-05-30'))).toBe(true);
        });

        test('lowered to 30 days, the next sweep deletes a day 40 days old and keeps one 30 days old', async () => {
            setSystemTime(new Date('2031-07-10T08:00:00Z'));
            mkdirSync(folder(), { recursive: true });
            for (const days of [40, 30]) writeFileSync(dayFile(daysBefore(days)), '{}\n');
            await updateServerSettings({ security: { logDays: 30 } });
            sweepSecurityLog();
            expect(existsSync(dayFile(daysBefore(40)))).toBe(false);
            expect(existsSync(dayFile(daysBefore(30)))).toBe(true);
        });

        test('raised to 120 days, the sweep keeps a day 100 days old', async () => {
            setSystemTime(new Date('2031-08-20T08:00:00Z'));
            mkdirSync(folder(), { recursive: true });
            for (const days of [121, 100]) writeFileSync(dayFile(daysBefore(days)), '{}\n');
            await updateServerSettings({ security: { logDays: 120 } });
            sweepSecurityLog();
            expect(existsSync(dayFile(daysBefore(121)))).toBe(false);
            expect(existsSync(dayFile(daysBefore(100)))).toBe(true);
        });

        test('the sweep leaves a file that is not a day file', () => {
            mkdirSync(folder(), { recursive: true });
            const kept = ['notes.txt', '2001-01-01.jsonl.bak', '2001-01-01.json'];
            for (const name of kept) writeFileSync(join(folder(), name), 'kept');
            setSystemTime(new Date('2031-06-01T08:00:00Z'));
            try {
                sweepSecurityLog();
                for (const name of kept) expect(existsSync(join(folder(), name))).toBe(true);
            } finally {
                for (const name of kept) rmSync(join(folder(), name), { force: true });
            }
        });
    });
});
