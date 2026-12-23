import { beforeAll, describe, expect, test } from 'bun:test';
import type { CalendarEventOccurrence } from '@workspace/lib/types/calendar';
import { getMailDomain } from '../../lib/config/server-config';
import { domainsAligned, verifyImipSender } from '../../lib/mail/imip-auth';
import type { TestContext } from '../setup';
import { assertJson, authedRequest, getTestContext } from '../setup';

describe('iMIP sender authentication (unit)', () => {
    const authserv = 'mail.example.com';

    const request = (from: string, ...authResults: string[]) =>
        verifyImipSender(authResults, authserv, from.split('@')[1] ?? null);

    test('an aligned dkim=pass from our authserv-id verifies', () => {
        expect(request('alice@partner.com', `${authserv}; dkim=pass header.d=partner.com`).verified).toBe(true);
    });

    test('a subdomain signing domain is relaxed-aligned', () => {
        expect(request('alice@partner.com', `${authserv}; dkim=pass header.d=mail.partner.com`).verified).toBe(true);
        expect(request('alice@mail.partner.com', `${authserv}; dkim=pass header.d=partner.com`).verified).toBe(true);
    });

    test('a unicode From domain aligns with its punycode header.d', () => {
        // The parser decodes From domains to unicode; OpenDKIM signs with the ASCII (xn--) form.
        expect(
            request('alice@münchen.example', `${authserv}; dkim=pass header.d=xn--mnchen-3ya.example`).verified,
        ).toBe(true);
    });

    test('a semicolon inside an OpenDKIM comment does not split the result', () => {
        const header = `${authserv};\n\tdkim=pass (2048-bit key; unprotected) header.d=partner.com header.i=@partner.com`;
        expect(request('alice@partner.com', header).verified).toBe(true);
    });

    test('header.i is accepted in place of header.d', () => {
        expect(request('alice@partner.com', `${authserv}; dkim=pass header.i=@partner.com`).verified).toBe(true);
    });

    test('an unaligned signing domain does not verify', () => {
        expect(request('alice@partner.com', `${authserv}; dkim=pass header.d=attacker.net`).verified).toBe(false);
    });

    test('a signing domain that only starts like the sender is not the sender', () => {
        for (const tail of ['/', '?', '#', '\\', ':', '(']) {
            const signer = `partner.com${tail}.attacker.net`;
            const { verified } = request('alice@partner.com', `${authserv}; dkim=pass header.d=${signer}`);
            expect({ signer, verified }).toEqual({ signer, verified: false });
        }
    });

    test('a dkim=fail does not verify', () => {
        expect(request('alice@partner.com', `${authserv}; dkim=fail header.d=partner.com`).verified).toBe(false);
    });

    test('no Authentication-Results header does not verify', () => {
        expect(request('alice@partner.com').verified).toBe(false);
    });

    test('a header from a different authserv-id is ignored', () => {
        expect(request('alice@partner.com', `relay.other.net; dkim=pass header.d=partner.com`).verified).toBe(false);
    });

    test('a forged pass below our genuine fail is ignored', () => {
        // Only the topmost header counts, so a genuine fail on top wins over a pass beneath it.
        const verdict = request(
            'alice@partner.com',
            `${authserv}; dkim=fail header.d=partner.com`,
            `${authserv}; dkim=pass header.d=partner.com`,
        );
        expect(verdict.verified).toBe(false);
    });

    // Postfix strips every inbound header, so ours on top is the only one that was delivered here.
    test('ours below a header from another server does not verify', () => {
        const verdict = request(
            'alice@partner.com',
            'mx.google.com; dkim=pass header.i=@partner.com',
            `${authserv}; dkim=pass header.d=partner.com`,
        );
        expect(verdict.verified).toBe(false);
    });

    test('ours on top verifies whatever sits below it', () => {
        const verdict = request(
            'alice@partner.com',
            `${authserv}; dkim=pass header.d=partner.com`,
            'mx.google.com; dkim=fail header.i=@partner.com',
        );
        expect(verdict.verified).toBe(true);
    });

    // OpenDKIM strips a forged header only when its authserv-id is written in plain ASCII, so only that form is ours.
    test('our authserv-id written with a no-break space or a Kelvin sign is not ours', () => {
        const nbsp = String.fromCharCode(0xa0);
        const kelvin = String.fromCharCode(0x212a);
        expect(request('alice@partner.com', `${nbsp}${authserv}; dkim=pass header.d=partner.com`).verified).toBe(false);
        expect(request('alice@partner.com', `${authserv}${nbsp}; dkim=pass header.d=partner.com`).verified).toBe(false);
        const kelvinVerdict = verifyImipSender(
            [`${kelvin}eep.example; dkim=pass header.d=partner.com`],
            'keep.example',
            'partner.com',
        );
        expect(kelvinVerdict.verified).toBe(false);
    });

    test('our authserv-id with a version number is ours', () => {
        expect(request('alice@partner.com', `${authserv} 1; dkim=pass header.d=partner.com`).verified).toBe(true);
    });

    test('domainsAligned covers exact, subdomain, and unrelated', () => {
        expect(domainsAligned('partner.com', 'partner.com')).toBe(true);
        expect(domainsAligned('mail.partner.com', 'partner.com')).toBe(true);
        expect(domainsAligned('partner.com', 'partner.com.evil.net')).toBe(false);
        expect(domainsAligned('partner.com', 'attacker.net')).toBe(false);
        expect(domainsAligned('evilpartner.com', 'partner.com')).toBe(false);
        expect(domainsAligned('partner.com', 'evilpartner.com')).toBe(false);
    });
});

describe('iMIP inbound authentication (integration)', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    const invite = (uid: string, method: 'REQUEST' | 'CANCEL', summary: string) =>
        [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            `METHOD:${method}`,
            'PRODID:-//Partner//Calendar//EN',
            'BEGIN:VEVENT',
            `UID:${uid}`,
            `SUMMARY:${summary}`,
            'DTSTART:20261105T120000Z',
            'DTEND:20261105T130000Z',
            'SEQUENCE:0',
            method === 'CANCEL' ? 'STATUS:CANCELLED' : 'STATUS:CONFIRMED',
            'ORGANIZER;CN="Alice Partner":mailto:alice@partner.com',
            `ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;CN="Charlie":mailto:${ctx.charlie.user.email}`,
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');

    // Deliver an invite to Charlie with an explicit set of Authentication-Results header lines (in
    // document order, topmost first) — none passed means the message carries no such header.
    async function deliver(method: 'REQUEST' | 'CANCEL', ics: string, authResults: string[]): Promise<void> {
        const headerLines = authResults.map((v) => `Authentication-Results: ${v}`);
        const eml = [
            'From: alice@partner.com',
            ...headerLines,
            `To: ${ctx.charlie.user.email}`,
            `Subject: ${method === 'CANCEL' ? 'Cancelled' : 'Invitation'}: Partner Meeting`,
            'MIME-Version: 1.0',
            'Content-Type: multipart/mixed; boundary="verif-boundary"',
            '',
            '--verif-boundary',
            'Content-Type: text/plain',
            '',
            'Calendar invitation attached.',
            '--verif-boundary',
            `Content-Type: text/calendar; method=${method}; charset=utf-8`,
            'Content-Disposition: attachment; filename="invite.ics"',
            '',
            ics,
            '--verif-boundary--',
        ].join('\r\n');

        const res = await authedRequest(ctx.charlie.user.sessionToken, `/mail/deliver/${ctx.charlie.user.email}`, {
            method: 'POST',
            body: new TextEncoder().encode(eml).buffer,
        });
        // Delivery always succeeds — an unverified invite is kept as an attachment, never rejected.
        expect(res.status).toBe(200);
    }

    async function titlesOf(uid: string, until = '2026-11-06'): Promise<string[]> {
        const from = Math.floor(new Date('2026-11-01').getTime() / 1000);
        const to = Math.floor(new Date(until).getTime() / 1000);
        const res = await authedRequest(
            ctx.charlie.user.sessionToken,
            `/calendar/${ctx.charlie.user.id}/event-range/${from}/${to}`,
        );
        const events = await assertJson<CalendarEventOccurrence[]>(res);
        return events.filter((e) => e.uid === uid).map((e) => e.title);
    }

    async function eventExists(uid: string): Promise<boolean> {
        return (await titlesOf(uid)).length > 0;
    }

    // Aligned DKIM pass as our verifying MTA would prepend it.
    const pass = (domain = 'partner.com') => `${getMailDomain()}; dkim=pass header.d=${domain}`;

    test('(a) a REQUEST with an aligned dkim=pass creates the event', async () => {
        const uid = 'verif-a@partner.com';
        await deliver('REQUEST', invite(uid, 'REQUEST', 'Partner Meeting A'), [pass()]);
        expect(await eventExists(uid)).toBe(true);
    });

    const request = (...events: string[][]) =>
        [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'METHOD:REQUEST',
            'PRODID:-//Partner//Calendar//EN',
            ...events.flatMap((lines) => [
                'BEGIN:VEVENT',
                ...lines,
                'SEQUENCE:0',
                'STATUS:CONFIRMED',
                'ORGANIZER;CN="Alice Partner":mailto:alice@partner.com',
                `ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION:mailto:${ctx.charlie.user.email}`,
                'END:VEVENT',
            ]),
            'END:VCALENDAR',
        ].join('\r\n');

    test('(a2) a REQUEST with several events files the first, the one its card in Mail shows', async () => {
        const [first, second] = ['verif-first@partner.com', 'verif-second@partner.com'];
        const times = ['DTSTART:20261105T140000Z', 'DTEND:20261105T150000Z'];

        await deliver('REQUEST', request([`UID:${first}`, ...times], [`UID:${second}`, ...times]), [pass()]);

        expect(await eventExists(first)).toBe(true);
        expect(await eventExists(second)).toBe(false);
    });

    test('(a3) a REQUEST files a series with its first 49 changed dates', async () => {
        const uid = 'verif-changed-dates@partner.com';
        const day = (i: number) => new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10).replaceAll('-', '');
        const at = (i: number) => [`DTSTART:${day(i)}T140000Z`, `DTEND:${day(i)}T150000Z`];
        const changed = Array.from({ length: 52 }, (_, i) => [
            `UID:${uid}`,
            `SUMMARY:Changed ${i}`,
            `RECURRENCE-ID:${day(i)}T140000Z`,
            ...at(i),
        ]);

        const master = [`UID:${uid}`, 'SUMMARY:Series', 'RRULE:FREQ=DAILY;UNTIL=20270131T140000Z', ...at(0)];
        await deliver('REQUEST', request(master, ...changed), [pass()]);

        const titles = await titlesOf(uid, '2027-01-31');
        expect(titles).toContain('Changed 48');
        expect(titles).not.toContain('Changed 49');
        expect(titles).toContain('Series');
    });

    test('(b) a REQUEST with no Authentication-Results is not processed', async () => {
        const uid = 'verif-b@partner.com';
        await deliver('REQUEST', invite(uid, 'REQUEST', 'Partner Meeting B'), []);
        expect(await eventExists(uid)).toBe(false);
    });

    test('(c) a dkim=pass whose header.d is unaligned with From is not processed', async () => {
        const uid = 'verif-c@partner.com';
        await deliver('REQUEST', invite(uid, 'REQUEST', 'Partner Meeting C'), [pass('attacker.net')]);
        expect(await eventExists(uid)).toBe(false);
    });

    test('(d) a CANCEL without a pass leaves an existing invited event untouched', async () => {
        const uid = 'verif-d@partner.com';
        // A genuine, verified invite lands first.
        await deliver('REQUEST', invite(uid, 'REQUEST', 'Partner Meeting D'), [pass()]);
        expect(await eventExists(uid)).toBe(true);
        // A spoofed CANCEL (no DKIM pass) must not delete the victim's meeting.
        await deliver('CANCEL', invite(uid, 'CANCEL', 'Partner Meeting D'), []);
        expect(await eventExists(uid)).toBe(true);
    });

    test('(e) a forged pass below a genuine fail is ignored (topmost header wins)', async () => {
        const uid = 'verif-e@partner.com';
        // Topmost is the genuine result our MTA prepended (fail); the forged aligned pass sits below it.
        await deliver('REQUEST', invite(uid, 'REQUEST', 'Partner Meeting E'), [
            `${getMailDomain()}; dkim=fail header.d=partner.com`,
            `${getMailDomain()}; dkim=pass header.d=partner.com`,
        ]);
        expect(await eventExists(uid)).toBe(false);
    });
});
