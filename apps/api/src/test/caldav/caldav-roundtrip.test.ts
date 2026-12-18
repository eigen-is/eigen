import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { CalendarEvent, CalendarEventOccurrence } from '@workspace/lib/types/calendar';
import ICAL from 'ical.js';
import type { Calendar } from '../../lib/calendar/calendar';
import { getHome } from '../../lib/home/get-home';
import { parseIcs, parseResource, serializeEventForImip } from '../../lib/ical';
import type { OutboundMail } from '../../lib/mailer/mailer';
import * as mailer from '../../lib/mailer/mailer';
import { davRequest } from '../dav-test-helpers';
import { vcal } from '../ics-test-helpers';
import { testRef } from '../reference-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestUser } from '../setup';
import { assertJson, call, eventually, findOrFail, getTestContext, present } from '../setup';

const zone = (tzid: string, daylight: string[], standard: string[]) => [
    'BEGIN:VTIMEZONE',
    `TZID:${tzid}`,
    'BEGIN:DAYLIGHT',
    ...daylight,
    'END:DAYLIGHT',
    'BEGIN:STANDARD',
    ...standard,
    'END:STANDARD',
    'END:VTIMEZONE',
];

const VTZ_NY = zone(
    'America/New_York',
    [
        'TZOFFSETFROM:-0500',
        'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
        'DTSTART:20070311T020000',
        'TZNAME:EDT',
        'TZOFFSETTO:-0400',
    ],
    [
        'TZOFFSETFROM:-0400',
        'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
        'DTSTART:20071104T020000',
        'TZNAME:EST',
        'TZOFFSETTO:-0500',
    ],
);

const VTZ_AMS = zone(
    'Europe/Amsterdam',
    [
        'TZOFFSETFROM:+0100',
        'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
        'DTSTART:19810329T020000',
        'TZNAME:CEST',
        'TZOFFSETTO:+0200',
    ],
    [
        'TZOFFSETFROM:+0200',
        'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
        'DTSTART:19961027T030000',
        'TZNAME:CET',
        'TZOFFSETTO:+0100',
    ],
);

const vevent = (uid: string, lines: string[]) => ['BEGIN:VEVENT', `UID:${uid}`, ...lines, 'END:VEVENT'];

const HOUR = 3600_000;

// The one VEVENT of a resource that has no RECURRENCE-ID, and the one that has.
const masterIn = (ics: string) =>
    findOrFail(parseResource(ics).getAllSubcomponents('vevent'), (v) => !v.hasProperty('recurrence-id'));
const overrideIn = (ics: string) =>
    findOrFail(parseResource(ics).getAllSubcomponents('vevent'), (v) => v.hasProperty('recurrence-id'));

// The time ical.js itself reads, through the VTIMEZONE of the file: it has no IANA fallback, as our parser has.
function timeOf(component: ICAL.Component, name: string): ICAL.Time {
    const value = component.getFirstPropertyValue(name);
    if (!(value instanceof ICAL.Time)) throw new Error(`${name} is not a time: ${value}`);
    return value;
}

// Runs `run` with every mail caught instead of sent; `sent` reads what was caught so far.
async function mailing<T>(run: (sent: () => OutboundMail[]) => Promise<T>): Promise<T> {
    const mail = spyOn(mailer, 'sendMail').mockResolvedValue(true);
    mail.mockClear();
    try {
        return await run(() => mail.mock.calls.map(([sent]) => sent));
    } finally {
        mail.mockRestore();
    }
}

const untilMailed = (sent: () => OutboundMail[], address: string) =>
    eventually(
        async () => sent().find((mail) => mail.to.some((to) => to.address === address)),
        `the mail to ${address}`,
    );

describe('CalDAV round-trip fidelity', () => {
    let alice: TestUser;
    let calendar: Calendar;
    let calendarId: string;

    beforeAll(async () => {
        alice = (await getTestContext()).alice.user;
        calendar = (await getHome(alice.id)).calendar;
        calendarId = findOrFail(await calendar.getCalendars(), (c) => c.isDefault).id;
    });

    const davPath = (uri: string) => `/dav/calendars/${alice.id}/${calendarId}/${uri}`;

    const putIcs = async (uid: string, ...blocks: string[][]) =>
        (
            await davRequest('PUT', davPath(`${uid}.ics`), {
                email: alice.email,
                headers: { 'Content-Type': 'text/calendar; charset=utf-8' },
                body: vcal(...blocks),
            })
        ).status;

    async function getIcs(uid: string): Promise<string> {
        const { uri } = findOrFail(await calendar.listResources(calendarId), (r) => r.uid === uid);
        const res = await davRequest('GET', davPath(uri), { email: alice.email });
        expect(res.status).toBe(200);
        return res.text();
    }

    // Stores one VEVENT under a uid of its own, which it answers.
    async function stored(lines: string[], zones: string[] = []): Promise<string> {
        const uid = crypto.randomUUID();
        expect(await putIcs(uid, zones, vevent(uid, lines))).toBe(201);
        return uid;
    }

    const rowOf = async (uid: string) => findOrFail(await calendar.getEventsByUid(uid), (e) => !e.parentEventId);

    // What the web app draws of one event between two dates, in order.
    async function drawn(uid: string, from: string, to: string): Promise<CalendarEventOccurrence[]> {
        const range = `${Date.parse(from) / 1000}/${Date.parse(to) / 1000}`;
        const occurrences = await assertJson<CalendarEventOccurrence[]>(
            await call(alice, 'GET', `/calendar/${alice.id}/event-range/${range}`),
        );
        return occurrences.filter((o) => o.uid === uid).sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
    }
    const startsOf = async (uid: string, from: string, to: string) =>
        (await drawn(uid, from, to)).map((o) => o.startTime.toISOString());

    const webUrl = (eventId = '') => `/calendar/${alice.id}/calendars/${calendarId}/events/${eventId}`;
    const webSave = async (eventId: string, body: object) =>
        assertJson<CalendarEvent>(await call(alice, 'PUT', webUrl(eventId), body));

    // The whole seam end to end: a client writes a kitchen sink, the web app renames it through the REST
    // route, and the client reads its own bytes back with nothing but the title (and the stamps a write
    // always moves) changed.
    describe('a web edit of a client-written event', () => {
        // Every property in jCal form, keyed by name: ical.js reorders parameters and rewrites escapes,
        // so only name + parameters + values decide equality.
        const snapshot = (comp: ICAL.Component): Record<string, unknown[]> => {
            const out: Record<string, unknown[]> = {};
            for (const prop of comp.getAllProperties()) (out[prop.name] ??= []).push(prop.toJSON());
            for (const sub of comp.getAllSubcomponents()) (out[`${sub.name}/`] ??= []).push(snapshot(sub));
            return out;
        };

        test('everything the client wrote survives, and only the title moves', async () => {
            const uid = await stored(
                [
                    'DTSTAMP:20260101T000000Z',
                    'CREATED:20251201T090000Z',
                    'LAST-MODIFIED:20251215T090000Z',
                    'SEQUENCE:2',
                    'SUMMARY:Kitchen sink',
                    'DESCRIPTION:has a ; semicolon and a , comma',
                    'DTSTART;TZID=America/New_York:20260415T120000',
                    'DTEND;TZID=America/New_York:20260415T130000',
                    'RRULE:FREQ=WEEKLY;COUNT=10',
                    'RDATE;TZID=America/New_York:20260501T120000',
                    'GEO:52.37;4.89',
                    'CATEGORIES:work,travel',
                    'ATTACH;FMTTYPE=text/plain;VALUE=URI:https://example.com/agenda.txt',
                    'X-APPLE-STRUCTURED-LOCATION;VALUE=URI;X-ADDRESS="Herengracht 1\\nAmsterdam";X-APPLE-RADIUS=49;X-TITLE=Office:geo:52.37,4.89',
                    // The calendar's owner: an event somebody else organizes is an invitation, which refuses the rename.
                    `ORGANIZER;CN=Alice:mailto:${alice.email}`,
                    'ATTENDEE;CUTYPE=ROOM;ROLE=OPT-PARTICIPANT;PARTSTAT=ACCEPTED;CN=Room 42:mailto:room42@x.com',
                    'BEGIN:VALARM',
                    'ACTION:AUDIO',
                    'TRIGGER;RELATED=END:-PT10M',
                    'ATTACH;FMTTYPE=audio/basic:ftp://example.com/pub/sounds/bell-01.aud',
                    'END:VALARM',
                ],
                VTZ_NY,
            );
            const before = snapshot(masterIn(await getIcs(uid)));
            expect(Object.keys(before)).toEqual(
                expect.arrayContaining([
                    'geo',
                    'rdate',
                    'categories',
                    'attach',
                    'x-apple-structured-location',
                    'valarm/',
                ]),
            );

            // The room hears of the rename after the save answers: a mail still on its way would reach the next test.
            await mailing(async (sent) => {
                await webSave((await rowOf(uid)).id, { title: 'Kitchen sink, renamed' });
                await untilMailed(sent, 'room42@x.com');
            });

            const after = snapshot(masterIn(await getIcs(uid)));
            expect(after['summary']).toEqual([['summary', {}, 'text', 'Kitchen sink, renamed']]);
            // A title is not a significant change (RFC 5545 §3.8.7.4), so even SEQUENCE holds still.
            const { summary: _was, 'last-modified': _wasModified, dtstamp: _wasStamped, ...kept } = before;
            const { summary: _is, 'last-modified': _isModified, dtstamp: _isStamped, ...served } = after;
            expect(served).toEqual(kept);
        });
    });

    // An edit form posts the whole event back: the title plus the start, the end, the all-day flag it
    // rendered and the zone it labelled them with — the browser's, for an event the file wrote in UTC,
    // floating or a zone of its own. A save that names the same instants is the title-only change it
    // looks like, so no time property, no VTIMEZONE and no SEQUENCE moves.
    describe('a web save that states the same WHEN', () => {
        const VTZ_CUSTOM = [
            'BEGIN:VTIMEZONE',
            'TZID:Custom/Amsterdam',
            'BEGIN:STANDARD',
            'DTSTART:19700101T000000',
            'TZOFFSETFROM:+0200',
            'TZOFFSETTO:+0200',
            'TZNAME:CUS',
            'END:STANDARD',
            'END:VTIMEZONE',
        ];
        const CUSTOM_HOUR = [
            'DTSTART;TZID=Custom/Amsterdam:20260928T100000',
            'DTEND;TZID=Custom/Amsterdam:20260928T110000',
        ];
        const UTC_HOUR = ['DTSTART:20260929T080000Z', 'DTEND:20260929T090000Z'];

        // Everything a resource says about WHEN its event is, in jCal form: the time properties of the
        // VEVENT plus every zone the file defines for them.
        async function whenOf(uid: string): Promise<Record<string, unknown>> {
            const ics = await getIcs(uid);
            const event = masterIn(ics);
            return {
                dtstart: event.getFirstProperty('dtstart')?.toJSON(),
                dtend: event.getFirstProperty('dtend')?.toJSON(),
                duration: event.getFirstProperty('duration')?.toJSON(),
                sequence: event.getFirstPropertyValue('sequence'),
                zones: parseResource(ics)
                    .getAllSubcomponents('vtimezone')
                    .map((v) => v.getFirstPropertyValue('tzid')),
            };
        }
        const inAmsterdam = (name: 'dtstart' | 'dtend', local: string) => [
            name,
            { tzid: 'Europe/Amsterdam' },
            'date-time',
            local,
        ];

        // A form save: the title beside the times it rendered, labelled with the browser's zone.
        const dialogSave = (row: CalendarEvent, title: string, shift: { start?: number; end?: number } = {}) =>
            webSave(row.id, {
                title,
                startTime: new Date(row.startTime.getTime() + (shift.start ?? 0)),
                endTime: new Date(row.endTime.getTime() + (shift.end ?? 0)),
                allDay: row.allDay,
                timezone: row.allDay ? null : 'Europe/Amsterdam',
            });

        test.each([
            [
                'a UTC event keeps its Z form, its zones and its SEQUENCE',
                { dtstart: ['dtstart', {}, 'date-time', '2026-09-29T08:00:00Z'], sequence: 3, zones: [] },
                [...UTC_HOUR, 'SEQUENCE:3'],
                [],
            ],
            [
                'a client-defined zone keeps its own TZID and its own VTIMEZONE',
                {
                    dtstart: ['dtstart', { tzid: 'Custom/Amsterdam' }, 'date-time', '2026-09-28T10:00:00'],
                    sequence: 1,
                    zones: ['Custom/Amsterdam'],
                },
                [...CUSTOM_HOUR, 'SEQUENCE:1'],
                VTZ_CUSTOM,
            ],
            [
                'a floating event stays floating',
                { dtstart: ['dtstart', {}, 'date-time', '2026-09-27T09:00:00'], zones: [] },
                ['DTSTART:20260927T090000', 'DTEND:20260927T100000'],
                [],
            ],
            [
                'an all-day event keeps its DATE form',
                { dtstart: ['dtstart', {}, 'date', '2026-09-30'], zones: [] },
                ['DTSTART;VALUE=DATE:20260930', 'DTEND;VALUE=DATE:20261001'],
                [],
            ],
        ])('%s', async (_what, written, lines, zones) => {
            const uid = await stored([...lines, 'SUMMARY:From the client'], zones);
            const before = await whenOf(uid);
            expect(before).toMatchObject(written);

            const updated = await dialogSave(await rowOf(uid), 'Renamed from the web');

            expect(updated.title).toBe('Renamed from the web');
            expect(await whenOf(uid)).toEqual(before);
        });

        test('an organized event tells its guests about the new title without rescheduling them', async () => {
            const guest = `${crypto.randomUUID()}@external.com`;
            const uid = await stored([
                ...UTC_HOUR,
                'SEQUENCE:4',
                'SUMMARY:Guest event',
                `ORGANIZER;CN=Alice:mailto:${alice.email}`,
                `ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION:mailto:${guest}`,
            ]);
            const before = await whenOf(uid);

            const [updated, mail] = await mailing(async (sent) => [
                await dialogSave(await rowOf(uid), 'Guest event (renamed)'),
                await untilMailed(sent, guest),
            ]);

            expect(await whenOf(uid)).toEqual(before);
            expect(updated.sequence).toBe(4);
            // The guest is told the title moved, and the message that tells them is the same revision
            // at the same instant: nothing for a client to reschedule.
            expect(mail.subject).toBe('Updated invitation: Guest event (renamed)');
            const { content } = present(mail.icalEvent, 'the calendar part of the mail');
            expect(content).toContain('SEQUENCE:4\r\n');
            expect(content).toContain('DTSTART:20260929T080000Z');
        });

        test('moving an organized event an hour later writes the time and bumps the revision', async () => {
            const guest = `${crypto.randomUUID()}@external.com`;
            const uid = await stored([
                ...UTC_HOUR,
                'SEQUENCE:4',
                'SUMMARY:Guest event',
                `ORGANIZER;CN=Alice:mailto:${alice.email}`,
                `ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION:mailto:${guest}`,
            ]);

            const [updated, mail] = await mailing(async (sent) => [
                await dialogSave(await rowOf(uid), 'Guest event', { start: HOUR, end: HOUR }),
                await untilMailed(sent, guest),
            ]);

            expect(updated.sequence).toBe(5);
            expect(updated.startTime.toISOString()).toBe('2026-09-29T09:00:00.000Z');
            expect(present(mail.icalEvent, 'the calendar part of the mail').content).toContain('SEQUENCE:5\r\n');
            // A real move writes the zone the save states, and the file defines it (RFC 5545 §3.6.5).
            expect(await whenOf(uid)).toMatchObject({
                dtstart: inAmsterdam('dtstart', '2026-09-29T11:00:00'),
                zones: ['Europe/Amsterdam'],
            });
        });

        test("a real move drops the client's zone once nothing references it", async () => {
            const uid = await stored([...CUSTOM_HOUR, 'SUMMARY:Custom zone event'], VTZ_CUSTOM);
            await dialogSave(await rowOf(uid), 'Custom zone event', { start: HOUR, end: HOUR });

            expect(await whenOf(uid)).toMatchObject({
                dtstart: inAmsterdam('dtstart', '2026-09-28T11:00:00'),
                zones: ['Europe/Amsterdam'],
            });
        });

        // An event states its length as a DURATION, or states none at all and takes the hour the row draws
        // it as. Either way the file holds no DTEND for the save to compare its new end against — only the
        // row knows where the event ended.
        test.each([
            ['an end-only move lands on an event whose length is a DURATION', ['DURATION:PT1H']],
            ['an end-only move lands on an event that states no end at all', []],
        ])('%s', async (_what, length) => {
            const uid = await stored(['DTSTART:20260929T080000Z', ...length, 'SUMMARY:No DTEND']);
            const row = await rowOf(uid);
            expect(row.endTime.toISOString()).toBe('2026-09-29T09:00:00.000Z');

            const updated = await dialogSave(row, 'No DTEND', { end: HOUR });

            expect(updated.endTime.toISOString()).toBe('2026-09-29T10:00:00.000Z');
            // RFC 5545 §3.6.1: the written DTEND replaces the DURATION, it never rides beside it.
            expect(await whenOf(uid)).toMatchObject({
                dtstart: inAmsterdam('dtstart', '2026-09-29T10:00:00'),
                dtend: inAmsterdam('dtend', '2026-09-29T12:00:00'),
                duration: undefined,
            });
        });

        // A UTC series moved from a dialog that labels the times "Amsterdam" means that wall clock: written
        // back as UTC, every occurrence past the next DST switch would sit an hour off what the user saw.
        test('a real move of a UTC series writes the zone the save names, so the series holds its wall clock', async () => {
            const uid = await stored([
                'DTSTART:20260928T080000Z',
                'DTEND:20260928T090000Z',
                'RRULE:FREQ=WEEKLY',
                'SEQUENCE:2',
                'SUMMARY:Weekly stand-up',
            ]);
            const updated = await dialogSave(await rowOf(uid), 'Weekly stand-up', { start: HOUR, end: HOUR });

            // A move is a scheduling change, guests or not (RFC 5546 § 2.1.4).
            expect(updated.sequence).toBe(3);
            expect(await whenOf(uid)).toMatchObject({
                dtstart: inAmsterdam('dtstart', '2026-09-28T11:00:00'),
                dtend: inAmsterdam('dtend', '2026-09-28T12:00:00'),
                zones: ['Europe/Amsterdam'],
            });
            // Amsterdam is on CET by then: 11:00 there is 10:00Z, not the 09:00Z a UTC DTSTART would give.
            expect(await startsOf(uid, '2026-11-01', '2026-11-08')).toEqual(['2026-11-02T10:00:00.000Z']);
        });
    });

    describe('EXDATE forms', () => {
        // Exchange, Outlook and several CalDAV clients write the EXDATE in UTC; the key must still be the
        // wall-clock date of the series, not the UTC date.
        test('EXDATE in UTC (Z) form cancels the intended occurrence', async () => {
            const uid = await stored(
                [
                    'DTSTART;TZID=America/New_York:20260305T230000',
                    'DTEND;TZID=America/New_York:20260306T000000',
                    'RRULE:FREQ=WEEKLY',
                    'EXDATE:20260320T030000Z',
                    'SUMMARY:UTC exdate series',
                ],
                VTZ_NY,
            );
            expect(await startsOf(uid, '2026-03-01', '2026-04-01')).toEqual([
                '2026-03-06T04:00:00.000Z',
                '2026-03-13T03:00:00.000Z',
                '2026-03-27T03:00:00.000Z',
            ]);
        });

        test('DATE-form EXDATE cancels an all-day occurrence', async () => {
            const uid = await stored([
                'DTSTART;VALUE=DATE:20260406',
                'DTEND;VALUE=DATE:20260407',
                'RRULE:FREQ=WEEKLY',
                'EXDATE;VALUE=DATE:20260413',
                'SUMMARY:All-day series',
            ]);
            const april = await drawn(uid, '2026-04-01', '2026-05-01');
            expect(april.map((o) => o.occurrenceDate)).toEqual(['2026-04-06', '2026-04-20', '2026-04-27']);
        });
    });

    describe('round-trip fidelity (PUT → store → GET → re-parse)', () => {
        // RFC 5545 §3.6.5 requires a VTIMEZONE per referenced TZID. Without one, a strict parser reads the wall
        // time as floating and the instant shifts.
        test('a TZID event is served at its wall-clock time with a VTIMEZONE, and parses back to its instant', async () => {
            const uid = await stored(
                [
                    'DTSTART;TZID=America/New_York:20260305T230000',
                    'DTEND;TZID=America/New_York:20260306T000000',
                    'SUMMARY:RT instant',
                ],
                VTZ_NY,
            );
            const ics = await getIcs(uid);
            expect(ics).toContain('DTSTART;TZID=America/New_York:20260305T230000');
            expect(ics).toContain('BEGIN:VTIMEZONE\r\nTZID:America/New_York');
            expect(parseIcs(ics).events.map((e) => e.startTime.toISOString())).toEqual(['2026-03-06T04:00:00.000Z']);

            const dtstart = timeOf(masterIn(ics), 'dtstart');
            expect(dtstart.zone.tzid).toBe('America/New_York');
            expect(dtstart.toJSDate().toISOString()).toBe('2026-03-06T04:00:00.000Z');
        });

        // RECURRENCE-ID names the ORIGINAL occurrence, not the override's moved start: a moved rid matches no
        // occurrence, and clients render the original slot too.
        test('moved override round-trips RECURRENCE-ID as the original occurrence time', async () => {
            const uid = crypto.randomUUID();
            const status = await putIcs(
                uid,
                vevent(uid, [
                    'DTSTART:20260401T100000Z',
                    'DTEND:20260401T110000Z',
                    'RRULE:FREQ=WEEKLY',
                    'SUMMARY:UTC series',
                ]),
                vevent(uid, [
                    'RECURRENCE-ID:20260408T100000Z',
                    'DTSTART:20260408T140000Z',
                    'DTEND:20260408T150000Z',
                    'SUMMARY:UTC series (moved)',
                ]),
            );
            expect(status).toBe(201);

            const override = overrideIn(await getIcs(uid));
            expect(timeOf(override, 'recurrence-id').toJSDate().toISOString()).toBe('2026-04-08T10:00:00.000Z');
            expect(timeOf(override, 'dtstart').toJSDate().toISOString()).toBe('2026-04-08T14:00:00.000Z');
        });

        test('moved override of a TZID series echoes the rid in the master timezone', async () => {
            const uid = crypto.randomUUID();
            const status = await putIcs(
                uid,
                VTZ_NY,
                vevent(uid, [
                    'DTSTART;TZID=America/New_York:20260305T230000',
                    'DTEND;TZID=America/New_York:20260305T235000',
                    'RRULE:FREQ=WEEKLY',
                    'SUMMARY:NY series',
                ]),
                vevent(uid, [
                    'RECURRENCE-ID;TZID=America/New_York:20260312T230000',
                    'DTSTART;TZID=America/New_York:20260312T210000',
                    'DTEND;TZID=America/New_York:20260312T215000',
                    'SUMMARY:NY series (moved)',
                ]),
            );
            expect(status).toBe(201);
            expect(await getIcs(uid)).toContain('RECURRENCE-ID;TZID=America/New_York:20260312T230000');
        });

        // Apple models "undo delete occurrence" as a re-PUT without the EXDATE; a cancelled exception row left
        // behind would keep the occurrence hidden forever.
        test('removing an EXDATE on re-PUT restores the occurrence (Apple undo)', async () => {
            const series = [
                'DTSTART:20260401T100000Z',
                'DTEND:20260401T110000Z',
                'RRULE:FREQ=WEEKLY',
                'SUMMARY:Undo series',
            ];
            const daysDrawn = async (uid: string) =>
                (await startsOf(uid, '2026-04-01', '2026-05-01')).map((start) => start.slice(0, 10));
            const uid = await stored([...series, 'EXDATE:20260415T100000Z']);
            expect(await daysDrawn(uid)).toEqual(['2026-04-01', '2026-04-08', '2026-04-22', '2026-04-29']);

            expect(await putIcs(uid, vevent(uid, series))).toBe(204);
            expect(await daysDrawn(uid)).toEqual([
                '2026-04-01',
                '2026-04-08',
                '2026-04-15',
                '2026-04-22',
                '2026-04-29',
            ]);
            // The next GET does not teach the client the deletion again.
            const ics = await getIcs(uid);
            expect(ics).not.toContain('STATUS:CANCELLED');
            expect(ics).not.toContain('EXDATE');
        });

        // A PUT replaces the whole resource, so a payload without a master stores a resource without
        // one: the file the client sent IS the resource, and nothing of the old one is kept back.
        test('a master-less PUT replaces the whole resource', async () => {
            const uid = crypto.randomUUID();
            const moved = (summary: string) =>
                vevent(uid, [
                    'RECURRENCE-ID:20260508T100000Z',
                    'DTSTART:20260508T140000Z',
                    'DTEND:20260508T150000Z',
                    `SUMMARY:${summary}`,
                ]);
            const series = vevent(uid, [
                'DTSTART:20260501T100000Z',
                'DTEND:20260501T110000Z',
                'RRULE:FREQ=WEEKLY',
                'EXDATE:20260515T100000Z',
                'SUMMARY:Lone series',
            ]);
            expect(await putIcs(uid, series, moved('Lone series (moved)'))).toBe(201);
            expect(await putIcs(uid, moved('Lone series (moved again)'))).toBe(204);

            const ics = await getIcs(uid);
            expect(ics).toContain('SUMMARY:Lone series (moved again)');
            expect(ics).not.toContain('RRULE:FREQ=WEEKLY');
            expect(ics.split('BEGIN:VEVENT')).toHaveLength(2);
        });

        test('TEXT escaping and long-line folding survive the round-trip', async () => {
            const title = 'Board; agenda: budget, planning\nsecond line';
            const description = `Emoji 😀 and a very long line ${'x'.repeat(200)} with, commas; and\\ backslashes`;
            const escapeText = (s: string) =>
                s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
            const uid = await stored([
                'DTSTART:20260601T100000Z',
                'DTEND:20260601T110000Z',
                `SUMMARY:${escapeText(title)}`,
                `DESCRIPTION:${escapeText(description)}`,
            ]);
            expect(parseIcs(await getIcs(uid)).events).toMatchObject([{ uid, title, description }]);
        });

        // A client that states the length as a DURATION (RFC 5545 §3.6.1) stores the same event as one
        // that spells the DTEND; the resource it reads back carries the end it meant.
        test('a PUT that states its length as a DURATION stores and serves the end it means', async () => {
            const uid = await stored(['DTSTART:20260601T100000Z', 'DURATION:PT3H', 'SUMMARY:Workshop']);
            const hours = { startTime: new Date('2026-06-01T10:00:00Z'), endTime: new Date('2026-06-01T13:00:00Z') };
            expect(await rowOf(uid)).toMatchObject(hours);
            expect(parseIcs(await getIcs(uid)).events).toMatchObject([hours]);
        });
    });

    // One event of the web app, written the way its routes write it.
    const createEvent = (fields: Omit<Parameters<Calendar['createEvent']>[1], 'createByUserId'>) =>
        calendar.createEvent(calendarId, { ...fields, createByUserId: testRef(alice.id) });

    describe('unkeyable recurrenceDate', () => {
        test('an occurrence key the file cannot name is refused at the write boundary', async () => {
            const master = await createEvent({
                title: 'Garbage key series',
                startTime: new Date('2026-06-02T03:00:00Z'),
                endTime: new Date('2026-06-02T03:50:00Z'),
                allDay: false,
                rrule: 'FREQ=DAILY;COUNT=5',
                timezone: 'America/New_York',
            });

            // A RECURRENCE-ID and an EXDATE are both written from this key, so a series can never hold
            // an occurrence nobody can name.
            const refused = await rejectionOf(
                createEvent({
                    title: 'Garbage key series',
                    startTime: new Date('2026-06-03T03:00:00Z'),
                    endTime: new Date('2026-06-03T03:50:00Z'),
                    allDay: false,
                    parentEventId: master.id,
                    recurrenceDate: 'not-a-date',
                    status: 'cancelled',
                    uid: master.uid,
                }),
            );
            expect(refused.message).toContain('Invalid occurrence date');
            expect(await calendar.getEventsByUid(master.uid)).toHaveLength(1);
            expect(await getIcs(master.uid)).not.toContain('EXDATE');
        });
    });

    // "Edit this occurrence" + All day: RECURRENCE-ID keeps the master's value type, or the override is
    // orphaned and the original occurrence renders beside it.
    describe('an override toggled across all-day', () => {
        const TIMED = {
            startTime: new Date('2026-09-27T22:30:00Z'), // Mon 28 Sep 00:30 Amsterdam
            endTime: new Date('2026-09-27T23:30:00Z'),
            allDay: false,
        };
        const ALL_DAY = {
            startTime: new Date('2026-09-28T00:00:00Z'),
            endTime: new Date('2026-09-29T00:00:00Z'),
            allDay: true,
        };

        test.each([
            [
                'an all-day override of a timed series names the master DATE-TIME',
                TIMED,
                {
                    startTime: new Date('2026-10-05T00:00:00Z'),
                    endTime: new Date('2026-10-06T00:00:00Z'),
                    allDay: true,
                },
                'RECURRENCE-ID;TZID=Europe/Amsterdam:20261005T003000',
            ],
            [
                'a timed override of an all-day series names the master DATE',
                ALL_DAY,
                {
                    startTime: new Date('2026-10-05T08:00:00Z'),
                    endTime: new Date('2026-10-05T09:00:00Z'),
                    allDay: false,
                },
                'RECURRENCE-ID;VALUE=DATE:20261005',
            ],
        ])('%s', async (_what, series, moved, recurrenceId) => {
            const master = await createEvent({
                title: 'Series',
                ...series,
                rrule: 'FREQ=WEEKLY;COUNT=4',
                timezone: 'Europe/Amsterdam',
            });
            await createEvent({
                title: 'Override',
                ...moved,
                timezone: 'Europe/Amsterdam',
                parentEventId: master.id,
                recurrenceDate: '2026-10-05',
                uid: master.uid,
            });

            const ics = await getIcs(master.uid);
            expect(ics).toContain(`${recurrenceId}\r\n`);
            const override = findOrFail(parseIcs(ics).events, (e) => e.title === 'Override');
            expect(override).toMatchObject({ ...moved, recurrenceDate: '2026-10-05' });

            const week = await drawn(master.uid, '2026-10-04', '2026-10-07');
            expect(week.map((o) => [o.title, o.allDay])).toEqual([['Override', moved.allDay]]);
        });
    });

    // Apple Calendar and Thunderbird write ORGANIZER:mailto:<the account's own address> on every event
    // they create with guests. That is an organizer-side event, not an invitation from someone else, so
    // the linked-copy guard must leave it editable — by its own client and by the web app.
    describe('ORGANIZER = the calendar owner', () => {
        const HOUR_ON_12_MAY = ['DTSTART:20260512T090000Z', 'DTEND:20260512T100000Z'];
        const newGuest = () => `${crypto.randomUUID()}@external.com`;
        const guestLine = (email: string) => `ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION:mailto:${email}`;

        // As Alice's own client writes it. Her address is in capitals on purpose: an address is
        // case-insensitive, and clients echo what the user typed.
        const own = (summary: string, guests: string[], when = HOUR_ON_12_MAY) => [
            ...when,
            `SUMMARY:${summary}`,
            `ORGANIZER;CN=Alice Test:mailto:${alice.email.toUpperCase()}`,
            `ATTENDEE;PARTSTAT=ACCEPTED;CN=Alice Test:mailto:${alice.email}`,
            ...guests.map(guestLine),
        ];
        const emailsOf = (event: { data: CalendarEvent['data'] }) => event.data?.attendees?.map((a) => a.email);

        test("a client's own later PUT changes title, time and attendees", async () => {
            const [first, second] = [newGuest(), newGuest()];
            const uid = await stored(own('Design review', [first]));
            const later = ['DTSTART:20260512T140000Z', 'DTEND:20260512T150000Z'];
            expect(await putIcs(uid, vevent(uid, own('Design review (moved)', [first, second], later)))).toBe(204);

            const [occurrence, ...others] = await drawn(uid, '2026-05-01', '2026-06-01');
            expect(others).toEqual([]);
            expect(occurrence.title).toBe('Design review (moved)');
            expect(occurrence.startTime.toISOString()).toBe('2026-05-12T14:00:00.000Z');
            expect(emailsOf(occurrence)).toEqual([alice.email, first, second]);
            expect(await getIcs(uid)).toContain('SUMMARY:Design review (moved)');
        });

        test('the web route edits it and fans out to the guests as organizer', async () => {
            const guest = newGuest();
            const uid = await stored(own('Design review', [guest]));
            const { id, sequence } = await rowOf(uid);

            const [updated, mail] = await mailing(async (sent) => [
                await webSave(id, { title: 'Design review (web)' }),
                await untilMailed(sent, guest),
            ]);

            expect(updated.title).toBe('Design review (web)');
            // A title is not a scheduling change (RFC 5546), so SEQUENCE holds while the guests are
            // still told about it.
            expect(updated.sequence).toBe(sequence);
            expect(mail.subject).toBe('Updated invitation: Design review (web)');
        });

        test('a web edit keeps the ORGANIZER and the guests the client wrote', async () => {
            const guests = [newGuest(), newGuest()];
            const uid = await stored(own('Design review', guests));
            const { id, data } = await rowOf(uid);

            // The edit dialog posts the whole event.data back with its attendee list; EventDataSchema
            // has no organizer, so the payload the route sees carries attendees only.
            await mailing(async (sent) => {
                await webSave(id, { title: 'Design review (web, again)', data });
                await untilMailed(sent, guests[1]);
            });

            const [served] = parseIcs(await getIcs(uid)).events;
            expect(served.title).toBe('Design review (web, again)');
            expect(present(served.data?.organizer, 'the organizer').email.toLowerCase()).toBe(alice.email);
            expect(emailsOf(served)).toEqual([alice.email, ...guests]);
        });

        test('a CalDAV PUT without ORGANIZER removes it — the protocol stays a full-resource replace', async () => {
            const guest = newGuest();
            const lines = [...HOUR_ON_12_MAY, 'SUMMARY:Solo block', guestLine(guest)];
            const uid = await stored([...lines, `ORGANIZER;CN=Alice Test:mailto:${alice.email}`]);
            expect(masterIn(await getIcs(uid)).getFirstPropertyValue('organizer')).toBe(`mailto:${alice.email}`);

            expect(await putIcs(uid, vevent(uid, lines))).toBe(204);
            const replaced = masterIn(await getIcs(uid));
            expect(replaced.hasProperty('organizer')).toBe(false);
            expect(replaced.getFirstPropertyValue('attendee')).toBe(`mailto:${guest}`);
        });

        test('a PUT cannot forge the organizer link a reply is routed on', async () => {
            const uid = await stored([
                ...HOUR_ON_12_MAY,
                'SUMMARY:Forged link',
                'ORGANIZER;CN=Mallory:mailto:mallory@evil.example',
                'X-EIGEN-ORGANIZER-USER:victim-uuid',
                'X-EIGEN-ORGANIZER-EVENT:victim-event',
                'X-EIGEN-EVENT-ID:victim-row',
                'X-EIGEN-COLOR:#000000',
            ]);
            const row = await rowOf(uid);
            expect(row.data).toEqual({ organizer: { email: 'mallory@evil.example', name: 'Mallory' } });
            expect(row.id).not.toBe('victim-row');
        });

        test('an upper-case MAILTO: scheme names the same owner, and the same guest', async () => {
            const guest = newGuest();
            // RFC 5545 values carry a URI: its scheme is case-insensitive and clients emit both.
            const lines = (summary: string) => [
                ...HOUR_ON_12_MAY,
                `SUMMARY:${summary}`,
                `ORGANIZER;CN=Alice Test:MAILTO:${alice.email}`,
                `ATTENDEE;PARTSTAT=NEEDS-ACTION:MAILTO:${guest}`,
            ];
            const uid = await stored(lines('Budget'));
            expect(await putIcs(uid, vevent(uid, lines('Budget (moved)')))).toBe(204);

            const row = await rowOf(uid);
            expect(row.title).toBe('Budget (moved)');
            expect(present(row.data?.organizer, 'the organizer').email).toBe(alice.email);
            expect(emailsOf(row)).toEqual([guest]);
        });

        test('a CalDAV PUT mails the guests nothing — invitations fan out from the web route only', async () => {
            const guest = newGuest();
            await mailing(async (sent) => {
                const uid = await stored(own('Quiet sync', [guest]));
                expect(await putIcs(uid, vevent(uid, own('Quiet sync (moved)', [guest])))).toBe(204);

                // A device sync mails nobody, so there is nothing of its own to wait for. The control is a web
                // edit of the same event, made second: it mails the guest through the path a PUT must not take.
                await webSave((await rowOf(uid)).id, { title: 'Quiet sync (web)' });
                await untilMailed(sent, guest);

                expect(sent().map((mail) => mail.subject)).toEqual(['Updated invitation: Quiet sync (web)']);
            });
        });

        test('the web route deletes it without composing a decline', async () => {
            const guest = newGuest();
            const uid = await stored(own('Design review', [guest]));
            await mailing(async (sent) => {
                const res = await call(alice, 'DELETE', webUrl((await rowOf(uid)).id));
                expect(res.status).toBe(200);
                // The organizer deleting cancels for the guests; a decline REPLY beside that mail would mean the
                // event was read as someone else's invitation.
                await untilMailed(sent, guest);
                expect(sent().map((mail) => mail.subject)).toEqual(['Canceled: Design review']);
            });
            const read = await davRequest('GET', davPath(`${uid}.ics`), { email: alice.email });
            expect(read.status).toBe(404);
        });

        // The PUT path follows the organizer stamp the server writes, and a resource a client created
        // carries none: the ORGANIZER address it names is its own to rewrite.
        test("an ORGANIZER address of its own does not lock a client's resource", async () => {
            const foreign = (summary: string) => [
                ...HOUR_ON_12_MAY,
                `SUMMARY:${summary}`,
                'ORGANIZER;CN=External Org:mailto:ext-organizer@external.com',
                guestLine(alice.email),
            ];
            const uid = await stored(foreign('Partner sync'));
            expect(await putIcs(uid, vevent(uid, foreign('Partner sync (rewritten)')))).toBe(204);
            expect((await rowOf(uid)).title).toBe('Partner sync (rewritten)');
        });

        // A message leaves with the event's fields, never with the lines the store keeps for itself,
        // whatever the stored resource carries.
        test('no outgoing iMIP message carries an X-EIGEN- line', async () => {
            const guest = newGuest();
            const [created, mail] = await mailing(async (sent) => {
                const res = await call(alice, 'POST', webUrl(), {
                    title: 'Stamped locally',
                    startTime: '2026-05-20T09:00:00.000Z',
                    endTime: '2026-05-20T10:00:00.000Z',
                    allDay: false,
                    data: {
                        color: '#ff8800',
                        attendees: [{ email: guest, status: 'pending', role: 'required' }],
                    },
                });
                return [await assertJson<CalendarEvent>(res), await untilMailed(sent, guest)];
            });
            // The stored file does carry them — that is what makes the assertions below worth making.
            expect(await getIcs(created.uid)).toContain('X-EIGEN-');

            const { content } = present(mail.icalEvent, 'the calendar part of the mail');
            expect(content).toContain('BEGIN:VEVENT');
            for (const body of [content, mail.text, mail.html]) expect(body).not.toContain('X-EIGEN');
        });
    });

    describe('DST-boundary expansion for CalDAV-created events', () => {
        test('weekly 09:30 Europe/Amsterdam keeps its wall-clock time across the fall-back', async () => {
            const uid = await stored(
                [
                    'DTSTART;TZID=Europe/Amsterdam:20261019T093000',
                    'DTEND;TZID=Europe/Amsterdam:20261019T103000',
                    'RRULE:FREQ=WEEKLY',
                    'SUMMARY:Morning standup',
                ],
                VTZ_AMS,
            );
            expect(await startsOf(uid, '2026-10-12', '2026-11-09')).toEqual([
                '2026-10-19T07:30:00.000Z', // CEST (UTC+2)
                '2026-10-26T08:30:00.000Z', // CET (UTC+1), after Oct 25 fall-back
                '2026-11-02T08:30:00.000Z',
            ]);
        });
    });

    // Between two servers the instant must not shift: the mailed ICS carries a VTIMEZONE the receiver can resolve.
    describe('iMIP federation round-trip', () => {
        test('serializeEventForImip emits a VTIMEZONE and the instant survives re-parsing', () => {
            const owner = testRef('u1'.padEnd(32, '0'));
            const event: CalendarEvent = {
                id: 'imip-rt-1',
                calendarId: 'cal-1',
                uid: 'imip-rt@eigen',
                uri: 'imip-rt@eigen.ics',
                title: 'Federated invite',
                description: null,
                location: null,
                startTime: new Date('2026-03-06T04:00:00Z'), // Mar 5 23:00 America/New_York (EST)
                endTime: new Date('2026-03-06T05:00:00Z'),
                allDay: false,
                rrule: 'FREQ=WEEKLY',
                timezone: 'America/New_York',
                parentEventId: null,
                recurrenceDate: null,
                status: 'confirmed',
                sequence: 0,
                etag: 'x',
                data: { organizer: { userId: owner, email: 'alice@a.example' } },
                createByUserId: owner,
                invitation: false,
                createdAt: new Date('2026-01-01T00:00:00Z'),
                updatedAt: new Date('2026-01-01T00:00:00Z'),
            };
            const ics = serializeEventForImip(event, 'REQUEST');
            expect(ics).toContain('BEGIN:VTIMEZONE');
            expect(ics).toContain('TZID:America/New_York');
            expect(ics).toContain('DTSTART;TZID=America/New_York:20260305T230000');

            const [reparsed] = parseIcs(ics).events;
            expect(reparsed.startTime.toISOString()).toBe('2026-03-06T04:00:00.000Z');
            expect(reparsed.timezone).toBe('America/New_York');

            const dtstart = timeOf(masterIn(ics), 'dtstart');
            expect(dtstart.zone.tzid).toBe('America/New_York');
            expect(dtstart.toJSDate().toISOString()).toBe('2026-03-06T04:00:00.000Z');
        });
    });

    // Read through the server's own zone, a floating time shifts with the machine. bun test pins UTC, which hides
    // it, so these tests pin a server far away.
    describe('floating datetimes parse independent of the server timezone', () => {
        let originalTz: string | undefined;

        beforeAll(() => {
            originalTz = process.env.TZ;
            process.env.TZ = 'Asia/Tokyo';
        });

        // bun test runs in UTC with TZ unset, and neither deleting TZ nor assigning undefined brings UTC back.
        afterAll(() => {
            process.env.TZ = originalTz ?? 'UTC';
        });

        test.each([
            [
                'a floating DTSTART maps its wall components to UTC',
                'DTSTART:20260211T230000',
                ['2026-02-11T23:00:00.000Z', '2026-02-11T23:50:00.000Z'],
                null,
            ],
            [
                'a valid IANA TZID without a VTIMEZONE is interpreted in that zone (RFC 7809)',
                'DTSTART;TZID=America/New_York:20260211T230000',
                ['2026-02-12T04:00:00.000Z', '2026-02-12T04:50:00.000Z'],
                'America/New_York',
            ],
            [
                'a non-IANA TZID degrades to the floating UTC mapping',
                'DTSTART;TZID=Customer Standard Time:20260211T230000',
                ['2026-02-11T23:00:00.000Z', '2026-02-11T23:50:00.000Z'],
                null,
            ],
            [
                'a Windows TZID is interpreted in the IANA zone CLDR names for it',
                'DTSTART;TZID=W. Europe Standard Time:20260211T230000',
                ['2026-02-11T22:00:00.000Z', '2026-02-11T22:50:00.000Z'],
                'Europe/Berlin',
            ],
        ])('%s', (_what, dtstart, times, timezone) => {
            // An end without a zone is read in the zone of the start.
            const lines = [dtstart, 'DTEND:20260211T235000', 'SUMMARY:Floating'];
            const [parsed] = parseIcs(vcal(vevent('g-float@eigen', lines))).events;
            expect([parsed.startTime.toISOString(), parsed.endTime.toISOString()]).toEqual(times);
            expect(parsed.timezone).toBe(timezone);
        });

        test('floating EXDATE and RECURRENCE-ID key consistently with floating expansion', () => {
            const { events } = parseIcs(
                vcal(
                    vevent('g-float-keys@eigen', [
                        'DTSTART:20260211T230000',
                        'DTEND:20260211T235000',
                        'RRULE:FREQ=DAILY;COUNT=5',
                        'EXDATE:20260213T230000',
                        'SUMMARY:Floating series',
                    ]),
                    vevent('g-float-keys@eigen', [
                        'RECURRENCE-ID:20260212T230000',
                        'DTSTART:20260212T220000',
                        'DTEND:20260212T225000',
                        'SUMMARY:Floating series (moved)',
                    ]),
                ),
            );
            // Keys are the raw wall dates; the master's startTime maps the same wall components to
            // UTC, so occurrenceDateToString(startTime) lands on the same dates during expansion.
            const master = findOrFail(events, (e) => e.rrule !== null);
            expect(master.startTime.toISOString()).toBe('2026-02-11T23:00:00.000Z');
            const cancelled = findOrFail(events, (e) => e.status === 'cancelled');
            expect(cancelled.recurrenceDate).toBe('2026-02-13');
            const moved = findOrFail(events, (e) => e.title === 'Floating series (moved)');
            expect(moved.recurrenceDate).toBe('2026-02-12');
            expect(moved.startTime.toISOString()).toBe('2026-02-12T22:00:00.000Z');
        });
    });
});
