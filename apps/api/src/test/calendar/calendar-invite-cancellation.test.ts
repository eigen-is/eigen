import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { CalendarEvent, CalendarEventOccurrence, CalendarItem } from '@workspace/lib/types/calendar';
import { getHome } from '../../lib/home';
import { drainHomeDeliveries } from '../../lib/home/home-relay';
import { vcal } from '../ics-test-helpers';
import type { TestContext } from '../setup';
import { assertJson, authedRequest, eventually, findOrFail, getTestContext } from '../setup';

const SERIES_START = '2029-04-02T09:00:00Z';
const SERIES_END = '2029-04-02T10:00:00Z';
const TARGET = '2029-04-09';

describe('Cancellations reaching the guest', () => {
    let ctx: TestContext;
    let aliceCalendarId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        aliceCalendarId = findOrFail(
            await assertJson<CalendarItem[]>(
                await authedRequest(ctx.alice.user.sessionToken, `/calendar/${ctx.alice.user.id}/calendars`),
            ),
            (c) => c.isDefault,
        ).id;
    });

    const guests = () => [{ email: ctx.bob.user.email, name: 'Bob', status: 'pending' as const, role: 'required' }];

    async function post(body: Record<string, unknown>): Promise<CalendarEvent> {
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/calendar/${ctx.alice.user.id}/calendars/${aliceCalendarId}/events`,
            { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
        );
        return assertJson<CalendarEvent>(res);
    }

    async function put(id: string, body: Record<string, unknown>): Promise<void> {
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/calendar/${ctx.alice.user.id}/calendars/${aliceCalendarId}/events/${id}`,
            { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
        );
        expect(res.status).toBe(200);
    }

    async function bobOccurrences(uid: string): Promise<CalendarEventOccurrence[]> {
        const from = Math.floor(Date.parse('2029-03-01T00:00:00Z') / 1000);
        const to = Math.floor(Date.parse('2029-06-01T00:00:00Z') / 1000);
        const all = await assertJson<CalendarEventOccurrence[]>(
            await authedRequest(ctx.bob.user.sessionToken, `/calendar/${ctx.bob.user.id}/event-range/${from}/${to}`),
        );
        return all.filter((e) => e.uid === uid);
    }

    function untilBob(uid: string, predicate: (occurrences: CalendarEventOccurrence[]) => boolean) {
        return eventually(async () => {
            const occurrences = await bobOccurrences(uid);
            return predicate(occurrences) ? occurrences : undefined;
        }, "the organizer's message to reach Bob's calendar");
    }

    test("removing the last attendee cancels the guest's copy", async () => {
        const event = await post({
            title: 'Last Attendee Removed',
            startTime: SERIES_START,
            endTime: SERIES_END,
            allDay: false,
            data: { attendees: guests() },
        });
        await untilBob(event.uid, (occ) => occ.length === 1);

        await put(event.id, { title: 'Last Attendee Removed', data: { attendees: [] } });

        expect(await untilBob(event.uid, (occ) => occ.length === 0)).toHaveLength(0);
    });

    test('a guest whose address is only spelled anew keeps the event', async () => {
        const uid = `spelled-${crypto.randomUUID()}`;
        const body = vcal([
            'BEGIN:VEVENT',
            `UID:${uid}`,
            'DTSTART:20290402T090000Z',
            'DTEND:20290402T100000Z',
            'SUMMARY:Spelled Anew',
            `ORGANIZER:mailto:${ctx.alice.user.email}`,
            `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${ctx.bob.user.email}.`,
            'END:VEVENT',
        ]);
        const { calendar } = await getHome(ctx.alice.user.id);
        const stored = await calendar.putResource(aliceCalendarId, `${uid}.ics`, body, {
            ifMatch: null,
            ifNoneMatch: null,
        });
        expect(stored.ok).toBe(true);
        const [event] = await calendar.getEventsByUid(uid);

        await put(event.id, { title: 'Spelled Anew', data: { attendees: guests() } });
        await drainHomeDeliveries();

        expect(await bobOccurrences(uid)).toHaveLength(1);
    });

    test('a cancelled occurrence tells the guest which instance went', async () => {
        const series = await post({
            title: 'Occurrence Cancel Notice',
            startTime: SERIES_START,
            endTime: SERIES_END,
            allDay: false,
            rrule: 'FREQ=WEEKLY;COUNT=4',
            data: { attendees: guests() },
        });
        await untilBob(series.uid, (occ) => occ.length === 4);

        const bobHome = await getHome(ctx.bob.user.id);
        const persist = spyOn(bobHome.notifications!, 'persist');
        persist.mockClear();

        await post({
            title: 'Occurrence Cancel Notice',
            startTime: `${TARGET}T09:00:00Z`,
            endTime: `${TARGET}T10:00:00Z`,
            allDay: false,
            rrule: null,
            parentEventId: series.id,
            recurrenceDate: TARGET,
            status: 'cancelled',
        });
        await untilBob(series.uid, (occ) => occ.length === 3);

        const calls = persist.mock.calls.map((call) => call[0]).filter((n) => n.type.startsWith('calendar-invite'));
        persist.mockRestore();
        expect(calls.map((n) => n.type)).toContain('calendar-invite-cancelled');
        const cancelled = findOrFail(calls, (n) => n.type === 'calendar-invite-cancelled');
        expect(cancelled.body).toContain('Occurrence Cancel Notice');
        // The instance that went, not the series: the tag the notification links through names its instant.
        expect(cancelled.tag).toBe(`calendar-invite:${series.id}:${Date.parse(`${TARGET}T09:00:00Z`)}`);
    });

    // RFC 5546 § 2.1.4: a CANCEL raises the SEQUENCE, and a deleted series has no file left to raise it in.
    test('deleting a series mails a CANCEL above every SEQUENCE its file holds', async () => {
        const CAROL = 'carol.series-cancel@example.org';
        const carol = { email: CAROL, name: 'Carol', status: 'pending', role: 'required' };
        const series = await post({
            title: 'Series Cancel Sequence',
            startTime: SERIES_START,
            endTime: SERIES_END,
            allDay: false,
            rrule: 'FREQ=WEEKLY;COUNT=4',
            data: { attendees: [carol] },
        });
        // The moved date outranks the series, so the CANCEL has to outrank the date.
        const moved = await post({
            title: 'Series Cancel Sequence',
            startTime: `${TARGET}T11:00:00Z`,
            endTime: `${TARGET}T12:00:00Z`,
            allDay: false,
            rrule: null,
            parentEventId: series.id,
            recurrenceDate: TARGET,
        });
        expect(moved.sequence).toBeGreaterThan(series.sequence);

        const mailer = await import('../../lib/mailer/mailer');
        const spy = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        spy.mockClear();
        try {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/calendar/${ctx.alice.user.id}/calendars/${aliceCalendarId}/events/${series.id}`,
                { method: 'DELETE' },
            );
            expect(res.status).toBe(200);
            const cancel = await eventually(
                async () => spy.mock.calls.map((call) => call[0]).find((m) => m.subject.startsWith('Canceled')),
                'the CANCEL to reach Carol',
            );
            expect(cancel.icalEvent?.content).toContain(`\r\nSEQUENCE:${moved.sequence + 1}\r\n`);
        } finally {
            spy.mockRestore();
        }
    });
});
