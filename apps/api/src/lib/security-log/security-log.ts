// The server's security log: one JSON line per event in a file per UTC day in the server's data folder, such as a
// failed mail sign-in or a boot. Every part that logs, such as protocol sign-in, writes through writeSecurityLog,
// which never throws, so a log that cannot be written never stops a sign-in, and an admin's settings save is written as
// what it changed. Sign-ins and a person's own changes are capped per account and kind a day, and the scheduler's
// daily sweep deletes the days past the retention.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isRecord } from '@workspace/lib/guards';
import type { Reference } from '@workspace/lib/types/owner';
import type {
    SecurityLogAdminAction,
    SecurityLogAdminChange,
    SecurityLogCounted,
    SecurityLogEvent,
    SecurityLogLine,
    SettingChanges,
    SignInMethod,
} from '@workspace/lib/types/security-log';
import { getServerDataPath, SERVER_FILES } from '../config/paths';

export const SECURITY_LOG_DAYS = 90;
// A full counter writes one cap-reached line, then none until the next UTC day.
// Failures that name no account, shared by everyone: a channel's addresses no account has, or one kind of web refusal.
export const UNKNOWN_ADDRESS_FAILURES_PER_DAY = 5000;
// One account's sign-ins of one kind: failed on the web, failed over mail or DAV, or signed in.
export const ACCOUNT_SIGN_INS_PER_DAY = 500;
// One account's own changes of one kind, far above what a person does by hand.
export const OWN_CHANGES_PER_DAY = 100;
// Every string is cut to this many characters, so a crafted header cannot grow a line.
export const FIELD_MAX = 256;

const REPORT_EVERY_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;

type Counter = { counted: SecurityLogCounted; who?: Reference; provider?: string; cap: number };

// The shared counter of a web refusal that names no account, by how it signed in. An invitation's sign-in is never
// written as failed.
const UNNAMED_WEB_FAILURES: Record<Exclude<SignInMethod, 'sso'>, SecurityLogCounted> = {
    password: 'web-failed',
    invite: 'web-failed',
    'guest-code': 'guest-failed',
    totp: 'second-step-failed',
    'backup-code': 'second-step-failed',
};

// The UTC day the counts are for, and each counter's lines that day. Every counter but a few shared ones is an
// account's, so the map stays as small as the server's accounts.
let countedDay = '';
const counted = new Map<string, number>();

// When the console last heard of a failed write, and how many failed since.
let reportedAt: number | null = null;
let unreported = 0;

export function writeSecurityLog(event: SecurityLogEvent): void {
    try {
        const at = new Date();
        const day = at.toISOString().slice(0, 10);
        const written = underCap(event, day);
        if (!written) return;
        const dir = getServerDataPath(SERVER_FILES.securityLog);
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const line: SecurityLogLine = { at, ...written };
        fs.appendFileSync(path.join(dir, `${day}.jsonl`), `${JSON.stringify(line, bound)}\n`, { mode: 0o600 });
    } catch (error) {
        reportFailure(error);
    }
}

// An action of an admin, the owner, ./eigen or the setup link's holder, once it went through.
export function logAdmin(by: SecurityLogAdminAction['by'], change: SecurityLogAdminChange): void {
    writeSecurityLog({ kind: 'admin', by, ...change });
}

// Keeps the SECURITY_LOG_DAYS whole days before today, so every line stays at least that long. The archives keep
// their own copies, so nothing is set aside first.
export function sweepSecurityLog(): void {
    const dir = getServerDataPath(SERVER_FILES.securityLog);
    if (!fs.existsSync(dir)) return;
    const oldest = new Date(Date.now() - SECURITY_LOG_DAYS * DAY_MS).toISOString().slice(0, 10);
    for (const name of fs.readdirSync(dir)) {
        const day = DAY_FILE.exec(name)?.[1];
        if (day !== undefined && day < oldest) fs.rmSync(path.join(dir, name), { force: true });
    }
}

// What a save changed, leaf by leaf as dot paths. Only a boolean, a number or a cleared value is kept, so no text, such
// as a secret or a mail's body, reaches the log.
export function settingChanges(before: unknown, after: unknown): SettingChanges {
    return changedLeaves(before, after, '');
}

// The event while its counter has room, one cap-reached line in the slot after the last, then nothing.
function underCap(event: SecurityLogEvent, day: string): SecurityLogEvent | null {
    const counter = counterOf(event);
    if (!counter) return event;
    if (day !== countedDay) {
        countedDay = day;
        counted.clear();
    }
    const key = `${counter.counted}:${counter.who ?? counter.provider ?? ''}`;
    const count = (counted.get(key) ?? 0) + 1;
    counted.set(key, count);
    if (count <= counter.cap) return event;
    return count === counter.cap + 1 ? { kind: 'cap-reached', ...counter } : null;
}

// Each account counts apart for each kind of line, so a flood against one account, the attacker's own included, or
// of one kind of change hides nothing else. A failure that names no account shares its counter with its kind only, so
// a flood of made-up addresses hides no SSO callback, guest's code or 2FA code.
function counterOf(event: SecurityLogEvent): Counter | null {
    if (event.kind === 'own-change') return { counted: event.change, who: event.who, cap: OWN_CHANGES_PER_DAY };
    if (event.kind !== 'sign-in') return null;
    if (event.outcome !== 'failed') return { counted: 'web-signed-in', who: event.who, cap: ACCOUNT_SIGN_INS_PER_DAY };
    if (event.who) {
        const counted = event.via === 'web' ? 'web-failed' : 'protocol-failed';
        return { counted, who: event.who, cap: ACCOUNT_SIGN_INS_PER_DAY };
    }
    if (event.via !== 'web') return { counted: 'protocol-failed', cap: UNKNOWN_ADDRESS_FAILURES_PER_DAY };
    // Only a configured provider is named, so the SSO counters stay as few as the providers.
    if (event.method === 'sso') {
        return { counted: 'sso-failed', provider: event.provider, cap: UNKNOWN_ADDRESS_FAILURES_PER_DAY };
    }
    return { counted: UNNAMED_WEB_FAILURES[event.method], cap: UNKNOWN_ADDRESS_FAILURES_PER_DAY };
}

function changedLeaves(before: unknown, after: unknown, at: string): SettingChanges {
    // A group set or cleared whole, such as a first S3 config, is listed leaf by leaf too.
    if (isRecord(before) || isRecord(after)) {
        const was = isRecord(before) ? before : {};
        const is = isRecord(after) ? after : {};
        const keys = new Set([...Object.keys(was), ...Object.keys(is)]);
        const leaves = [...keys].map((key) => changedLeaves(was[key], is[key], at ? `${at}.${key}` : key));
        return Object.assign({}, ...leaves);
    }
    if (isDeepStrictEqual(before, after)) return {};
    const value = after ?? null;
    return { [at]: typeof value === 'boolean' || typeof value === 'number' || value === null ? value : 'changed' };
}

function bound(_key: string, value: unknown): unknown {
    return typeof value === 'string' ? cut(value) : value;
}

// No CR, LF, line or paragraph separator, escape sequence or bidi control survives, so no terminal, viewer or JSON
// reader splits a line or shows it reversed.
function cut(value: string): string {
    const points = [...value.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu, '')];
    return points.length > FIELD_MAX ? `${points.slice(0, FIELD_MAX).join('')}…` : points.join('');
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
