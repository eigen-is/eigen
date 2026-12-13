// An admin reads one UTC day of the security log: each line that parses, with its time as a Date, the count of lines
// that don't, and at most the last SECURITY_LOG_READ_MAX lines of the kind asked for. Every read is itself a line,
// written before the day is read, and a refused one writes nothing.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import type { SecurityLogDay } from '@workspace/lib/types/security-log';
import { and, eq } from 'drizzle-orm';
import { member as memberSchema } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { getServerDataPath, SERVER_FILES } from '../../lib/config/paths';
import { getServerConfig } from '../../lib/config/server-config';
import { getServerSettings } from '../../lib/config/server-settings';
import { SECURITY_LOG_READ_MAX } from '../../lib/security-log/security-log';
import { securityLogDayFile, securityLogLines, securityLogLinesSince, today } from '../security-log-test-helpers';
import type { TestContext, TestUser } from '../setup';
import { assertRevivedJson, call, createTestGuest, createTestUser, getTestContext } from '../setup';

const AT = '2032-03-04T10:00:00.000Z';
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const started = (version: string) => JSON.stringify({ at: AT, kind: 'started', version });
const failed = (ip: string) =>
    JSON.stringify({ at: AT, kind: 'sign-in', via: 'mail', outcome: 'failed', reason: 'no-account', ip });
const adminLine = JSON.stringify({ at: AT, kind: 'admin', by: 'cli', action: 'server.setup-link-created' });

describe('reading a day of the security log', () => {
    let ctx: TestContext;
    let admin: TestUser;
    // Kept days well before today, so no other file's lines land in them.
    const days: string[] = [];

    function membership(userId: string) {
        const orgId = getServerConfig()?.orgId ?? '';
        return and(eq(memberSchema.userId, userId), eq(memberSchema.organizationId, orgId));
    }

    function dayWith(lines: string[]): string {
        const day = daysAgo(days.length + 20);
        days.push(day);
        mkdirSync(getServerDataPath(SERVER_FILES.securityLog), { recursive: true });
        writeFileSync(securityLogDayFile(day), lines.map((line) => `${line}\n`).join(''));
        return day;
    }

    function read(user: TestUser, day: string, kind?: string): Promise<Response> {
        return call(user, 'GET', `/settings/security-log/${day}${kind ? `?kind=${kind}` : ''}`);
    }

    beforeAll(async () => {
        ctx = await getTestContext();
        admin = await createTestUser('ada-reads-log@test.eigen.is', 'testpassword123', 'Ada Reader');
        await getAuthDrizzleDb().update(memberSchema).set({ role: 'admin' }).where(membership(admin.id));
    });

    afterAll(async () => {
        await getAuthDrizzleDb().update(memberSchema).set({ role: 'member' }).where(membership(admin.id));
        for (const day of days) rmSync(securityLogDayFile(day), { force: true });
    });

    test('the owner and an admin read a day, each line with its time as a Date', async () => {
        const day = dayWith([started('1.0.0'), failed('192.0.2.7')]);
        for (const reader of [ctx.alice.user, admin]) {
            const answer = await assertRevivedJson<SecurityLogDay>(await read(reader, day));
            expect(answer.lines.map((line) => line.kind)).toEqual(['started', 'sign-in']);
            expect(answer.lines[0]?.at).toEqual(new Date(AT));
            expect(answer).toMatchObject({ skipped: 0, matched: 2, failingSinceAt: null });
        }
    });

    test('a member and a guest are refused, and a refused read writes nothing', async () => {
        const day = dayWith([started('1.0.0')]);
        const guest = await createTestGuest('Log Guest');
        const before = securityLogLines().length;
        expect((await read(ctx.bob.user, day)).status).toBe(403);
        expect((await read(guest, day)).status).toBe(403);
        expect(securityLogLinesSince(before, { action: 'security-log.read' })).toEqual([]);
    });

    test('a day without a file, such as one swept or still to come, is an empty day', async () => {
        const { logDays } = getServerSettings().security;
        for (const day of [daysAgo(85), daysAgo(logDays + 1), daysAgo(-1), '1970-01-01', '9999-12-31']) {
            const answer = await assertRevivedJson<SecurityLogDay>(await read(admin, day));
            expect(answer).toEqual({ lines: [], skipped: 0, matched: 0, failingSinceAt: null });
        }
    });

    test('a day that is not YYYY-MM-DD, or a path, is refused', async () => {
        for (const day of ['2032-1-1', '..%2F..%2Fsettings', '2032-01-01.jsonl']) {
            expect((await read(admin, day)).status).toBe(422);
        }
        expect((await read(admin, daysAgo(30), 'everything')).status).toBe(422);
    });

    test('a day that is no date on the calendar is refused before the read is written', async () => {
        const before = securityLogLines().length;
        for (const day of ['2026-02-30', '2032-13-45']) {
            expect((await read(admin, day)).status).toBe(422);
        }
        expect(securityLogLinesSince(before, { action: 'security-log.read' })).toEqual([]);
    });

    test('a line that does not parse, such as a torn one, is skipped and counted', async () => {
        const day = dayWith([
            started('1.0.0'),
            '{"at":"2032-03-04T10:00:00.000Z","kind":"sign-in","via":"ma',
            'not json',
            started('2.0.0'),
        ]);
        const answer = await assertRevivedJson<SecurityLogDay>(await read(admin, day));
        expect(answer.lines.map((line) => (line.kind === 'started' ? line.version : line.kind))).toEqual([
            '1.0.0',
            '2.0.0',
        ]);
        expect(answer.skipped).toBe(2);
    });

    // Past twice the bound, so the reader has dropped an older half on the way.
    test('a day of more lines than the bound answers its last lines and says it is cut', async () => {
        const total = 2 * SECURITY_LOG_READ_MAX + 3;
        const day = dayWith(Array.from({ length: total }, (_, i) => started(String(i))));
        const answer = await assertRevivedJson<SecurityLogDay>(await read(admin, day));
        expect(answer.matched).toBe(total);
        expect(answer.lines).toHaveLength(SECURITY_LOG_READ_MAX);
        expect(answer.lines[0]).toMatchObject({ version: String(total - SECURITY_LOG_READ_MAX) });
        expect(answer.lines.at(-1)).toMatchObject({ version: String(total - 1) });
    });

    test('a kind finds the admin lines behind a flood of failures', async () => {
        const flood = Array.from({ length: SECURITY_LOG_READ_MAX + 10 }, (_, i) => failed(`192.0.2.${i % 250}`));
        const day = dayWith([adminLine, ...flood]);
        const all = await assertRevivedJson<SecurityLogDay>(await read(admin, day));
        expect(all.lines.some((line) => line.kind === 'admin')).toBe(false);
        const admins = await assertRevivedJson<SecurityLogDay>(await read(admin, day, 'admin'));
        expect(admins).toMatchObject({
            matched: 1,
            lines: [{ kind: 'admin', action: 'server.setup-link-created' }],
        });
    });

    test('each read writes one line with its reader and day, which a read of today already holds', async () => {
        const day = dayWith([started('1.0.0')]);
        const before = securityLogLines().length;
        await read(admin, day);
        expect(securityLogLinesSince(before, { action: 'security-log.read', by: admin.id })).toEqual([
            { at: expect.any(String), kind: 'admin', by: admin.id, action: 'security-log.read', day },
        ]);
        const answer = await assertRevivedJson<SecurityLogDay>(await read(admin, today(), 'admin'));
        expect(answer.lines.at(-1)).toMatchObject({ by: admin.id, action: 'security-log.read', day: today() });
    });

    test('every read of a day writes a line, the same tab again included', async () => {
        const day = dayWith([started('1.0.0')]);
        const before = securityLogLines().length;
        await read(admin, day);
        await read(admin, day);
        await read(admin, day, 'admin');
        await read(ctx.alice.user, day);
        const reads = securityLogLinesSince(before, { action: 'security-log.read' });
        expect(reads.map((line) => [line['by'], line['day']])).toEqual([
            [admin.id, day],
            [admin.id, day],
            [admin.id, day],
            [ctx.alice.user.id, day],
        ]);
    });
});
