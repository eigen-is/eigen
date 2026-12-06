// DELETE on one occurrence of a series: a live override is the occurrence, so deleting it drops that
// instance, and deleting the cancelled row that stands for a dropped instance changes nothing.
import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { CalendarEvent, CalendarEventOccurrence, CalendarItem } from '@workspace/lib/types/calendar';
import * as propagation from '../../lib/calendar/invite-propagation';
import { getHome } from '../../lib/home';
import { davRequest } from '../dav-test-helpers';
import { vcal } from '../ics-test-helpers';
import type { TestContext } from '../setup';
import { assertJson, authedRequest, findOrFail, getTestContext } from '../setup';

const FROM = Math.floor(Date.parse('2030-01-01T00:00:00Z') / 1000);
const TO = Math.floor(Date.parse('2030-03-01T00:00:00Z') / 1000);
const SERIES_START = '2030-01-07T09:00:00Z';
const TARGET = '2030-01-14';

describe('Removing one occurrence of a series', () => {
    let ctx: TestContext;
    let calendarId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        calendarId = findOrFail(
            await assertJson<CalendarItem[]>(
                await authedRequest(ctx.alice.user.sessionToken, `/calendar/${ctx.alice.user.id}/calendars`),
            ),
            (c) => c.isDefault,
        ).id;
    });

    const eventsUrl = () => `/calendar/${ctx.alice.user.id}/calendars/${calendarId}/events`;

    async function post(body: Record<string, unknown>): Promise<CalendarEvent> {
        return assertJson<CalendarEvent>(
            await authedRequest(ctx.alice.user.sessionToken, eventsUrl(), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            }),
        );
    }

    async function occurrencesOf(uid: string): Promise<CalendarEventOccurrence[]> {
        const all = await assertJson<CalendarEventOccurrence[]>(
            await authedRequest(
                ctx.alice.user.sessionToken,
                `/calendar/${ctx.alice.user.id}/calendars/${calendarId}/event-range/${FROM}/${TO}`,
            ),
        );
        return all.filter((e) => e.uid === uid);
    }

    async function deleteEvent(id: string): Promise<void> {
        const res = await authedRequest(ctx.alice.user.sessionToken, `${eventsUrl()}/${id}`, { method: 'DELETE' });
        expect(res.status).toBe(200);
    }

    async function series(title: string, data?: object): Promise<CalendarEvent> {
        return post({
            title,
            startTime: SERIES_START,
            endTime: '2030-01-07T10:00:00Z',
            allDay: false,
            rrule: 'FREQ=WEEKLY;COUNT=4',
            data,
        });
    }

    async function moveTarget(parent: CalendarEvent, title: string): Promise<CalendarEvent> {
        return post({
            title,
            startTime: `${TARGET}T11:00:00Z`,
            endTime: `${TARGET}T12:00:00Z`,
            allDay: false,
            parentEventId: parent.id,
            recurrenceDate: TARGET,
        });
    }

    test('deleting a moved occurrence drops that instance', async () => {
        const parent = await series('Occurrence Delete Live');
        const override = await moveTarget(parent, 'Occurrence Delete Live (moved)');
        expect(await occurrencesOf(parent.uid)).toHaveLength(4);

        await deleteEvent(override.id);

        const remaining = await occurrencesOf(parent.uid);
        expect(remaining).toHaveLength(3);
        expect(remaining.find((e) => e.occurrenceDate === TARGET)).toBeUndefined();
    });

    // The web app's "Delete this" on a moved occurrence is an update to `cancelled`. Stored as a STATUS:CANCELLED
    // override, Thunderbird would drop that VEVENT from its next PUT and bring the occurrence back.
    test('cancelling a moved occurrence stores an EXDATE, not a cancelled override', async () => {
        const parent = await series('Occurrence Cancel Moved');
        const override = await moveTarget(parent, 'Occurrence Cancel Moved (moved)');

        const res = await authedRequest(ctx.alice.user.sessionToken, `${eventsUrl()}/${override.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'cancelled' }),
        });
        expect((await assertJson<CalendarEvent>(res)).status).toBe('cancelled');

        const remaining = await occurrencesOf(parent.uid);
        expect(remaining).toHaveLength(3);
        expect(remaining.find((e) => e.occurrenceDate === TARGET)).toBeUndefined();
        const home = await getHome(ctx.alice.user.id);
        const resource = findOrFail(await home.calendar.listResources(calendarId), (r) => r.uid === parent.uid);
        const get = await davRequest('GET', `/dav/calendars/${ctx.alice.user.id}/${calendarId}/${resource.uri}`, {
            email: ctx.alice.user.email,
        });
        const ics = await get.text();
        expect(ics).toContain(`EXDATE:${TARGET.replace(/-/g, '')}T090000Z`);
        expect(ics).not.toContain('RECURRENCE-ID');
        expect(ics).not.toContain('STATUS:CANCELLED');
    });

    // A cancelled row is the date already gone. No UI shows it, and a DELETE of it changes nothing, like one of a row
    // deleted before, whether an EXDATE or a client's STATUS:CANCELLED override stands for it.
    test('deleting the cancelled row of a dropped occurrence changes nothing', async () => {
        const parent = await series('Occurrence Delete Cancelled', {
            attendees: [{ email: 'carol.restore@example.org', name: 'Carol', status: 'pending', role: 'required' }],
        });
        await post({
            title: 'Occurrence Delete Cancelled',
            startTime: `${TARGET}T09:00:00Z`,
            endTime: `${TARGET}T10:00:00Z`,
            allDay: false,
            parentEventId: parent.id,
            recurrenceDate: TARGET,
            status: 'cancelled',
        });
        const uid = 'client-cancelled-override@device';
        const put = await davRequest('PUT', `/dav/calendars/${ctx.alice.user.id}/${calendarId}/cancelled.ics`, {
            email: ctx.alice.user.email,
            headers: { 'Content-Type': 'text/calendar' },
            body: vcal(
                [
                    'BEGIN:VEVENT',
                    `UID:${uid}`,
                    'SUMMARY:Client Cancelled Override',
                    'DTSTART:20300107T090000Z',
                    'DTEND:20300107T100000Z',
                    'RRULE:FREQ=WEEKLY;COUNT=4',
                    'DTSTAMP:20300101T100000Z',
                    'END:VEVENT',
                ],
                [
                    'BEGIN:VEVENT',
                    `UID:${uid}`,
                    'SUMMARY:Client Cancelled Override',
                    `RECURRENCE-ID:${TARGET.replace(/-/g, '')}T090000Z`,
                    `DTSTART:${TARGET.replace(/-/g, '')}T090000Z`,
                    `DTEND:${TARGET.replace(/-/g, '')}T100000Z`,
                    'STATUS:CANCELLED',
                    'DTSTAMP:20300101T100000Z',
                    'END:VEVENT',
                ],
            ),
        });
        expect(put.status).toBe(201);

        const home = await getHome(ctx.alice.user.id);
        const spy = spyOn(propagation, 'propagateCancellation').mockResolvedValue();
        spy.mockClear();
        for (const held of [parent.uid, uid]) {
            const before = findOrFail(await home.calendar.listResources(calendarId), (r) => r.uid === held);
            const cancelled = findOrFail(
                await home.calendar.getEventsByUid(held),
                (e) => e.status === 'cancelled' && e.recurrenceDate === TARGET,
            );
            await deleteEvent(cancelled.id);
            expect(await occurrencesOf(held)).toHaveLength(3);
            const after = findOrFail(await home.calendar.listResources(calendarId), (r) => r.uid === held);
            expect(after.etag).toBe(before.etag);
        }
        const cancellations = spy.mock.calls.length;
        spy.mockRestore();
        expect(cancellations).toBe(0);
    });
});
