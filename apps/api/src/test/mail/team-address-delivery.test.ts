import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAILBOX_INBOX, MAILBOX_JUNK, STANDARD_MAILBOXES } from '@workspace/lib/constants/mailboxes';
import type { CalendarEvent, CalendarItem } from '@workspace/lib/types/calendar';
import type { EmailSummary } from '@workspace/lib/types/mail';
import type { Notification } from '@workspace/lib/types/notification';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { TeamAddress } from '@workspace/lib/types/settings';
import { eq } from 'drizzle-orm';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { getTeamHomePath, PATHS } from '../../lib/config/paths';
import { getMailDomain, getPublicConfig } from '../../lib/config/server-config';
import { evictHome, getTeamHome } from '../../lib/home';
import * as mailer from '../../lib/mailer/mailer';
import { restoreEnvAfterEach } from '../env-test-helpers';
import { mailboxRows, mailing, makeEml } from '../mail-test-helpers';
import { statusOf } from '../rejection-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    addMember,
    app,
    assertJson,
    authedRequest,
    call,
    createTeam,
    createTestGuest,
    createTestUser,
    freshAddress,
    freshUser,
    getTestContext,
} from '../setup';
import { setDeactivatedAt } from '../sso-test-helpers';
import { present } from '../wait-test-helpers';

// As eigen-deliver hands a message over, with no login.
function deliver(to: string, eml: string): Promise<Response> {
    return app.handle(
        new Request(`http://localhost/mail/deliver/${to}`, {
            method: 'POST',
            headers: { 'Content-Type': 'message/rfc822' },
            body: new TextEncoder().encode(eml).buffer,
        }),
    );
}

// A message as our MTA hands it over: OpenDKIM's verdict on top, and the calendar part beside the text.
function calendarMail(
    from: string,
    to: string,
    subject: string,
    method: string,
    vevent: string[],
    extra: string[] = [],
): string {
    return [
        `From: ${from}`,
        `Authentication-Results: ${getMailDomain()}; dkim=pass header.d=${from.split('@')[1]}`,
        ...extra,
        `To: ${to}`,
        `Subject: ${subject}`,
        'MIME-Version: 1.0',
        'Content-Type: multipart/mixed; boundary="team-boundary"',
        '',
        '--team-boundary',
        'Content-Type: text/plain',
        '',
        subject,
        '--team-boundary',
        `Content-Type: text/calendar; method=${method}; charset=utf-8`,
        '',
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        `METHOD:${method}`,
        'BEGIN:VEVENT',
        ...vevent,
        'END:VEVENT',
        'END:VCALENDAR',
        '--team-boundary--',
    ].join('\r\n');
}

async function inboxSubjects(user: TestUser): Promise<string[]> {
    const res = await authedRequest(user.sessionToken, `/mail/${user.id}/mailbox/inbox`);
    return (await mailboxRows(res)).map((mail) => mail.subject);
}

let ctx: TestContext;
let orgId: string;

beforeAll(async () => {
    ctx = await getTestContext();
    orgId = getPublicConfig().orgId;
});

// A team of its own for each case, with alice and bob in it.
async function makeTeam(): Promise<string> {
    const teamId = await createTeam(ctx, orgId, `Delivery ${crypto.randomUUID().slice(0, 8)}`);
    for (const member of [ctx.alice.user, ctx.bob.user]) await addMember(ctx, teamId, member.id);
    return teamId;
}

async function setAddress(teamId: string, address: string | null, mailbox: boolean): Promise<void> {
    const body: TeamAddress = { address, mailbox, internalOnly: false };
    expect((await call(ctx.alice.user, 'PUT', `/team/${teamOwnerId(teamId)}/address`, body)).status).toBe(200);
}

// Through the team's Home, where no member's access plays a part.
async function teamInbox(teamId: string, mailbox = MAILBOX_INBOX): Promise<EmailSummary[]> {
    const home = await getTeamHome(teamOwnerId(teamId));
    return (await home.mail.mailboxGet(mailbox)).emails;
}

const maildirOf = (teamId: string) => join(getTeamHomePath(teamId), PATHS.MAIL.ROOT, PATHS.MAIL.MAILDIR);

describe('A team mailbox', () => {
    test("takes a message to the team's address once, and no member's inbox does", async () => {
        const teamId = await makeTeam();
        const address = freshAddress('support');
        await setAddress(teamId, address, true);

        const subject = `For the team ${crypto.randomUUID()}`;
        expect((await deliver(address.toUpperCase(), makeEml(subject, { to: address }))).status).toBe(200);

        expect((await teamInbox(teamId)).map((mail) => mail.subject)).toEqual([subject]);
        expect(readdirSync(join(maildirOf(teamId), 'cur'))).toHaveLength(1);
        for (const member of [ctx.alice.user, ctx.bob.user]) {
            expect(await inboxSubjects(member)).not.toContain(subject);
        }
    });

    test('starts empty, without the welcome mail a person gets', async () => {
        const teamId = await makeTeam();
        await setAddress(teamId, freshAddress('empty'), true);
        expect(await teamInbox(teamId)).toEqual([]);
    });

    test('rings no bell for new mail, and reading it clears none', async () => {
        const teamId = await makeTeam();
        const address = freshAddress('quiet');
        await setAddress(teamId, address, true);
        const subject = `Quiet ${crypto.randomUUID()}`;

        const res = await deliver(address, makeEml(subject, { from: 'Bell Ringer <ringer@external.com>' }));

        expect(res.status).toBe(200);
        for (const member of [ctx.alice.user, ctx.bob.user]) {
            const bell = await assertJson<Notification[]>(await call(member, 'GET', `/notifications/${member.id}`));
            expect(bell.map((notification) => notification.body)).not.toContain(subject);
        }
        const { mail } = await getTeamHome(teamOwnerId(teamId));
        const ids = (await teamInbox(teamId)).map(({ id }) => id);
        expect(await mail.messagesSetFlags(ids, { read: true })).toEqual({ failed: [] });
        expect((await teamInbox(teamId)).map(({ isRead }) => isRead)).toEqual([true]);
        expect(await mail.messagesDelete(ids)).toEqual({ failed: [] });
    });

    test("writes from the team's address, also after the address changed", async () => {
        const teamId = await makeTeam();
        const first = freshAddress('first');
        await setAddress(teamId, first, true);
        const home = await getTeamHome(teamOwnerId(teamId));
        const senderOf = async () => (await home.mail.messageHandleDraft({ subject: 'Answer' })).from?.value[0].address;
        expect(await senderOf()).toBe(first);

        const second = freshAddress('second');
        await setAddress(teamId, second, true);

        expect(await senderOf()).toBe(second);
        expect((await deliver(second, makeEml('To the new address'))).status).toBe(200);
        // The old address stayed on as an alias.
        expect((await deliver(first, makeEml('To the old address'))).status).toBe(200);
        // Only a switch of the mailbox closes the Home.
        expect(await getTeamHome(teamOwnerId(teamId))).toBe(home);
    });

    test('writes from the main address, not from an alias', async () => {
        const teamId = await makeTeam();
        const main = freshAddress('main');
        const db = getAuthDrizzleDb();
        db.insert(mailAddress)
            .values({ address: freshAddress('press'), teamId, alias: true })
            .run();
        db.insert(mailAddress).values({ address: main, teamId, mailbox: true }).run();
        const { mail } = await getTeamHome(teamOwnerId(teamId));
        expect((await mail.messageHandleDraft({ subject: 'Answer' })).from?.value[0].address).toBe(main);
    });

    test("saves a draft with a crafted From under the team's name, and refuses its send", async () => {
        const teamId = await makeTeam();
        const address = freshAddress('answers');
        await setAddress(teamId, address, true);
        const { mail, user } = await getTeamHome(teamOwnerId(teamId));
        const crafted = {
            subject: 'An answer',
            text: 'Hello.',
            from: { value: [{ address: ctx.bob.user.email, name: 'Bob' }], text: ctx.bob.user.email },
            to: { value: [{ address: 'customer@external.com', name: '' }], text: 'customer@external.com' },
        };
        const handed: mailer.OutboundMail[] = [];
        const send = spyOn(mailer, 'trySendMail').mockImplementation(async (message) => {
            handed.push(message);
            return { sent: true, refused: [] };
        });
        try {
            const draft = await mail.messageHandleDraft(crafted);
            expect(draft.from?.value).toEqual([{ address: ctx.bob.user.email, name: user.name }]);
            expect(await statusOf(mail.messageSend(crafted, user))).toBe(403);
        } finally {
            send.mockRestore();
        }
        expect(handed).toEqual([]);
        expect(user.name).toStartWith('Delivery ');
    });

    // Between the write of the row and the close of a Home that was already open.
    test('switched on under an open Home takes mail only once the Home has opened again', async () => {
        const teamId = await makeTeam();
        const address = freshAddress('switching');
        await getTeamHome(teamOwnerId(teamId));
        getAuthDrizzleDb().insert(mailAddress).values({ address, teamId, mailbox: true }).run();
        const subject = `Switching ${crypto.randomUUID()}`;

        expect((await deliver(address, makeEml(subject))).status).toBe(503);
        expect(existsSync(maildirOf(teamId))).toBe(false);

        await evictHome(teamOwnerId(teamId));
        expect((await deliver(address, makeEml(subject))).status).toBe(200);
        expect((await teamInbox(teamId)).map((mail) => mail.subject)).toEqual([subject]);
        const { mail } = await getTeamHome(teamOwnerId(teamId));
        expect((await mail.mailboxesList()).map(({ path }) => path)).toEqual([...STANDARD_MAILBOXES]);
    });

    test('keeps each message once when its Home closes under the deliveries', async () => {
        const teamId = await makeTeam();
        const address = freshAddress('busy');
        await setAddress(teamId, address, true);
        const subjects = Array.from({ length: 20 }, () => `Busy ${crypto.randomUUID()}`);
        const { mail } = await getTeamHome(teamOwnerId(teamId));

        const answers = Promise.allSettled(
            subjects.map((subject) => mail.mailboxDeliver(Buffer.from(makeEml(subject)))),
        );
        await evictHome(teamOwnerId(teamId));
        const refused = (await answers).flatMap((answer, index) =>
            answer.status === 'rejected' ? [{ subject: subjects[index], reason: answer.reason }] : [],
        );
        for (const { reason } of refused) expect(reason).toMatchObject({ status: 503 });

        // As Postfix does, a message that was not taken comes again.
        for (const { subject } of refused) expect((await deliver(address, makeEml(subject))).status).toBe(200);
        expect((await teamInbox(teamId)).map((mail) => mail.subject).sort()).toEqual(subjects.toSorted());
        expect(readdirSync(join(maildirOf(teamId), 'cur'))).toHaveLength(subjects.length);
    });

    test('refuses a message that reaches it after its Home closed, and writes no file', async () => {
        const teamId = await makeTeam();
        const address = freshAddress('late');
        await setAddress(teamId, address, true);
        const { mail } = await getTeamHome(teamOwnerId(teamId));
        await evictHome(teamOwnerId(teamId));

        const late = mail.mailboxDeliver(Buffer.from(makeEml('Late')));
        expect(await statusOf(late)).toBe(503);
        expect(readdirSync(join(maildirOf(teamId), 'cur'))).toEqual([]);
    });

    test('switched off under an open Home bounces mail at once', async () => {
        const teamId = await makeTeam();
        const address = freshAddress('closing');
        await setAddress(teamId, address, true);
        expect(await teamInbox(teamId)).toEqual([]);
        const rows = getAuthDrizzleDb();
        rows.update(mailAddress).set({ mailbox: false }).where(eq(mailAddress.teamId, teamId)).run();

        expect((await deliver(address, makeEml('Too late'))).status).toBe(404);
        expect(await teamInbox(teamId)).toEqual([]);
    });

    test('that is turned off keeps its mail and its size, and shows it when it is turned on again', async () => {
        const teamId = await makeTeam();
        const address = freshAddress('paused');
        await setAddress(teamId, address, true);
        const subject = `Kept ${crypto.randomUUID()}`;
        expect((await deliver(address, makeEml(subject))).status).toBe(200);
        const [kept] = await teamInbox(teamId);
        const sizeOf = async () => (await getTeamHome(teamOwnerId(teamId))).dataSize();
        const size = await sizeOf();
        expect(size).toBeGreaterThanOrEqual(kept.size);

        await setAddress(teamId, address, false);
        expect((await deliver(address, makeEml('While on copies'))).status).toBe(404);
        expect(await sizeOf()).toBe(size);

        await setAddress(teamId, null, false);
        expect(await sizeOf()).toBe(size);

        await setAddress(teamId, freshAddress('resumed'), true);
        expect((await teamInbox(teamId)).map((mail) => mail.subject)).toEqual([subject]);
        expect(await sizeOf()).toBe(size);
    });

    test('that is turned off leaves the files it keeps as they are', async () => {
        const teamId = await makeTeam();
        const address = freshAddress('untouched');
        await setAddress(teamId, address, true);
        expect(await teamInbox(teamId)).toEqual([]);
        await setAddress(teamId, address, false);
        const arrived = join(maildirOf(teamId), 'new', '1.filed');
        writeFileSync(arrived, makeEml('Left in new'));

        const { mail } = await getTeamHome(teamOwnerId(teamId));
        await mail.watchFolders();
        // The close waits for a sync that is still running.
        await evictHome(teamOwnerId(teamId));

        expect(existsSync(arrived)).toBe(true);
    });

    describe('with hosted mail off', () => {
        restoreEnvAfterEach(['MAIL_ENABLED']);

        test('makes no mail folder', async () => {
            const teamId = await makeTeam();
            await setAddress(teamId, freshAddress('off'), true);
            process.env['MAIL_ENABLED'] = '0';
            expect((await getTeamHome(teamOwnerId(teamId))).mailAddress).toBe('');
            expect(existsSync(maildirOf(teamId))).toBe(false);
        });
    });
});

describe('Delivery to an address that is no team mailbox', () => {
    test("a copy-mode team's address answers 404, and the team gets no mail folder or index", async () => {
        const teamId = await makeTeam();
        const address = freshAddress('copies');
        await setAddress(teamId, address, false);

        const subject = `Copies ${crypto.randomUUID()}`;
        expect((await deliver(address, makeEml(subject))).status).toBe(404);

        expect(existsSync(maildirOf(teamId))).toBe(false);
        expect(existsSync(join(getTeamHomePath(teamId), PATHS.MAIL.DB))).toBe(false);
        expect(await inboxSubjects(ctx.alice.user)).not.toContain(subject);
    });

    // As after a sign-up raced the admin's save: the team's row lands beside the account.
    for (const mailbox of [true, false]) {
        test(`an account beside a ${mailbox ? 'team mailbox' : 'copy-mode team'} does not get the team's mail`, async () => {
            const clash = freshAddress('clash');
            const account = await createTestUser(clash, 'testpassword123', 'Clash');
            const teamId = await makeTeam();
            getAuthDrizzleDb().insert(mailAddress).values({ address: clash, teamId, mailbox }).run();

            const subject = `For the team ${crypto.randomUUID()}`;
            expect((await deliver(clash, makeEml(subject))).status).toBe(mailbox ? 200 : 404);

            expect(await inboxSubjects(account)).not.toContain(subject);
            if (mailbox) expect((await teamInbox(teamId)).map((mail) => mail.subject)).toEqual([subject]);
        });
    }

    test("a guest's address answers 404", async () => {
        const guest = await createTestGuest('Mail Guest');
        expect((await deliver(guest.email, makeEml('To a guest'))).status).toBe(404);
    });
});

// Postfix refuses a deactivated person's address at RCPT, but a copy-mode team's mail is expanded to them after that.
describe('Delivery to a deactivated member', () => {
    test('lands mail Postfix hands over for a deactivated account in its Inbox', async () => {
        const away = await freshUser('Away');
        const subject = `Team copy ${crypto.randomUUID()}`;
        setDeactivatedAt(away.id, new Date());
        expect((await deliver(away.email, makeEml(subject))).status).toBe(200);
        expect(await inboxSubjects(away)).toContain(subject);
    });
});

describe('Calendar mail to a team mailbox', () => {
    const GUEST = `team-guest-${crypto.randomUUID().slice(0, 8)}@external.com`;
    let teamId: string;
    let address: string;
    let eventUrl: string;
    let event: CalendarEvent;

    let calendarUrl: string;

    // An event of the team's calendar with the guest invited and not yet answered, and the route that reads it.
    async function guestInvited(): Promise<{ event: CalendarEvent; url: string }> {
        return mailing(async () => {
            const invited = await assertJson<CalendarEvent>(
                await call(ctx.alice.user, 'POST', `${calendarUrl}/events`, {
                    title: 'Planning call',
                    startTime: new Date(Date.UTC(2026, 3, 15, 10)),
                    endTime: new Date(Date.UTC(2026, 3, 15, 11)),
                    allDay: false,
                    data: { attendees: [{ email: GUEST, status: 'pending', role: 'required' }] },
                }),
            );
            return { event: invited, url: `${calendarUrl}/events/${invited.id}` };
        });
    }

    beforeAll(async () => {
        const { user } = ctx.alice;
        teamId = await makeTeam();
        address = freshAddress('planning');
        const owner = teamOwnerId(teamId);
        await call(user, 'PUT', `/team/${owner}/settings`, { calendar: { enabled: true } });
        await setAddress(teamId, address, true);
        const calendars = `/calendar/${owner}/calendars`;
        const calendar = await assertJson<CalendarItem>(
            await call(user, 'POST', calendars, { name: 'Planning', color: '#223344' }),
        );
        await call(user, 'PUT', `${calendars}/${calendar.id}`, { shares: [{ targetId: owner, permission: 'write' }] });
        calendarUrl = `${calendars}/${calendar.id}`;
        ({ event, url: eventUrl } = await guestInvited());
    });

    restoreEnvAfterEach(['COMPOSE_PROFILES']);

    const replyOf = (partstat: string, subject: string, extra: string[] = [], uid = event.uid) =>
        calendarMail(
            GUEST,
            address,
            subject,
            'REPLY',
            [
                `UID:${uid}`,
                'DTSTAMP:20260101T000000Z',
                'DTSTART:20260415T100000Z',
                'DTEND:20260415T110000Z',
                `ATTENDEE;PARTSTAT=${partstat}:mailto:${GUEST}`,
                `ORGANIZER:mailto:${address}`,
            ],
            extra,
        );

    async function guestAnswer(url = eventUrl): Promise<string | undefined> {
        const stored = await assertJson<CalendarEvent>(await call(ctx.alice.user, 'GET', url));
        return stored.data?.attendees?.find((attendee) => attendee.email === GUEST)?.status;
    }

    test("a guest's REPLY lands in the mailbox and sets their answer on the team's event", async () => {
        // An event of its own: the other tests answer the shared one.
        const invited = await guestInvited();
        const subject = `Accepted ${crypto.randomUUID()}`;
        expect(await guestAnswer(invited.url)).toBe('pending');

        expect((await deliver(address, replyOf('ACCEPTED', subject, [], invited.event.uid))).status).toBe(200);

        expect(await guestAnswer(invited.url)).toBe('accepted');
        expect((await teamInbox(teamId)).map((mail) => mail.subject)).toContain(subject);
    });

    test('the same REPLY delivered twice leaves one answer and both messages', async () => {
        const subject = `Tentative ${crypto.randomUUID()}`;
        for (let i = 0; i < 2; i++) expect((await deliver(address, replyOf('TENTATIVE', subject))).status).toBe(200);
        expect(await guestAnswer()).toBe('tentative');
        expect((await teamInbox(teamId)).filter((mail) => mail.subject === subject)).toHaveLength(2);
    });

    test('a REPLY the spam filter marked waits in Junk and changes nothing', async () => {
        process.env['COMPOSE_PROFILES'] = 'edge,mail,spam';
        const before = await guestAnswer();
        const subject = `Spam ${crypto.randomUUID()}`;

        expect((await deliver(address, replyOf('DECLINED', subject, ['X-Eigen-Spam: Yes']))).status).toBe(200);

        expect(await guestAnswer()).toBe(before);
        expect((await teamInbox(teamId, MAILBOX_JUNK)).map((mail) => mail.subject)).toEqual([subject]);
    });

    test("a CANCEL that lists nobody leaves the team's event as it was", async () => {
        const cancel = calendarMail(GUEST, address, `Canceled ${crypto.randomUUID()}`, 'CANCEL', [
            `UID:${event.uid}`,
            'DTSTAMP:20260101T000000Z',
            'DTSTART:20260415T100000Z',
            'DTEND:20260415T110000Z',
            'STATUS:CANCELLED',
            `ORGANIZER:mailto:${GUEST}`,
        ]);

        expect((await deliver(address, cancel)).status).toBe(200);

        const stored = await assertJson<CalendarEvent>(await call(ctx.alice.user, 'GET', eventUrl));
        expect(stored.status).toBe('confirmed');
    });

    test("a REQUEST files nothing in the team's calendar, and its card is for nobody", async () => {
        const uid = `outside-${crypto.randomUUID()}`;
        const request = calendarMail(GUEST, address, `Invitation ${uid}`, 'REQUEST', [
            `UID:${uid}`,
            'DTSTAMP:20260101T000000Z',
            'DTSTART:20260415T100000Z',
            'DTEND:20260415T110000Z',
            'SUMMARY:Outside meeting',
            `ORGANIZER:mailto:${GUEST}`,
            `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${address}`,
        ]);

        expect((await deliver(address, request)).status).toBe(200);

        const from = Date.UTC(2026, 3, 14) / 1000;
        const to = Date.UTC(2026, 3, 16) / 1000;
        // An invitation would land in the team's default calendar, and its own event is in another.
        const calendars = `/calendar/${teamOwnerId(teamId)}/calendars`;
        const uids: string[] = [];
        for (const { id } of await assertJson<CalendarItem[]>(await call(ctx.alice.user, 'GET', calendars))) {
            const range = await call(ctx.alice.user, 'GET', `${calendars}/${id}/event-range/${from}/${to}`);
            uids.push(...(await assertJson<CalendarEvent[]>(range)).map((found) => found.uid));
        }
        expect(uids).toContain(event.uid);
        expect(uids).not.toContain(uid);

        const row = (await teamInbox(teamId)).find((mail) => mail.subject === `Invitation ${uid}`);
        const { mail } = await getTeamHome(teamOwnerId(teamId));
        const message = await mail.messageGet(present(row, 'the invitation').id);
        const invites = message?.attachments.flatMap((part) => part.calendarInvite ?? []);
        expect(invites?.map((invite) => [invite.uid, invite.forRecipient])).toEqual([[uid, false]]);
    });

    test("with the team's calendar off, a REPLY still lands in the mailbox and is no error", async () => {
        const settings = `/team/${teamOwnerId(teamId)}/settings`;
        const subject = `While off ${crypto.randomUUID()}`;
        await call(ctx.alice.user, 'PUT', settings, { calendar: { enabled: false } });
        const errors = spyOn(console, 'error');
        try {
            expect((await deliver(address, replyOf('DECLINED', subject))).status).toBe(200);
            expect(errors).not.toHaveBeenCalled();
        } finally {
            errors.mockRestore();
            await call(ctx.alice.user, 'PUT', settings, { calendar: { enabled: true } });
        }
        expect((await teamInbox(teamId)).map((mail) => mail.subject)).toContain(subject);
        expect(await guestAnswer()).not.toBe('declined');
    });
});
