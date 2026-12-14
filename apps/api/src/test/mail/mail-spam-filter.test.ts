import type { Mock } from 'bun:test';
import { afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
    MAILBOX_ARCHIVE,
    MAILBOX_DRAFTS,
    MAILBOX_INBOX,
    MAILBOX_JUNK,
    MAILBOX_SENT,
    MAILBOX_TRASH,
} from '@workspace/lib/constants/mailboxes';
import type { CalendarEventOccurrence } from '@workspace/lib/types/calendar';
import type { EmailSummary } from '@workspace/lib/types/mail';
import type { Notification } from '@workspace/lib/types/notification';
import { SSEventType } from '@workspace/lib/types/sse';
import * as imip from '../../lib/calendar/imip';
import { getMailDomain } from '../../lib/config/server-config';
import { getHome } from '../../lib/home';
import { evictHome } from '../../lib/home/get-home';
import { MaildirStore } from '../../lib/mail/maildir-store';
import { restoreEnvAfterEach } from '../env-test-helpers';
import { boxDir, mailboxRows, moveMessages } from '../mail-test-helpers';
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
            body: raw,
        }),
    );
    expect(res.status).toBe(200);
    return res.text();
}

async function list(mailbox: string): Promise<EmailSummary[]> {
    return mailboxRows(await authedRequest(user.sessionToken, `/mail/${user.id}/mailbox/${mailbox}`));
}

async function subjectsIn(mailbox: string): Promise<string[]> {
    return (await list(mailbox)).map((m) => m.subject);
}

async function mailNotificationBodies(): Promise<string[]> {
    const rows = await assertJson<Notification[]>(await authedRequest(user.sessionToken, `/notifications/${user.id}`));
    return rows.flatMap((n) => (n.tag === 'mail:new' && n.body ? [n.body] : []));
}

// Read from the Maildir itself, since the index may not take a message the test made too large to parse.
function filed(mailbox: string, id: string): boolean {
    return ['new', 'cur']
        .flatMap((dir) => readdirSync(join(boxDir(user.id, mailbox), dir)))
        .some((f) => f.startsWith(id));
}

function move(messageId: string, targetMailbox: string): Promise<Response> {
    return moveMessages(user.sessionToken, user.id, [messageId], targetMailbox);
}

describe('Delivery routes on the spam verdict', () => {
    test('with the filter on, spam lands in Junk without a notification and still tells the tab', async () => {
        const sse = await collectSSE(user.id);
        try {
            await deliver(message('Cheap watches', { spam: true }));
            await sse.next((event) => event.type === SSEventType.MAIL_RECEIVED && event.email.mailbox === MAILBOX_JUNK);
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

    test('a message with more parts than the full parse takes lands in the inbox, marked or not', async () => {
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
        expect(filed(MAILBOX_INBOX, id)).toBe(true);
        expect(filed(MAILBOX_JUNK, id)).toBe(false);
    });

    function oversizedHead(subject: string): string {
        const padding = Array.from({ length: 11 }, (_, i) => `X-Padding-${i}: ${'a'.repeat(100_000)}`);
        return message(subject, { spam: true, headers: padding });
    }

    test('with the filter on, a marked message whose header block is too large to read lands in the inbox', async () => {
        const error = spyOn(console, 'error').mockImplementation(() => {});
        try {
            const id = await deliver(oversizedHead('Oversized head'));
            expect(filed(MAILBOX_INBOX, id)).toBe(true);
            expect(filed(MAILBOX_JUNK, id)).toBe(false);
            expect(error.mock.calls.some((call) => String(call[0]).includes('goes to the inbox'))).toBe(true);
        } finally {
            error.mockRestore();
        }
    });

    test('with the filter off, a header block too large to read lands in the inbox', async () => {
        process.env['COMPOSE_PROFILES'] = 'edge,mail';
        const error = spyOn(console, 'error').mockImplementation(() => {});
        try {
            const id = await deliver(oversizedHead('Oversized head, no filter'));
            expect(filed(MAILBOX_INBOX, id)).toBe(true);
            expect(filed(MAILBOX_JUNK, id)).toBe(false);
        } finally {
            error.mockRestore();
        }
    });
});

describe('An invitation in Junk waits', () => {
    type Invitation = {
        uid: string;
        title: string;
        spam?: boolean;
        verified?: boolean;
        relayed?: boolean;
        sequence?: number;
        method?: 'REQUEST' | 'CANCEL';
    };

    // `relayed` puts another provider's header on top, as mail fetched from Gmail carries it.
    function invitation({
        uid,
        title,
        spam = false,
        verified = true,
        relayed = false,
        sequence = 0,
        method = 'REQUEST',
    }: Invitation): string {
        const ics = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            `METHOD:${method}`,
            'PRODID:-//External//Calendar//EN',
            'BEGIN:VEVENT',
            `UID:${uid}`,
            `SUMMARY:${title}`,
            `SEQUENCE:${sequence}`,
            `DTSTAMP:2026110${sequence + 1}T090000Z`,
            'DTSTART:20270310T120000Z',
            'DTEND:20270310T130000Z',
            'ORGANIZER:mailto:organizer@external.com',
            `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${user.email}`,
            ...(method === 'CANCEL' ? ['STATUS:CANCELLED'] : []),
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');
        return [
            'From: organizer@external.com',
            ...(relayed ? ['Authentication-Results: mx.google.com; dkim=pass header.i=@external.com'] : []),
            ...(verified ? [`Authentication-Results: ${getMailDomain()}; dkim=pass header.d=external.com`] : []),
            `To: ${user.email}`,
            `Subject: ${method === 'CANCEL' ? 'Canceled' : 'Invitation'}: ${title}`,
            `Message-ID: <${crypto.randomUUID()}@external.com>`,
            ...(spam ? ['X-Eigen-Spam: Yes'] : []),
            'MIME-Version: 1.0',
            `Content-Type: text/calendar; method=${method}; charset=utf-8`,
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

    async function idIn(mailbox: string, title: string): Promise<string> {
        const found = (await list(mailbox)).find((m) => m.subject === `Invitation: ${title}`);
        if (!found) throw new Error(`${title} not in ${mailbox}`);
        return found.id;
    }

    async function heldInJunk(held: Invitation): Promise<string> {
        await deliver(invitation({ ...held, spam: true }));
        return idIn('junk', held.title);
    }

    // The invitation runs after the move answers, and the ham learn after it, so the learn says it is done.
    async function notSpam(ids: string[], target: string = MAILBOX_INBOX): Promise<void> {
        const hamLearns = () => learns.filter((l) => l.url === `${RSPAMD}/learnham`).length;
        const before = hamLearns();
        expect((await moveMessages(user.sessionToken, user.id, ids, target)).status).toBe(200);
        await eventually(
            async () => (hamLearns() >= before + ids.length ? true : undefined),
            'the steps after Not spam',
        );
    }

    test('an invitation filed in Junk creates no event, the same in the inbox does', async () => {
        await deliver(invitation({ uid: 'held@external.com', title: 'Held meeting', spam: true }));
        await deliver(invitation({ uid: 'kept@external.com', title: 'Kept meeting' }));
        const titles = await eventTitles();
        expect(titles).not.toContain('Held meeting');
        expect(titles).toContain('Kept meeting');
    });

    test('a move from Junk to the inbox files the event the delivery held back', async () => {
        const id = await heldInJunk({ uid: 'rescued@external.com', title: 'Rescued meeting' });
        expect(await eventTitles()).not.toContain('Rescued meeting');
        await notSpam([id]);
        expect(await eventTitles()).toContain('Rescued meeting');
    });

    test('Not spam twice on one invitation gives one event', async () => {
        const id = await heldInJunk({ uid: 'twice@external.com', title: 'Twice rescued' });
        await notSpam([id]);
        expect((await move(id, MAILBOX_JUNK)).status).toBe(200);
        await notSpam([id]);
        expect((await eventTitles()).filter((t) => t === 'Twice rescued')).toHaveLength(1);
    });

    test('an old invitation rescued after its update changes nothing', async () => {
        const id = await heldInJunk({ uid: 'moved@external.com', title: 'First plan' });
        await deliver(invitation({ uid: 'moved@external.com', title: 'Second plan', sequence: 1 }));
        await notSpam([id]);
        const titles = await eventTitles();
        expect(titles).toContain('Second plan');
        expect(titles).not.toContain('First plan');
    });

    test('Not spam whose invitation fails still moves the message and logs the failure', async () => {
        const id = await heldInJunk({ uid: 'failed@external.com', title: 'Failed meeting' });
        const failing = spyOn(imip, 'processInboundImip').mockRejectedValue(new Error('disk I/O error'));
        const error = spyOn(console, 'error').mockImplementation(() => {});
        try {
            await notSpam([id]);
            expect(error).toHaveBeenCalled();
        } finally {
            failing.mockRestore();
            error.mockRestore();
        }
        expect(await subjectsIn('inbox')).toContain('Invitation: Failed meeting');
        expect(await eventTitles()).not.toContain('Failed meeting');
    });

    test('Report spam and its undo on an invitation delivered to the inbox bring no cancelled meeting back', async () => {
        await deliver(invitation({ uid: 'undone@external.com', title: 'Cancelled review' }));
        await deliver(
            invitation({ uid: 'undone@external.com', title: 'Cancelled review', sequence: 1, method: 'CANCEL' }),
        );
        expect(await eventTitles()).not.toContain('Cancelled review');
        const id = await idIn('inbox', 'Cancelled review');
        expect((await move(id, MAILBOX_JUNK)).status).toBe(200);
        await notSpam([id]);
        expect(await eventTitles()).not.toContain('Cancelled review');
    });

    test('Not spam on an unverified sender creates no event, as delivery would not', async () => {
        const id = await heldInJunk({ uid: 'forged@external.com', title: 'Unsigned meeting', verified: false });
        await notSpam([id]);
        expect(await eventTitles()).not.toContain('Unsigned meeting');
    });

    test('a move from Junk to another folder creates no event', async () => {
        const id = await heldInJunk({ uid: 'filed@external.com', title: 'Filed by hand' });
        expect((await move(id, MAILBOX_ARCHIVE)).status).toBe(200);
        expect(await eventTitles()).not.toContain('Filed by hand');
    });

    test('the folder picker, which names the inbox in any case, rescues as Not spam does', async () => {
        const id = await heldInJunk({ uid: 'picked@external.com', title: 'Picked meeting' });
        await notSpam([id], 'inbox');
        expect(await eventTitles()).toContain('Picked meeting');
    });

    test('one Not spam of two held invitations files both events', async () => {
        const first = await heldInJunk({ uid: 'bulk-one@external.com', title: 'Bulk one' });
        const second = await heldInJunk({ uid: 'bulk-two@external.com', title: 'Bulk two' });
        await notSpam([first, second]);
        expect(await eventTitles()).toEqual(expect.arrayContaining(['Bulk one', 'Bulk two']));
    });

    test('Report spam on an invitation the calendar never saw creates no event', async () => {
        const res = await authedRequest(user.sessionToken, `/mail/${user.id}/import`, {
            method: 'POST',
            headers: { 'Content-Type': 'message/rfc822' },
            body: invitation({ uid: 'imported@external.com', title: 'Imported meeting' }),
        });
        expect(res.status).toBe(200);
        const id = await idIn('inbox', 'Imported meeting');
        expect((await move(id, MAILBOX_JUNK)).status).toBe(200);
        expect(await eventTitles()).not.toContain('Imported meeting');
    });

    test('Not spam on an imported invitation with a Gmail header on top creates no event', async () => {
        const res = await authedRequest(user.sessionToken, `/mail/${user.id}/import`, {
            method: 'POST',
            headers: { 'Content-Type': 'message/rfc822' },
            body: invitation({ uid: 'fetched@external.com', title: 'Fetched meeting', relayed: true }),
        });
        expect(res.status).toBe(200);
        const id = await idIn('inbox', 'Fetched meeting');
        expect((await move(id, MAILBOX_JUNK)).status).toBe(200);
        await notSpam([id]);
        expect(await eventTitles()).not.toContain('Fetched meeting');
    });
});

describe('A move across the Junk boundary teaches rspamd', () => {
    async function deliverToInbox(subject: string): Promise<{ id: string; raw: string }> {
        const raw = message(subject);
        await deliver(raw);
        const found = (await list('inbox')).find((m) => m.subject === subject);
        if (!found) throw new Error(`${subject} not in the inbox`);
        return { id: found.id, raw };
    }

    // A move teaches rspamd after it answers, so an earlier test's learn can still land in this test's list.
    const learnsOf = (subject: string) =>
        learns.filter((l) => l.body.toString().includes(`\r\nSubject: ${subject}\r\n`));
    const learned = (subject: string) => eventually(async () => learnsOf(subject).at(0), 'a learn request');

    test('a move into Junk posts the raw message to learnspam with the password', async () => {
        const { id, raw } = await deliverToInbox('Report me');
        expect((await move(id, MAILBOX_JUNK)).status).toBe(200);
        const learn = await learned('Report me');
        expect(learn.url).toBe(`${RSPAMD}/learnspam`);
        expect(learn.password).toBe(PASSWORD);
        expect(learn.body.toString()).toBe(raw);
        expect(await subjectsIn('junk')).toContain('Report me');
    });

    test('a move from Junk to the inbox posts to learnham', async () => {
        const id = await deliverToJunk('Rescue me');
        expect((await move(id, MAILBOX_INBOX)).status).toBe(200);
        expect((await learned('Rescue me')).url).toBe(`${RSPAMD}/learnham`);
    });

    test('one report of three messages posts each of them to learnspam', async () => {
        const subjects = ['Bulk spam 1', 'Bulk spam 2', 'Bulk spam 3'];
        const raws = [];
        for (const subject of subjects) raws.push(await deliverToInbox(subject));
        const ids = raws.map((r) => r.id);
        expect((await moveMessages(user.sessionToken, user.id, ids, MAILBOX_JUNK)).status).toBe(200);
        const sent = await Promise.all(subjects.map((subject) => learned(subject)));
        expect(sent.map((l) => l.url)).toEqual(Array(3).fill(`${RSPAMD}/learnspam`));
        expect(sent.map((l) => l.body.toString())).toEqual(raws.map((r) => r.raw));
    });

    // A learn starts by reading the message after the move answers. Rescuing `rescued` from Junk reads it whatever the
    // filter, so once that read shows, a read the move started would show too.
    async function moveTeachingNothing(id: string, mailbox: string, rescued: string): Promise<void> {
        const read = spyOn(MaildirStore.prototype, 'getRawMessage');
        try {
            expect((await move(id, mailbox)).status).toBe(200);
            expect((await move(rescued, MAILBOX_INBOX)).status).toBe(200);
            await eventually(async () => read.mock.calls.find(([readId]) => readId === rescued), 'the rescue read');
            expect(read.mock.calls.map(([readId]) => readId)).not.toContain(id);
        } finally {
            read.mockRestore();
        }
    }

    test('with the filter off a move into Junk posts nothing', async () => {
        // Filed while the filter is on, since only the filter files a delivery into Junk.
        const rescued = await deliverToJunk('Rescued with no filter');
        process.env['COMPOSE_PROFILES'] = 'edge,mail';
        const { id } = await deliverToInbox('No filter here');
        await moveTeachingNothing(id, MAILBOX_JUNK, rescued);
        expect(await subjectsIn('junk')).toContain('No filter here');
        expect(learnsOf('No filter here')).toEqual([]);
    });

    async function deliverToJunk(subject: string): Promise<string> {
        await deliver(message(subject, { spam: true }));
        const found = (await list('junk')).find((m) => m.subject === subject);
        if (!found) throw new Error(`${subject} not in Junk`);
        return found.id;
    }

    async function filedIn(mailbox: string, subject: string): Promise<string> {
        const { id } = await deliverToInbox(subject);
        if (mailbox !== MAILBOX_INBOX) expect((await move(id, mailbox)).status).toBe(200);
        return id;
    }

    for (const [from, to, learnedAs] of [
        [MAILBOX_INBOX, MAILBOX_JUNK, 'spam'],
        [MAILBOX_ARCHIVE, MAILBOX_JUNK, 'spam'],
        [MAILBOX_TRASH, MAILBOX_JUNK, 'spam'],
        [MAILBOX_JUNK, MAILBOX_INBOX, 'ham'],
        [MAILBOX_SENT, MAILBOX_JUNK, undefined],
        [MAILBOX_DRAFTS, MAILBOX_JUNK, undefined],
        [MAILBOX_JUNK, MAILBOX_SENT, undefined],
        [MAILBOX_JUNK, MAILBOX_DRAFTS, undefined],
        [MAILBOX_JUNK, MAILBOX_TRASH, undefined],
        [MAILBOX_JUNK, MAILBOX_ARCHIVE, undefined],
        [MAILBOX_INBOX, MAILBOX_ARCHIVE, undefined],
        [MAILBOX_JUNK, MAILBOX_JUNK, undefined],
        [MAILBOX_INBOX, MAILBOX_INBOX, undefined],
    ] as const) {
        test(`${from} to ${to} ${learnedAs ? `learns ${learnedAs}` : 'moves and posts nothing'}`, async () => {
            const subject = `${from} to ${to}`;
            const id = from === MAILBOX_JUNK ? await deliverToJunk(subject) : await filedIn(from, subject);
            if (learnedAs) {
                expect((await move(id, to)).status).toBe(200);
                expect((await learned(subject)).url).toBe(`${RSPAMD}/learn${learnedAs}`);
            } else {
                await moveTeachingNothing(id, to, await deliverToJunk(`Rescued after ${subject}`));
                expect(learnsOf(subject)).toEqual([]);
            }
            expect(await subjectsIn(to)).toContain(subject);
        });
    }

    test('a message that cannot be read leaves the move done, and the next learn still runs', async () => {
        const { id } = await deliverToInbox('Unreadable');
        const read = spyOn(MaildirStore.prototype, 'getRawMessage').mockRejectedValue(new Error('EIO'));
        const error = spyOn(console, 'error').mockImplementation(() => {});
        try {
            expect((await move(id, MAILBOX_JUNK)).status).toBe(200);
            await eventually(
                async () => error.mock.calls.find((call) => String(call[0]).startsWith('mail: reading')),
                'the logged read failure',
            );
        } finally {
            read.mockRestore();
            error.mockRestore();
        }
        expect(await subjectsIn('junk')).toContain('Unreadable');
        expect(learnsOf('Unreadable')).toEqual([]);
        expect((await move(id, MAILBOX_INBOX)).status).toBe(200);
        expect((await learned('Unreadable')).url).toBe(`${RSPAMD}/learnham`);
    });

    test('the move answers before rspamd does', async () => {
        let answer: (res: Response) => void = () => {};
        controller = () => new Promise((resolve) => (answer = resolve));
        const { id } = await deliverToInbox('Slow controller');
        expect((await move(id, MAILBOX_JUNK)).status).toBe(200);
        await learned('Slow controller');
        answer(new Response(null, { status: 200 }));
    });

    for (const [name, answer, errors] of [
        ['a 500', async () => new Response('boom', { status: 500 }), 1],
        ['a network error', async () => Promise.reject(new TypeError('fetch failed')), 1],
        ['a 208 (already learned)', async () => new Response('already learned', { status: 208 }), 0],
        ['a 204 (not learned)', async () => new Response(null, { status: 204 }), 0],
    ] as const) {
        test(`${name} leaves the move done`, async () => {
            // Only the first learn gets this answer. The move learns its messages one after the other, in no set
            // order, so once both have posted, the first has handled its answer.
            let answered = 0;
            controller = () => (answered++ === 0 ? answer() : Promise.resolve(new Response(null, { status: 200 })));
            const error = spyOn(console, 'error');
            try {
                const subjects = [`Answer ${name}`, `After ${name}`];
                const ids: string[] = [];
                for (const subject of subjects) ids.push((await deliverToInbox(subject)).id);
                expect((await moveMessages(user.sessionToken, user.id, ids, MAILBOX_JUNK)).status).toBe(200);
                for (const subject of subjects) await learned(subject);
                expect(subjects.map((subject) => learnsOf(subject).length)).toEqual([1, 1]);
                expect(await subjectsIn('junk')).toContain(`Answer ${name}`);
                const failures = error.mock.calls.filter((call) => String(call[0]).startsWith('rspamd'));
                expect(failures.length).toBe(errors);
            } finally {
                error.mockRestore();
            }
        });
    }
});

describe('Junk empties 30 days after a message landed there', () => {
    const DAY_MS = 24 * 60 * 60 * 1000;

    // The expiry runs as the home opens and reads a file's change time, which no test can set, so the clock moves instead.
    async function reopenAfter(days: number): Promise<void> {
        await evictHome(user.id);
        const expiry = spyOn(MaildirStore.prototype, 'expireJunk');
        setSystemTime(new Date(Date.now() + days * DAY_MS));
        try {
            await getHome(user.id);
            expect(expiry).toHaveBeenCalledTimes(1);
            await expiry.mock.results[0]?.value;
        } finally {
            setSystemTime();
            expiry.mockRestore();
        }
        // The home stamped its last request under the moved clock, so it is closed before the clock's return reaches it.
        await evictHome(user.id);
    }

    test('spam leaves Junk 30 days after it landed there, while the inbox keeps its mail', async () => {
        await deliver(message('Month-old spam', { spam: true }));
        await deliver(message('Month-old letter'));
        await reopenAfter(29);
        expect(await subjectsIn('junk')).toContain('Month-old spam');
        await reopenAfter(31);
        expect(await subjectsIn('junk')).not.toContain('Month-old spam');
        expect(await subjectsIn('inbox')).toContain('Month-old letter');
    });

    test('an old message reported as spam today is not aged by when it arrived', async () => {
        const summer = new Date(Date.now() - 60 * DAY_MS);
        const old = message('Last summer', { headers: [`Date: ${summer.toUTCString()}`] });
        const { id } = await (await getHome(user.id)).mail.messageImport(Buffer.from(old, 'utf-8'));
        expect((await move(id, MAILBOX_JUNK)).status).toBe(200);

        await reopenAfter(29);
        expect(await subjectsIn('junk')).toContain('Last summer');
        await reopenAfter(31);
        expect(await subjectsIn('junk')).not.toContain('Last summer');
    });
});

describe('Closing a home', () => {
    // A home deletion removes the folder once the close is done, so upkeep still reading it would log a missing file.
    test('waits for the Junk expiry its open started', async () => {
        await evictHome(user.id);
        const { promise: held, resolve: release } = Promise.withResolvers<void>();
        const expiry = spyOn(MaildirStore.prototype, 'expireJunk').mockImplementation(() => held);
        try {
            await getHome(user.id);
            let closed = false;
            const closing = evictHome(user.id).then(() => {
                closed = true;
            });
            for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve));
            expect(closed).toBe(false);
            release();
            await closing;
        } finally {
            release();
            expiry.mockRestore();
        }
    });
});
