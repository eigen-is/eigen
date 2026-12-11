import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { CalendarEvent, CalendarItem } from '@workspace/lib/types/calendar';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { getMailDomain, getServerConfig } from '../../lib/config/server-config';
import { restoreEnvAfterEach } from '../env-test-helpers';
import { mailboxRows } from '../mail-test-helpers';
import type { TestContext, TestUser } from '../setup';
import { addMember, app, assertJson, authedRequest, createTeam, createTestUser, getTestContext } from '../setup';

const fresh = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`;

function deliver(to: string, lines: string[]): Promise<Response> {
    return app.handle(
        new Request(`http://localhost/mail/deliver/${to}`, {
            method: 'POST',
            headers: { 'Content-Type': 'message/rfc822' },
            body: new TextEncoder().encode(lines.join('\r\n')).buffer,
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
) {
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
    ];
}

async function inboxSubjects(user: TestUser): Promise<string[]> {
    const res = await authedRequest(user.sessionToken, `/mail/${user.id}/mailbox/inbox`);
    return (await mailboxRows(res)).map((mail) => mail.subject);
}

// Postfix hands a team's address to delivery only while the address is open, so a guest's REPLY to a team event reaches
// the team Home; each member already has a copy of their own, so that delivery stores nothing.
describe("Delivery to a team's address", () => {
    const GUEST = `team-guest-${crypto.randomUUID().slice(0, 8)}@external.com`;
    let ctx: TestContext;
    let orgId: string;
    let owner: string;
    let address: string;
    let eventUrl: string;
    let event: CalendarEvent;

    const send = (token: string, path: string, body: object, method = 'POST') =>
        authedRequest(token, path, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });

    async function guestAnswer(): Promise<string | undefined> {
        const stored = await assertJson<CalendarEvent>(await authedRequest(ctx.alice.user.sessionToken, eventUrl));
        return stored.data?.attendees?.find((a) => a.email === GUEST)?.status;
    }

    const reply = (partstat: string, subject: string, extra: string[] = []) =>
        calendarMail(
            GUEST,
            address,
            subject,
            'REPLY',
            [
                `UID:${event.uid}`,
                'DTSTAMP:20260101T000000Z',
                'DTSTART:20260415T100000Z',
                'DTEND:20260415T110000Z',
                `ATTENDEE;PARTSTAT=${partstat}:mailto:${GUEST}`,
                `ORGANIZER:mailto:${address}`,
            ],
            extra,
        );

    restoreEnvAfterEach(['COMPOSE_PROFILES']);

    beforeAll(async () => {
        ctx = await getTestContext();
        const token = ctx.alice.user.sessionToken;
        orgId = getServerConfig()?.orgId ?? '';
        await send(token, '/auth/organization/set-active', { organizationId: orgId });
        const teamId = await createTeam(ctx, orgId, `Delivery ${crypto.randomUUID().slice(0, 8)}`);
        owner = teamOwnerId(teamId);
        for (const member of [ctx.alice.user, ctx.bob.user]) await addMember(ctx, teamId, member.id);
        await send(token, `/team/${owner}/settings`, { calendar: { enabled: true } }, 'PUT');
        address = fresh('support');
        expect((await send(token, `/team/${owner}/address`, { address, internalOnly: false }, 'PUT')).status).toBe(200);
        const calendar = await assertJson<CalendarItem>(
            await send(token, `/calendar/${owner}/calendars`, { name: 'Support', color: '#223344' }),
        );
        await send(
            token,
            `/calendar/${owner}/calendars/${calendar.id}`,
            { shares: [{ targetId: owner, permission: 'write' }] },
            'PUT',
        );
        const events = `/calendar/${owner}/calendars/${calendar.id}/events`;
        const mailer = await import('../../lib/mailer/mailer');
        const mail = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        try {
            event = await assertJson<CalendarEvent>(
                await send(token, events, {
                    title: 'Support call',
                    startTime: new Date(Date.now() + 86400_000),
                    endTime: new Date(Date.now() + 86400_000 + 3600_000),
                    allDay: false,
                    data: { attendees: [{ email: GUEST, status: 'pending', role: 'required' }] },
                }),
            );
        } finally {
            mail.mockRestore();
        }
        eventUrl = `${events}/${event.id}`;
    });

    test("an account beside a team's address does not get the team's mail", async () => {
        const clash = fresh('clash');
        const account = await createTestUser(clash, 'testpassword123', 'Clash');
        // As after a sign-up raced the admin's save: the team's row lands beside the account.
        const other = await createTeam(ctx, orgId, `Clash ${crypto.randomUUID().slice(0, 8)}`);
        getAuthDrizzleDb().insert(mailAddress).values({ address: clash, teamId: other, internalOnly: false }).run();
        const subject = `For the team ${crypto.randomUUID()}`;

        const res = await deliver(clash, [`From: ${GUEST}`, `To: ${clash}`, `Subject: ${subject}`, '', 'Hello team.']);

        expect(res.status).toBe(200);
        expect(await inboxSubjects(account)).not.toContain(subject);
    });

    test("a guest's REPLY sets their answer on the team event and stores no mail", async () => {
        const subject = `Accepted ${crypto.randomUUID()}`;

        const res = await deliver(address, reply('ACCEPTED', subject));

        expect(res.status).toBe(200);
        expect(await guestAnswer()).toBe('accepted');
        expect(await inboxSubjects(ctx.alice.user)).not.toContain(subject);
        expect(await inboxSubjects(ctx.bob.user)).not.toContain(subject);
    });

    test('the same REPLY delivered twice leaves the same answer', async () => {
        const subject = `Tentative ${crypto.randomUUID()}`;
        for (let i = 0; i < 2; i++) expect((await deliver(address, reply('TENTATIVE', subject))).status).toBe(200);
        expect(await guestAnswer()).toBe('tentative');
    });

    test('a REPLY the spam filter marked changes nothing', async () => {
        process.env['COMPOSE_PROFILES'] = 'edge,mail,spam';
        const before = await guestAnswer();

        const res = await deliver(address, reply('DECLINED', `Spam ${crypto.randomUUID()}`, ['X-Eigen-Spam: Yes']));

        expect(res.status).toBe(200);
        expect(await guestAnswer()).toBe(before);
    });

    test('with the team calendar off, a REPLY is taken and changes nothing', async () => {
        const token = ctx.alice.user.sessionToken;
        const before = await guestAnswer();
        await send(token, `/team/${owner}/settings`, { calendar: { enabled: false } }, 'PUT');
        try {
            expect((await deliver(address, reply('DECLINED', `Off ${crypto.randomUUID()}`))).status).toBe(200);
        } finally {
            await send(token, `/team/${owner}/settings`, { calendar: { enabled: true } }, 'PUT');
        }
        expect(await guestAnswer()).toBe(before);
    });

    test('a plain mail is taken and stored nowhere', async () => {
        const subject = `Plain ${crypto.randomUUID()}`;

        const res = await deliver(address, [`From: ${GUEST}`, `To: ${address}`, `Subject: ${subject}`, '', 'Hi.']);

        expect(res.status).toBe(200);
        expect(await inboxSubjects(ctx.alice.user)).not.toContain(subject);
    });

    test('a REQUEST to the address files nothing on the team calendar', async () => {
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

        const from = Math.floor(Date.UTC(2026, 3, 14) / 1000);
        const to = Math.floor(Date.UTC(2026, 3, 16) / 1000);
        const range = await authedRequest(ctx.alice.user.sessionToken, `/calendar/${owner}/event-range/${from}/${to}`);
        expect((await assertJson<CalendarEvent[]>(range)).some((e) => e.uid === uid)).toBe(false);
    });

    test('a CANCEL that lists nobody changes nothing on the team Home', async () => {
        const cancel = calendarMail(GUEST, address, `Canceled ${crypto.randomUUID()}`, 'CANCEL', [
            `UID:${event.uid}`,
            'DTSTAMP:20260101T000000Z',
            'DTSTART:20260415T100000Z',
            'DTEND:20260415T110000Z',
            'STATUS:CANCELLED',
            `ORGANIZER:mailto:${GUEST}`,
        ]);

        expect((await deliver(address, cancel)).status).toBe(200);

        const stored = await assertJson<CalendarEvent>(await authedRequest(ctx.alice.user.sessionToken, eventUrl));
        expect(stored.status).toBe('confirmed');
    });
});
