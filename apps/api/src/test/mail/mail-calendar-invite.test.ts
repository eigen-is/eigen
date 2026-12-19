import { beforeAll, describe, expect, test } from 'bun:test';
import type { Email } from '@workspace/lib/types/mail';
import { getMailDomain } from '../../lib/config/server-config';
import { mailboxRows } from '../mail-test-helpers';
import type { TestContext } from '../setup';
import { assertJson, authedRequest, getTestContext } from '../setup';
import { findOrFail } from '../wait-test-helpers';

let ctx: TestContext;

beforeAll(async () => {
    ctx = await getTestContext();
});

async function deliverAndGetMessage(
    subject: string,
    boundary: string,
    ics: string,
    method = 'REQUEST',
    headers: string[] = [],
): Promise<Email> {
    const eml = [
        ...headers,
        'From: organizer@external.com',
        `To: ${ctx.alice.user.email}`,
        `Subject: ${subject}`,
        'MIME-Version: 1.0',
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        '',
        `--${boundary}`,
        'Content-Type: text/plain',
        '',
        'You have been invited.',
        `--${boundary}`,
        `Content-Type: text/calendar; method=${method}; charset=utf-8`,
        'Content-Disposition: attachment; filename="invite.ics"',
        '',
        ics,
        `--${boundary}--`,
    ].join('\r\n');

    const res = await authedRequest(ctx.alice.user.sessionToken, `/mail/deliver/${ctx.alice.user.email}`, {
        method: 'POST',
        body: new TextEncoder().encode(eml).buffer,
    });
    expect(res.status).toBe(200);

    const listRes = await authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/mailbox/inbox`);
    const list = await mailboxRows(listRes);
    const summary = findOrFail(list, (m) => m.subject === subject);

    const msgRes = await authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/message/${summary.id}`);
    return assertJson<Email>(msgRes);
}

describe('Mail calendar-invite payload', () => {
    test('message detail carries a typed summary for a REQUEST invite', async () => {
        const ics = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'METHOD:REQUEST',
            'PRODID:-//External//Calendar//EN',
            'BEGIN:VEVENT',
            'UID:invite-payload-uid-1@external.com',
            'SUMMARY:Payload Lunch',
            'LOCATION:Cafe Central',
            'DTSTART:20260420T120000Z',
            'DTEND:20260420T130000Z',
            'ORGANIZER;CN="External Org":mailto:organizer@external.com',
            `ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;CN="Alice":mailto:${ctx.alice.user.email}`,
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');

        const message = await deliverAndGetMessage('Invitation: Payload Lunch', 'inv-ok', ics);

        const attachment = findOrFail(message.attachments, (a) => a.contentType.startsWith('text/calendar'));
        const invite = attachment.calendarInvite;
        if (!invite) throw new Error('Expected a parsed calendarInvite on the calendar attachment');
        expect(invite.method).toBe('REQUEST');
        expect(invite.uid).toBe('invite-payload-uid-1@external.com');
        expect(invite.summary).toBe('Payload Lunch');
        expect(invite.location).toBe('Cafe Central');
        expect(invite.allDay).toBe(false);
        expect(new Date(invite.startTime).toISOString()).toBe('2026-04-20T12:00:00.000Z');
        expect(new Date(invite.endTime).toISOString()).toBe('2026-04-20T13:00:00.000Z');
        expect(invite.organizer?.email).toBe('organizer@external.com');
        expect(invite.organizer?.name).toBe('External Org');
        expect(invite.forRecipient).toBe(true);
    });

    test('an invitation whose sender is not verified says so until the calendar holds its event', async () => {
        const uid = 'invite-payload-unverified@external.com';
        const ics = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'METHOD:REQUEST',
            'BEGIN:VEVENT',
            `UID:${uid}`,
            'SUMMARY:Unsigned Lunch',
            'DTSTART:20260421T120000Z',
            'DTEND:20260421T130000Z',
            'ORGANIZER:mailto:organizer@external.com',
            `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${ctx.alice.user.email}`,
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');
        const inviteOf = (message: Email) =>
            findOrFail(message.attachments, (a) => a.contentType.startsWith('text/calendar')).calendarInvite;

        const unsigned = await deliverAndGetMessage('Invitation: Unsigned Lunch', 'inv-unsigned', ics);
        expect(inviteOf(unsigned)?.senderUnverified).toBe(true);

        const signed = await deliverAndGetMessage('Invitation: Signed Lunch', 'inv-signed', ics, 'REQUEST', [
            `Authentication-Results: ${getMailDomain()}; dkim=pass header.d=external.com`,
        ]);
        expect(inviteOf(signed)?.senderUnverified).toBe(false);

        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/mail/${ctx.alice.user.id}/message/${unsigned.id}`,
        );
        expect(inviteOf(await assertJson<Email>(res))?.senderUnverified).toBe(false);
    });

    test('a REQUEST that lists the reader nowhere is not for them', async () => {
        const ics = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'METHOD:REQUEST',
            'BEGIN:VEVENT',
            'UID:invite-payload-forwarded@external.com',
            'SUMMARY:Forwarded Lunch',
            'DTSTART:20260420T120000Z',
            'DTEND:20260420T130000Z',
            'ORGANIZER:mailto:organizer@external.com',
            'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:someone-else@external.com',
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');

        const message = await deliverAndGetMessage('Fwd: Invitation: Forwarded Lunch', 'inv-forwarded', ics);

        const attachment = findOrFail(message.attachments, (a) => a.contentType.startsWith('text/calendar'));
        expect(attachment.calendarInvite?.forRecipient).toBe(false);
    });

    test('a REPLY is for the reader even when it lists only the replier', async () => {
        const ics = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'METHOD:REPLY',
            'BEGIN:VEVENT',
            'UID:invite-payload-reply@external.com',
            'SUMMARY:Answered Lunch',
            'DTSTART:20260420T120000Z',
            'DTEND:20260420T130000Z',
            'ORGANIZER:mailto:organizer@external.com',
            'ATTENDEE;PARTSTAT=ACCEPTED:mailto:someone-else@external.com',
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');

        const message = await deliverAndGetMessage('Accepted: Answered Lunch', 'inv-reply', ics, 'REPLY');

        const attachment = findOrFail(message.attachments, (a) => a.contentType.startsWith('text/calendar'));
        expect(attachment.calendarInvite?.method).toBe('REPLY');
        expect(attachment.calendarInvite?.forRecipient).toBe(true);
    });

    test('a CANCEL is for the reader when one occurrence alone would remove their copy', async () => {
        const occurrence = (date: string, attendees: readonly string[]) => [
            'BEGIN:VEVENT',
            'UID:invite-payload-cancel-series@external.com',
            `RECURRENCE-ID:${date}T120000Z`,
            'SUMMARY:Cancelled Lunch',
            `DTSTART:${date}T120000Z`,
            `DTEND:${date}T130000Z`,
            'STATUS:CANCELLED',
            'ORGANIZER:mailto:organizer@external.com',
            ...attendees.map((address) => `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${address}`),
            'END:VEVENT',
        ];
        const ics = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'METHOD:CANCEL',
            ...occurrence('20260420', []),
            ...occurrence('20260427', ['someone-else@external.com']),
            'END:VCALENDAR',
        ].join('\r\n');

        const message = await deliverAndGetMessage('Cancelled: Cancelled Lunch', 'inv-cancel-series', ics, 'CANCEL');

        const attachment = findOrFail(message.attachments, (a) => a.contentType.startsWith('text/calendar'));
        expect(attachment.calendarInvite?.method).toBe('CANCEL');
        expect(attachment.calendarInvite?.forRecipient).toBe(true);
    });

    test('a date-only invite summarizes as all-day at UTC midnight', async () => {
        const ics = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'METHOD:REQUEST',
            'PRODID:-//External//Calendar//EN',
            'BEGIN:VEVENT',
            'UID:invite-payload-uid-2@external.com',
            'SUMMARY:Payload Offsite',
            'DTSTART;VALUE=DATE:20260504',
            'DTEND;VALUE=DATE:20260506',
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');

        const message = await deliverAndGetMessage('Invitation: Payload Offsite', 'inv-allday', ics);

        const attachment = findOrFail(message.attachments, (a) => a.contentType.startsWith('text/calendar'));
        const invite = attachment.calendarInvite;
        if (!invite) throw new Error('Expected a parsed calendarInvite on the calendar attachment');
        expect(invite.allDay).toBe(true);
        expect(new Date(invite.startTime).toISOString()).toBe('2026-05-04T00:00:00.000Z');
        expect(new Date(invite.endTime).toISOString()).toBe('2026-05-06T00:00:00.000Z');
    });

    test('a METHOD-less ICS falls back to the transport calendarMethod', async () => {
        const ics = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//External//Calendar//EN',
            'BEGIN:VEVENT',
            'UID:invite-payload-uid-3@external.com',
            'SUMMARY:Payload Cancelled',
            'DTSTART:20260610T090000Z',
            'DTEND:20260610T100000Z',
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');

        const message = await deliverAndGetMessage('Invitation: Payload Cancelled', 'inv-bare', ics, 'CANCEL');

        const attachment = findOrFail(message.attachments, (a) => a.contentType.startsWith('text/calendar'));
        expect(attachment.calendarInvite?.method).toBe('CANCEL');
        // A CANCEL that lists nobody is for everyone it reached.
        expect(attachment.calendarInvite?.forRecipient).toBe(true);
    });

    test('an unparseable ICS yields an explicit null, and the message still serves', async () => {
        const message = await deliverAndGetMessage('Invitation: Broken Payload', 'inv-broken', 'NOT AN ICS FILE');

        const attachment = findOrFail(message.attachments, (a) => a.contentType.startsWith('text/calendar'));
        expect(attachment.calendarInvite).toBeNull();
    });

    test('a calendar part nested past the limit lands with no summary', async () => {
        const levels = 20;
        const ics = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'METHOD:REQUEST',
            'BEGIN:VEVENT',
            'UID:invite-payload-nested@external.com',
            'SUMMARY:Nested Payload',
            'DTSTART:20260420T120000Z',
            ...Array<string>(levels).fill('BEGIN:X-LEVEL'),
            ...Array<string>(levels).fill('END:X-LEVEL'),
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');

        const message = await deliverAndGetMessage('Invitation: Nested Payload', 'inv-nested', ics);

        const attachment = findOrFail(message.attachments, (a) => a.contentType.startsWith('text/calendar'));
        expect(attachment.calendarInvite).toBeNull();
    });

    test('a calendar part under the mail size limit has its summary', async () => {
        const ics = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'METHOD:REQUEST',
            'BEGIN:VEVENT',
            'UID:invite-payload-sized@external.com',
            'SUMMARY:Sized Payload',
            'DTSTART:20260420T120000Z',
            `X-PAD:${'p'.repeat(1_000_000)}`,
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');

        const message = await deliverAndGetMessage('Invitation: Sized Payload', 'inv-sized', ics);

        const attachment = findOrFail(message.attachments, (a) => a.contentType.startsWith('text/calendar'));
        expect(attachment.calendarInvite?.summary).toBe('Sized Payload');
    });

    test('a calendar part past the mail size limit lands with no summary', async () => {
        const ics = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'METHOD:REQUEST',
            'BEGIN:VEVENT',
            'UID:invite-payload-large@external.com',
            'SUMMARY:Large Payload',
            'DTSTART:20260420T120000Z',
            `X-PAD:${'p'.repeat(1_048_576)}`,
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');

        const message = await deliverAndGetMessage('Invitation: Large Payload', 'inv-large', ics);

        const attachment = findOrFail(message.attachments, (a) => a.contentType.startsWith('text/calendar'));
        expect(attachment.calendarInvite).toBeNull();
    });
});
