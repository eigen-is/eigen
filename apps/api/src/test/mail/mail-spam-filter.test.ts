import type { Mock } from 'bun:test';
import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MAILBOX_INBOX, MAILBOX_JUNK } from '@workspace/lib/constants/mailboxes';
import type { CalendarEventOccurrence } from '@workspace/lib/types/calendar';
import type { EmailSummary } from '@workspace/lib/types/mail';
import type { Notification } from '@workspace/lib/types/notification';
import { SSEventType } from '@workspace/lib/types/sse';
import { getMailDomain } from '../../lib/config/server-config';
import { restoreEnvAfterEach } from '../env-test-helpers';
import { boxDir } from '../mail-test-helpers';
import type { TestUser } from '../setup';
import { app, assertJson, authedRequest, collectSSE, createTestUser, ensureServer, eventually } from '../setup';

const RSPAMD = 'http://rspamd:11334';
const PASSWORD = 'test-rspamd-password';

type Learn = { url: string; password: string | null; body: Buffer };

let user: TestUser;
let learns: Learn[];
let fetchSpy: Mock<typeof fetch>;
// What the fake controller answers; a test swaps it for a status, a throw or a hang.
let controller: () => Promise<Response>;

restoreEnvAfterEach(['COMPOSE_PROFILES', 'RSPAMD_PASSWORD']);

beforeAll(async () => {
    await ensureServer();
    user = await createTestUser(`spam-${Date.now()}@test.eigen.is`, 'testpassword123', 'Spam Filter');
});

beforeEach(() => {
    process.env['COMPOSE_PROFILES'] = 'edge,mail,spam';
    process.env['RSPAMD_PASSWORD'] = PASSWORD;
    learns = [];
    controller = async () => new Response('{"success":true}', { status: 200 });
    const realFetch = globalThis.fetch;
    const fake = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const url = input instanceof Request ? input.url : String(input);
        if (!url.startsWith(RSPAMD)) return realFetch(input, init);
        const body = init?.body instanceof ArrayBuffer ? Buffer.from(init.body) : Buffer.alloc(0);
        learns.push({ url, password: new Headers(init?.headers).get('Password'), body });
        return controller();
    };
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(fake, { preconnect: realFetch.preconnect }));
});

afterEach(() => {
    fetchSpy.mockRestore();
});

function message(subject: string, opts: { spam?: boolean; headers?: string[]; body?: string[] } = {}): string {
    return [
        'From: sender@external.com',
        `To: ${user.email}`,
        `Subject: ${subject}`,
        `Message-ID: <${crypto.randomUUID()}@external.com>`,
        ...(opts.spam ? ['X-Eigen-Spam: Yes'] : []),
        ...(opts.headers ?? []),
        ...(opts.body ?? ['MIME-Version: 1.0', 'Content-Type: text/plain', '', `Body of ${subject}`]),
    ].join('\r\n');
}

async function deliver(raw: string): Promise<string> {
    const res = await app.handle(
        new Request(`http://localhost/mail/deliver/${user.email}`, {
            method: 'POST',
            headers: { 'Content-Type': 'message/rfc822' },
            body: new TextEncoder().encode(raw).buffer as ArrayBuffer,
        }),
    );
    expect(res.status).toBe(200);
    return res.text();
}

async function list(mailbox: string): Promise<EmailSummary[]> {
    return assertJson<EmailSummary[]>(await authedRequest(user.sessionToken, `/mail/${user.id}/mailbox/${mailbox}`));
}

async function subjectsIn(mailbox: string): Promise<string[]> {
    return (await list(mailbox)).map((m) => m.subject);
}

async function mailNotificationBodies(): Promise<string[]> {
    const rows = await assertJson<Notification[]>(await authedRequest(user.sessionToken, `/notifications/${user.id}`));
    return rows.flatMap((n) => (n.tag === 'mail:new' && n.body ? [n.body] : []));
}

function move(messageId: string, targetMailbox: string, train?: unknown): Promise<Response> {
    return authedRequest(user.sessionToken, `/mail/${user.id}/message/move`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messageId, targetMailbox, train }),
    });
}

describe('Delivery routes on the spam verdict', () => {
    test('with the filter on, spam lands in Junk without a notification and still tells the tab', async () => {
        const sse = await collectSSE(user.id);
        try {
            await deliver(message('Cheap watches', { spam: true }));
            await sse.next((event) => event.type === SSEventType.MAIL_RECEIVED && event.mail.mailbox === MAILBOX_JUNK);
        } finally {
            sse.stop();
        }
        expect(await subjectsIn('junk')).toContain('Cheap watches');
        expect(await subjectsIn('inbox')).not.toContain('Cheap watches');
        expect(await mailNotificationBodies()).not.toContain('Cheap watches');
    });

    test('with the filter on, clean mail lands in the inbox with its notification', async () => {
        await deliver(message('Lunch on Friday'));
        expect(await subjectsIn('inbox')).toContain('Lunch on Friday');
        expect(await mailNotificationBodies()).toContain('Lunch on Friday');
    });

    test('with the filter off, a message marked spam lands in the inbox', async () => {
        process.env['COMPOSE_PROFILES'] = 'edge,mail';
        await deliver(message('Forged verdict', { spam: true }));
        expect(await subjectsIn('inbox')).toContain('Forged verdict');
        expect(await subjectsIn('junk')).not.toContain('Forged verdict');
    });

    test('a verdict inside an attached message does not route', async () => {
        await deliver(
            message('Forwarded spam', {
                body: [
                    'MIME-Version: 1.0',
                    'Content-Type: multipart/mixed; boundary="fwd"',
                    '',
                    '--fwd',
                    'Content-Type: message/rfc822',
                    'Content-Disposition: inline',
                    '',
                    'From: spammer@external.com',
                    'Subject: Inner',
                    'X-Eigen-Spam: Yes',
                    '',
                    'inner body',
                    '--fwd--',
                ],
            }),
        );
        expect(await subjectsIn('inbox')).toContain('Forwarded spam');
    });

    test('spam with more parts than the full parse takes still lands in Junk', async () => {
        const parts = Array.from({ length: 1100 }, (_, i) => [`--many`, 'Content-Type: text/plain', '', `part ${i}`]);
        const id = await deliver(
            message('Too many parts', {
                spam: true,
                body: [
                    'MIME-Version: 1.0',
                    'Content-Type: multipart/mixed; boundary="many"',
                    '',
                    ...parts.flat(),
                    '--many--',
                ],
            }),
        );
        const filed = (mailbox: string) =>
            ['new', 'cur']
                .flatMap((dir) => readdirSync(join(boxDir(user.id, mailbox), dir)))
                .some((f) => f.startsWith(id));
        expect(filed(MAILBOX_JUNK)).toBe(true);
        expect(filed(MAILBOX_INBOX)).toBe(false);
    });
});

describe('An invitation in Junk waits', () => {
    function invitation(uid: string, title: string, spam: boolean): string {
        const ics = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'METHOD:REQUEST',
            'PRODID:-//External//Calendar//EN',
            'BEGIN:VEVENT',
            `UID:${uid}`,
            `SUMMARY:${title}`,
            'DTSTART:20270310T120000Z',
            'DTEND:20270310T130000Z',
            'ORGANIZER:mailto:organizer@external.com',
            `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${user.email}`,
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');
        return [
            'From: organizer@external.com',
            `Authentication-Results: ${getMailDomain()}; dkim=pass header.d=external.com`,
            `To: ${user.email}`,
            `Subject: Invitation: ${title}`,
            ...(spam ? ['X-Eigen-Spam: Yes'] : []),
            'MIME-Version: 1.0',
            'Content-Type: text/calendar; method=REQUEST; charset=utf-8',
            '',
            ics,
        ].join('\r\n');
    }

    async function eventTitles(): Promise<string[]> {
        const from = Math.floor(new Date('2027-03-09').getTime() / 1000);
        const to = Math.floor(new Date('2027-03-11').getTime() / 1000);
        const res = await authedRequest(user.sessionToken, `/calendar/${user.id}/event-range/${from}/${to}`);
        return (await assertJson<CalendarEventOccurrence[]>(res)).map((e) => e.title);
    }

    test('an invitation filed in Junk creates no event, the same in the inbox does', async () => {
        await deliver(invitation('held@external.com', 'Held meeting', true));
        await deliver(invitation('kept@external.com', 'Kept meeting', false));
        const titles = await eventTitles();
        expect(titles).not.toContain('Held meeting');
        expect(titles).toContain('Kept meeting');
    });
});

describe('A move with train teaches rspamd', () => {
    async function deliverToInbox(subject: string): Promise<{ id: string; raw: string }> {
        const raw = message(subject);
        await deliver(raw);
        const found = (await list('inbox')).find((m) => m.subject === subject);
        if (!found) throw new Error(`${subject} not in the inbox`);
        return { id: found.id, raw };
    }

    const learned = () => eventually(async () => learns.at(0), 'a learn request');

    test('train spam posts the raw message to learnspam with the password', async () => {
        const { id, raw } = await deliverToInbox('Report me');
        expect((await move(id, MAILBOX_JUNK, 'spam')).status).toBe(200);
        const learn = await learned();
        expect(learn.url).toBe(`${RSPAMD}/learnspam`);
        expect(learn.password).toBe(PASSWORD);
        expect(learn.body.toString()).toBe(raw);
        expect(await subjectsIn('junk')).toContain('Report me');
    });

    test('train ham posts to learnham', async () => {
        const { id } = await deliverToInbox('Rescue me');
        await move(id, MAILBOX_JUNK);
        expect((await move(id, MAILBOX_INBOX, 'ham')).status).toBe(200);
        expect((await learned()).url).toBe(`${RSPAMD}/learnham`);
    });

    test('a move without train posts nothing', async () => {
        const { id } = await deliverToInbox('Just filing');
        expect((await move(id, MAILBOX_JUNK)).status).toBe(200);
        await Bun.sleep(50);
        expect(learns).toEqual([]);
    });

    test('with the filter off a move with train posts nothing', async () => {
        process.env['COMPOSE_PROFILES'] = 'edge,mail';
        const { id } = await deliverToInbox('No filter here');
        expect((await move(id, MAILBOX_JUNK, 'spam')).status).toBe(200);
        await Bun.sleep(50);
        expect(learns).toEqual([]);
    });

    test('the move answers before rspamd does', async () => {
        let answer: (res: Response) => void = () => {};
        controller = () => new Promise((resolve) => (answer = resolve));
        const { id } = await deliverToInbox('Slow controller');
        expect((await move(id, MAILBOX_JUNK, 'spam')).status).toBe(200);
        await learned();
        answer(new Response(null, { status: 200 }));
    });

    for (const [name, answer, errors] of [
        ['a 500', async () => new Response('boom', { status: 500 }), 1],
        ['a network error', async () => Promise.reject(new TypeError('fetch failed')), 1],
        ['a 208 (already learned)', async () => new Response('already learned', { status: 208 }), 0],
        ['a 204 (not learned)', async () => new Response(null, { status: 204 }), 0],
    ] as const) {
        test(`${name} leaves the move done`, async () => {
            controller = answer;
            const error = spyOn(console, 'error');
            try {
                const { id } = await deliverToInbox(`Answer ${name}`);
                expect((await move(id, MAILBOX_JUNK, 'spam')).status).toBe(200);
                await learned();
                await Bun.sleep(20);
                expect(await subjectsIn('junk')).toContain(`Answer ${name}`);
                const failures = error.mock.calls.filter((call) => String(call[0]).startsWith('rspamd'));
                expect(failures.length).toBe(errors);
            } finally {
                error.mockRestore();
            }
        });
    }

    test('train other than spam or ham is refused', async () => {
        const { id } = await deliverToInbox('Odd training');
        expect((await move(id, MAILBOX_JUNK, 'maybe')).status).toBe(422);
        expect(await subjectsIn('inbox')).toContain('Odd training');
    });
});
