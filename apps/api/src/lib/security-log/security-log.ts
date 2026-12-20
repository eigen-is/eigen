// The server's security log: one JSON line per event in a file per UTC day in the server's data folder, such as a
// failed mail sign-in or a boot. Every part that logs, such as protocol sign-in, writes through writeSecurityLog,
// which never throws, so a log that cannot be written never stops a sign-in, and an admin's settings save is written as
// what it changed. Sign-ins and a person's own changes are capped per account and kind a day, the settings route reads
// one day back for Admin, and the scheduler's daily sweep deletes the days past the retention. The failed sign-ins are
// also counted, cap or not, for the monitor's metrics.

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline';
import { isDeepStrictEqual } from 'node:util';
import { isRecord } from '@workspace/lib/guards';
import type {
    SecurityLogAdminChange,
    SecurityLogDay,
    SecurityLogEvent,
    SecurityLogKind,
    SecurityLogLine,
    SettingChanges,
} from '@workspace/lib/types/security-log';
import { truncateText } from '@workspace/lib/validation';
import { getServerDataPath, SERVER_FILES } from '../config/paths';
import { getServerSettings } from '../config/server-settings';
import type { User } from '../user';
import { referenceOfUser } from '../user/references';

// A full counter writes one cap-reached line, then none until the next UTC day.
// Failures that name no account, shared by everyone of one way of signing in, such as mail or web passwords.
export const UNKNOWN_ADDRESS_FAILURES_PER_DAY = 5000;
// One account's sign-ins of one way and one outcome, such as failed web passwords or wrong 2FA codes.
export const ACCOUNT_SIGN_INS_PER_DAY = 500;
// One account's own changes of one kind, far above what a person does by hand.
export const OWN_CHANGES_PER_DAY = 100;
// Every string is cut to this many characters, so a crafted header cannot grow a line.
export const FIELD_MAX_LENGTH = 256;
// A read answers at most this many lines, the last of the day, so a flood makes no huge answer.
export const SECURITY_LOG_READ_MAX = 5000;

const REPORT_EVERY_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;

type Counter = Omit<Extract<SecurityLogEvent, { kind: 'cap-reached' }>, 'kind'>;
type SignInVia = Extract<SecurityLogEvent, { kind: 'sign-in' }>['via'];

// The UTC day the counts are for, and each counter's lines that day. Every counter but a few shared ones is an
// account's, so the map stays as small as the server's accounts.
let countedDay = '';
const counted = new Map<string, number>();

// When the console last heard of a failed write, and how many failed since.
let reportedAt: number | null = null;
let unreported = 0;
// When this process's writes began to fail, until the next one that lands.
let failingSince: Date | null = null;
// Since this process started, as a Prometheus counter is: a restart starts it at zero.
const failedSignIns: Record<SignInVia, number> = { web: 0, mail: 0, dav: 0 };

export function writeSecurityLog(event: SecurityLogEvent): void {
    if (event.kind === 'sign-in' && event.outcome === 'failed') failedSignIns[event.via] += 1;
    try {
        const at = new Date();
        const day = at.toISOString().slice(0, 10);
        const written = underCap(event, day);
        if (!written) return;
        const dir = getServerDataPath(SERVER_FILES.securityLog);
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const line: SecurityLogLine = { at, ...written };
        fs.appendFileSync(path.join(dir, `${day}.jsonl`), `${JSON.stringify(line, bound)}\n`, { mode: 0o600 });
        failingSince = null;
    } catch (error) {
        failingSince ??= new Date();
        reportFailure(error);
    }
}

export function getFailedSignIns(): Readonly<Record<SignInVia, number>> {
    return failedSignIns;
}

// An action of an admin, the owner, ./eigen or the setup link's holder, once it went through.
export function logAdmin(by: User | 'cli' | 'setup', change: SecurityLogAdminChange): void {
    writeSecurityLog({ kind: 'admin', by: typeof by === 'string' ? by : referenceOfUser(by), ...change });
}

// The day's lines of one kind, or of every kind, read line by line so a flood is never held whole: once twice the bound
// is kept, the older half goes. A torn line, such as one a full disk cut, is counted and left out.
export async function readSecurityLogDay(day: string, kind?: SecurityLogKind): Promise<SecurityLogDay> {
    const file = path.join(getServerDataPath(SERVER_FILES.securityLog), `${day}.jsonl`);
    let lines: SecurityLogLine[] = [];
    let skipped = 0;
    let matched = 0;
    if (fs.existsSync(file)) {
        for await (const text of readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity })) {
            let line: SecurityLogLine;
            try {
                const parsed: { at: string } & SecurityLogEvent = JSON.parse(text);
                line = { ...parsed, at: new Date(parsed.at) };
            } catch {
                skipped += 1;
                continue;
            }
            if (kind && line.kind !== kind) continue;
            matched += 1;
            lines.push(line);
            if (lines.length === 2 * SECURITY_LOG_READ_MAX) lines = lines.slice(SECURITY_LOG_READ_MAX);
        }
    }
    return { lines: lines.slice(-SECURITY_LOG_READ_MAX), skipped, matched, failingSinceAt: failingSince };
}

// Keeps the owner's number of whole days before today, so every line stays at least that long. The archives keep
// their own copies, so nothing is set aside first.
export function sweepSecurityLog(): void {
    const dir = getServerDataPath(SERVER_FILES.securityLog);
    if (!fs.existsSync(dir)) return;
    const oldest = new Date(Date.now() - getServerSettings().security.logDays * DAY_MS).toISOString().slice(0, 10);
    for (const name of fs.readdirSync(dir)) {
        const day = DAY_FILE.exec(name)?.[1];
        if (day !== undefined && day < oldest) fs.rmSync(path.join(dir, name), { force: true });
    }
}

// What a save changed, leaf by leaf as dot paths. Only a boolean, a number or a cleared value is kept, so no text, such
// as a secret or a mail's body, reaches the log.
export function settingChanges(before: unknown, after: unknown, at = ''): SettingChanges {
    // A group set or cleared whole, such as a first S3 config, is listed leaf by leaf too.
    if (isRecord(before) || isRecord(after)) {
        const was = isRecord(before) ? before : {};
        const is = isRecord(after) ? after : {};
        const keys = new Set([...Object.keys(was), ...Object.keys(is)]);
        const leaves = [...keys].map((key) => settingChanges(was[key], is[key], at ? `${at}.${key}` : key));
        return Object.assign({}, ...leaves);
    }
    if (isDeepStrictEqual(before, after)) return {};
    const value = after ?? null;
    return { [at]: typeof value === 'boolean' || typeof value === 'number' || value === null ? value : 'changed' };
}

// The event while its counter has room, one cap-reached line in the slot after the last, then nothing.
function underCap(event: SecurityLogEvent, day: string): SecurityLogEvent | null {
    if (day !== countedDay) {
        countedDay = day;
        counted.clear();
    }
    const counter = counterOf(event);
    if (!counter) return event;
    const key = `${counter.counted}:${counter.who ?? counter.provider ?? ''}`;
    const count = (counted.get(key) ?? 0) + 1;
    counted.set(key, count);
    if (count <= counter.cap) return event;
    return count === counter.cap + 1 ? { kind: 'cap-reached', ...counter } : null;
}

// Each account counts apart for each way of signing in and each outcome, and for each kind of own change, so a flood
// of one, the attacker's own included, hides nothing else. A failure that names no account shares its counter with
// its kind only, so a flood of made-up addresses hides no SSO callback, guest's code or 2FA code.
function counterOf(event: SecurityLogEvent): Counter | null {
    if (event.kind === 'own-change') return { counted: event.change, who: event.who, cap: OWN_CHANGES_PER_DAY };
    if (event.kind !== 'sign-in') return null;
    const counted =
        event.via === 'web' ? (`web-${event.method}-${event.outcome}` as const) : (`${event.via}-failed` as const);
    if (event.who) return { counted, who: event.who, cap: ACCOUNT_SIGN_INS_PER_DAY };
    // Only a configured provider is named, so the SSO counters stay as few as the providers.
    const provider = 'provider' in event ? event.provider : undefined;
    return { counted, provider, cap: UNKNOWN_ADDRESS_FAILURES_PER_DAY };
}

function bound(_key: string, value: unknown): unknown {
    return typeof value === 'string' ? cut(value) : value;
}

// No CR, LF, line or paragraph separator, escape sequence or bidi control survives, so no terminal, viewer or JSON
// reader splits a line or shows it reversed.
function cut(value: string): string {
    const line = value.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu, '');
    return line.length > FIELD_MAX_LENGTH ? `${truncateText(line, FIELD_MAX_LENGTH)}…` : line;
}

// The first failure, then at most one report an hour, which counts the lines lost since the last.
function reportFailure(error: unknown): void {
    unreported += 1;
    const now = Date.now();
    if (reportedAt !== null && now - reportedAt < REPORT_EVERY_MS) return;
    console.error(`[security-log] ${unreported} line(s) not written since the last report:`, error);
    reportedAt = now;
    unreported = 0;
}
