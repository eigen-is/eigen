import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { teamOwnerId } from '@workspace/lib/types';
import type { CalendarEvent, CalendarEventOccurrence, CalendarItem } from '@workspace/lib/types/calendar';
import type { TeamAddress } from '@workspace/lib/types/settings';
import { SSEventType } from '@workspace/lib/types/sse';
import type { Calendar } from '../../lib/calendar/calendar';
import { getMailDomain, getPublicConfig, updateServerConfig } from '../../lib/config/server-config';
import { getHome } from '../../lib/home';
import * as homeRelay from '../../lib/home/home-relay';
import { parseIcs } from '../../lib/ical';
import * as ical from '../../lib/ical/ical-component';
import type { ParsedEvent } from '../../lib/ical/ical-parse';
import type { OutboundMail } from '../../lib/mailer/mailer';
import * as mailer from '../../lib/mailer/mailer';
import { buildMailOptions } from '../../lib/mailer/mailer';
import { receiveMailed, resourceTextOf } from '../calendar-test-helpers';
import { restoreEnvAfterEach } from '../env-test-helpers';
import { vcal } from '../ics-test-helpers';
import { testRef } from '../reference-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    addMember,
    assertJson,
    call,
    collectSSE,
    createTeam,
    createTestUser,
    eventually,
    findOrFail,
    getTestContext,
    present,
} from '../setup';

let ctx: TestContext;
let alice: TestUser;
let bob: TestUser;
let charlie: TestUser;
let aliceCalendarId: string;
let bobCalendarId: string;

const START = new Date('2026-06-01T10:00:00Z');
const WEEK = 7 * 86400_000;
const at = (offset: number) => new Date(START.getTime() + offset);

const eventsUrl = (who: TestUser, calendarId: string) => `/calendar/${who.id}/calendars/${calendarId}/events`;
const guest = (email: string) => ({ email, status: 'pending', role: 'required' });

async function defaultCalendarOf(who: TestUser): Promise<string> {
    const calendars = await assertJson<CalendarItem[]>(await call(who, 'GET', `/calendar/${who.id}/calendars`));
    return findOrFail(calendars, (c) => c.isDefault).id;
}

beforeAll(async () => {
    ctx = await getTestContext();
    [alice, bob, charlie] = [ctx.alice.user, ctx.bob.user, ctx.charlie.user];
    [aliceCalendarId, bobCalendarId] = [await defaultCalendarOf(alice), await defaultCalendarOf(bob)];
});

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

const mailsTo = (sent: () => OutboundMail[], address: string) =>
    sent().filter((mail) => mail.to.some((to) => to.address === address));

// Bob's answer to the copy he holds.
const answerAsBob = (copyId: string, body: object) =>
    call(bob, 'PUT', `${eventsUrl(bob, bobCalendarId)}/${copyId}/rsvp`, body);
const deleteAsBob = (copyId: string, scope: string, occurrence: string) =>
    call(bob, 'DELETE', `${eventsUrl(bob, bobCalendarId)}/${copyId}?scope=${scope}&occurrence=${occurrence}`);

describe('An invitation between two Homes', () => {
    // An event of one hour in Alice's calendar, with these guests.
    async function invite(title: string, guests: string[], fields: object = {}) {
        const res = await call(alice, 'POST', eventsUrl(alice, aliceCalendarId), {
            title,
            startTime: START,
            endTime: at(3600_000),
            allDay: false,
            data: { attendees: guests.map(guest) },
            ...fields,
        });
        return assertJson<CalendarEvent>(res);
    }

    const save = async (event: CalendarEvent, body: object) =>
        assertJson<CalendarEvent>(await call(alice, 'PUT', `${eventsUrl(alice, aliceCalendarId)}/${event.id}`, body));

    // What the six weeks from START on draw of one event, in order.
    async function occurrencesOf(who: TestUser, uid: string) {
        const from = START.getTime() / 1000 - 86400;
        const res = await call(who, 'GET', `/calendar/${who.id}/event-range/${from}/${from + 43 * 86400}`);
        return (await assertJson<CalendarEventOccurrence[]>(res))
            .filter((e) => e.uid === uid)
            .sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
    }

    const datesOf = async (who: TestUser, uid: string) => (await occurrencesOf(who, uid)).map((e) => e.occurrenceDate);
    const answersOf = async (who: TestUser, uid: string) =>
        (await occurrencesOf(who, uid)).map((e) => e.data?.attendees?.[0].status);

    // The fan-out is fire-and-forget: the other Home writes its own file after the call answered.
    const untilDrawn = (who: TestUser, uid: string, is: (e: CalendarEventOccurrence) => boolean = () => true) =>
        eventually(async () => (await occurrencesOf(who, uid)).find(is), `the event in the calendar of ${who.name}`);
    const untilGone = (who: TestUser, uid: string) =>
        eventually(
            async () => (await occurrencesOf(who, uid)).length === 0 || undefined,
            `the event to leave the calendar of ${who.name}`,
        );

    describe('Invite propagation', () => {
        test('create event with attendees propagates to attendee', async () => {
            const event = await invite('Team Standup', [bob.email]);
            expect(event.data?.attendees?.map((a) => a.email)).toEqual([bob.email]);
            expect(event.sequence).toBe(0);

            const linked = await untilDrawn(bob, event.uid);
            expect(linked.title).toBe('Team Standup');
            expect(linked.calendarId).toBe(bobCalendarId);
            expect(linked.data?.organizer?.userId).toBe(testRef(alice.id));
            expect(linked.data?.organizer?.email).toBe(alice.email);
            expect(linked.data?.organizerEventId).toBe(event.id);
            // Unlike a mailed file, the relayed REQUEST lists the guests alone, never the organizer.
            expect(linked.data?.attendees?.map((a) => a.email)).toEqual([bob.email]);
            expect(await occurrencesOf(bob, event.uid)).toHaveLength(1);
        });

        test('an attendee whose free-text address is no valid address still gets the mailed invitation', async () => {
            await mailing(async (sent) => {
                await invite('Local Host Invite', ['bob@localhost']);
                const mail = await eventually(async () => mailsTo(sent, 'bob@localhost')[0], 'the mailed invitation');
                expect(mail.icalEvent?.method).toBe('REQUEST');
            });
        });

        test('attendee RSVP accepted', async () => {
            const event = await invite('Answered', [bob.email]);
            const linked = await untilDrawn(bob, event.uid);

            expect((await answerAsBob(linked.id, { status: 'accepted' })).status).toBe(200);

            await untilDrawn(alice, event.uid, (e) => e.data?.attendees?.[0].status === 'accepted');
        });

        test('RSVP on non-linked event fails', async () => {
            const event = await invite('Her own', [bob.email]);
            const url = `${eventsUrl(alice, aliceCalendarId)}/${event.id}/rsvp`;
            expect((await call(alice, 'PUT', url, { status: 'accepted' })).status).toBe(400);
        });

        test('RSVP by non-attendee fails', async () => {
            const event = await invite('Not for Charlie', [bob.email]);
            const linked = await untilDrawn(bob, event.uid);
            for (const owner of [charlie, bob]) {
                const url = `${eventsUrl(owner, bobCalendarId)}/${linked.id}/rsvp`;
                const res = await call(charlie, 'PUT', url, { status: 'accepted' });
                expect(res.status).toBe(owner === charlie ? 404 : 403);
            }
            expect(await answersOf(bob, event.uid)).toEqual(['pending']);
        });
    });

    describe('Update propagation', () => {
        test('organizer update propagates to attendee', async () => {
            const event = await invite('Planning Session', [bob.email]);
            await save(event, { title: 'Planning Session v2', data: { attendees: event.data?.attendees } });
            await untilDrawn(bob, event.uid, (e) => e.title === 'Planning Session v2');
            expect(await occurrencesOf(bob, event.uid)).toHaveLength(1);
        });
    });

    describe('Cancellation', () => {
        test('organizer delete cancels attendee copies', async () => {
            const event = await invite('Doomed Meeting', [bob.email]);
            await untilDrawn(bob, event.uid);

            const deleted = await call(alice, 'DELETE', `${eventsUrl(alice, aliceCalendarId)}/${event.id}`);
            expect(deleted.status).toBe(200);

            await untilGone(bob, event.uid);
        });

        test('attendee delete declines on organizer', async () => {
            const event = await invite('Optional Meeting', [bob.email]);
            const linked = await untilDrawn(bob, event.uid);

            const deleted = await call(bob, 'DELETE', `${eventsUrl(bob, bobCalendarId)}/${linked.id}`);
            expect(deleted.status).toBe(200);

            await untilDrawn(alice, event.uid, (e) => e.data?.attendees?.[0].status === 'declined');
            expect(await occurrencesOf(bob, event.uid)).toEqual([]);
        });
    });

    test('a relay invitation carries no X-EIGEN- line', async () => {
        const push = spyOn(homeRelay, 'pushToHomes');
        try {
            const event = await invite('Projected Payload', [bob.email], {
                data: { attendees: [guest(bob.email)], color: '#ff8800' },
            });
            await untilDrawn(bob, event.uid);
            const { calendar } = await getHome(alice.id);
            expect(await resourceTextOf(calendar, aliceCalendarId, event.uri)).toContain('X-EIGEN-');

            const requests = push.mock.calls.map(([, message]) => message).filter((m) => m.type === 'calendar:request');
            expect(requests).toHaveLength(1);
            expect(JSON.stringify(requests).toUpperCase()).not.toContain('X-EIGEN');
        } finally {
            push.mockRestore();
        }
    });

    // Cancelling one occurrence writes the attendee's own calendar, so every Home that calendar is shared
    // with owes an announcement: the attendee's own tabs already hear it as CALENDAR_INVITE_CANCELLED.
    test('cancelling one occurrence of a linked series reaches the Homes the calendar is shared with', async () => {
        const { calendar } = await getHome(alice.id);
        const shared = await calendar.createCalendar({ name: 'Shared invites', color: '#aabbcc' });
        await calendar.updateCalendar(shared.id, { shares: [{ targetId: charlie.email, permission: 'read' }] });

        const orgEventId = `ext-occurrence-${crypto.randomUUID()}`;
        const organizer = testRef('org@example.com');
        await calendar.receiveRequest(
            [
                {
                    uid: orgEventId,
                    title: 'Weekly Sync',
                    description: null,
                    location: null,
                    startTime: START,
                    endTime: at(3600_000),
                    allDay: false,
                    rrule: 'FREQ=WEEKLY;COUNT=3',
                    timezone: null,
                    status: 'confirmed',
                    sequence: 0,
                    dtstamp: null,
                    recurrenceDate: null,
                    recurrenceId: null,
                    data: {
                        organizer: { email: 'org@example.com', name: 'Org' },
                        attendees: [{ email: alice.email, status: 'accepted', role: 'required' }],
                    },
                },
            ],
            {
                organizerEmail: 'org@example.com',
                organizerEventId: orgEventId,
                organizerUserId: organizer,
                createByUserId: organizer,
            },
        );
        const copy = present((await calendar.getEventsByUid(orgEventId))[0], "Alice's copy");
        await calendar.moveEvent(copy.calendarId, copy.id, shared.id);

        const sse = await collectSSE(charlie.id);
        try {
            await calendar.cancelInvitationOccurrence(orgEventId, organizer, {
                recurrenceDate: '2026-06-08',
                recurrenceId: { instant: at(WEEK), timezone: null },
                sequence: 1,
                dtstamp: new Date(),
            });

            await eventually(
                async () => sse.events.some((e) => e.type === SSEventType.CALENDAR_EVENT_UPDATED) || undefined,
                "the sharee's tabs to hear about the cancelled occurrence",
            );
        } finally {
            sse.stop();
        }
        expect(await datesOf(alice, orgEventId)).toEqual(['2026-06-01', '2026-06-15']);
    });

    // A re-received invite lands under a fresh name, so one sync delta carries the deleted resource as a
    // 404 and the new one as a 200, never one href as both.
    describe('Re-received invitation after local delete', () => {
        const relayed = (uid: string, title: string, organizerEmail: string, sequence = 0): ParsedEvent => ({
            uid,
            title,
            description: null,
            location: null,
            startTime: new Date('2026-11-12T09:00:00Z'),
            endTime: new Date('2026-11-12T10:00:00Z'),
            allDay: false,
            rrule: null,
            timezone: null,
            status: 'confirmed',
            sequence,
            dtstamp: null,
            recurrenceDate: null,
            recurrenceId: null,
            data: { organizer: { userId: testRef(alice.id), email: organizerEmail, name: 'Alice' } },
        });
        const linkOf = (organizerEventId: string, organizerUserId = alice.id) => ({
            organizerEmail: alice.email,
            organizerEventId,
            organizerUserId: testRef(organizerUserId),
            createByUserId: testRef(organizerUserId),
        });
        const ctagOf = async (calendar: Calendar) =>
            present(await calendar.getCalendarById(bobCalendarId), "Bob's calendar").ctag;

        // A deleted copy is no record of an answer, so the organizer's next save files it again, as a mailed one does.
        test("the organizer's next save files a deleted copy again, under a fresh name", async () => {
            const created = await invite('Re-received Invite', [bob.email]);
            const { id: firstId } = await untilDrawn(bob, created.uid);
            const { calendar } = await getHome(bob.id);
            const first = findOrFail(await calendar.listResources(bobCalendarId), (r) => r.uid === created.uid);
            // The client's sync token, captured after the first receive and before the delete and the re-receive.
            const preCtag = await ctagOf(calendar);

            await calendar.deleteEvent(bobCalendarId, firstId);
            await save(created, { title: 'Re-received Invite, renamed' });
            const changed = await eventually(async () => {
                const rows = (await calendar.getChangedResourcesSince(bobCalendarId, preCtag)).filter(
                    (r) => r.uid === created.uid,
                );
                return rows.length ? rows : undefined;
            }, 'the copy filed again');

            const deleted = (await calendar.getDeletedResourcesSince(bobCalendarId, preCtag)).map((d) => d.uri);
            expect(changed).toHaveLength(1);
            expect(changed[0].uri).not.toBe(first.uri);
            expect(deleted).toContain(first.uri);
            expect(deleted).not.toContain(changed[0].uri);
        });

        test('a second link on one UID is dropped, and never a second master', async () => {
            const { calendar } = await getHome(bob.id);
            const uid = `collide-${crypto.randomUUID()}`;
            await calendar.receiveRequest([relayed(uid, 'Colliding Invite', alice.email)], linkOf(`org-a-${uid}`));
            const preCtag = await ctagOf(calendar);

            // The same uid under another organizer key; the calendar already holds that UID, so the invitation is
            // dropped instead of throwing on the unique index, and it leaves no phantom ctag bump for every client
            // to poll an empty delta for.
            await calendar.receiveRequest(
                [relayed(uid, 'Colliding Invite', alice.email, 1)],
                linkOf(`org-b-${uid}`, charlie.id),
            );
            expect(await ctagOf(calendar)).toBe(preCtag);
            expect(await calendar.getEventsByUid(uid)).toHaveLength(1);
        });

        test('an organizer with no name or address gets neutral notice titles', async () => {
            const { calendar, notifications } = await getHome(bob.id);
            const uid = `nameless-${crypto.randomUUID()}`;
            const orgEventId = `org-${uid}`;
            const nameless = (title: string, sequence: number): ParsedEvent => ({
                ...relayed(uid, title, '', sequence),
                data: { organizer: { userId: testRef(alice.id), email: '' } },
            });
            const link = { ...linkOf(orgEventId), organizerEmail: '' };
            const persist = spyOn(notifications, 'persist');
            try {
                await calendar.receiveRequest([nameless('Nameless Invite', 0)], link);
                await calendar.receiveRequest([nameless('Nameless Invite Moved', 1)], link);
                await calendar.removeInvitation(orgEventId, testRef(alice.id));
                const notices = persist.mock.calls.map(([notice]) => notice).filter((n) => n.tag?.includes(orgEventId));
                expect(notices.map((n) => n.title)).toEqual([
                    'New invitation',
                    'Invitation updated',
                    'Invitation canceled',
                ]);
            } finally {
                persist.mockRestore();
            }
        });
    });

    test('attendee cannot change title/time on linked event', async () => {
        const event = await invite('Protected Event', [bob.email]);
        const linked = await untilDrawn(bob, event.uid);

        const res = await call(bob, 'PUT', `${eventsUrl(bob, bobCalendarId)}/${linked.id}`, {
            title: 'Hacked Title',
            startTime: at(3600_000),
            endTime: at(7200_000),
        });
        const updated = await assertJson<CalendarEvent>(res);
        expect([updated.title, updated.startTime, updated.endTime]).toEqual(['Protected Event', START, at(3600_000)]);
    });

    describe('Self-invite prevention', () => {
        // A calendar of Alice's that Bob may write, and an event he puts in it with these guests.
        async function savedByBob(title: string, guests: string[]) {
            const { calendar } = await getHome(alice.id);
            const shared = await calendar.createCalendar({ name: 'Shared with Bob', color: '#ccbbaa' });
            await calendar.updateCalendar(shared.id, { shares: [{ targetId: bob.email, permission: 'write' }] });
            const res = await call(bob, 'POST', eventsUrl(alice, shared.id), {
                title,
                startTime: START,
                endTime: at(3600_000),
                allDay: false,
                data: { attendees: guests.map(guest) },
            });
            return assertJson<CalendarEvent>(res);
        }

        test('organizer is not invited to their own event', async () => {
            const event = await invite('Self-Invite Test', [alice.email, bob.email]);

            // Guests are told in list order, so Bob's copy means the fan-out went past Alice.
            await untilDrawn(bob, event.uid);

            expect((await occurrencesOf(alice, event.uid)).map((e) => e.data?.organizerEventId)).toEqual([undefined]);
        });

        // The event lands in the owner's own calendar, so the owner gets no copy, and the answer stays theirs to give.
        test("a collaborator inviting the calendar's owner leaves the owner's answer open", async () => {
            const created = await savedByBob('Owner Invited By Bob', [alice.email, charlie.email]);
            // The owner comes first on the list, so Charlie's copy means the fan-out went past them.
            await untilDrawn(charlie, created.uid);

            const stored = await occurrencesOf(alice, created.uid);
            expect(stored.map((e) => e.calendarId)).toEqual([created.calendarId]);
            const owner = findOrFail(stored[0].data?.attendees ?? [], (a) => a.email === alice.email);
            expect(owner.status).toBe('pending');
        });

        // A guest answers the ORGANIZER, and only the owner's Home holds the event, so the owner is named whoever saved.
        test("an event a collaborator saves names the calendar's owner as its organizer", async () => {
            const outsider = `outside-${crypto.randomUUID()}@external.com`;
            await mailing(async (sent) => {
                const created = await savedByBob('Saved By Bob', [charlie.email, outsider]);
                const copy = await untilDrawn(charlie, created.uid);
                const mail = await eventually(async () => mailsTo(sent, outsider)[0], 'the mailed invitation');

                expect(copy.data?.organizer?.email).toBe(alice.email);
                expect(mail.from?.address).toBe(alice.email);
                const organizerLine = mail.icalEvent?.content.replace(/\r\n /g, '').match(/^ORGANIZER.*$/m)?.[0];
                expect(organizerLine).toEndWith(`:mailto:${alice.email}`);
            });
        });
    });

    describe('Per-occurrence RSVP', () => {
        const DATES = ['2026-06-01', '2026-06-08', '2026-06-15', '2026-06-22', '2026-06-29'];

        // Five Mondays Bob is invited to, and the copy he holds of them.
        async function inviteToSeries() {
            const event = await invite('Weekly', [bob.email], { rrule: 'FREQ=WEEKLY;COUNT=5' });
            const { id: copyId } = await untilDrawn(bob, event.uid);
            expect(await datesOf(bob, event.uid)).toEqual(DATES);
            return { event, uid: event.uid, copyId };
        }

        const declineFrom = (copyId: string, occurrence: string) =>
            deleteAsBob(copyId, 'this-and-following', encodeURIComponent(occurrence));

        test('RSVP scope=this accepts a single occurrence', async () => {
            const { uid, copyId } = await inviteToSeries();

            const res = await answerAsBob(copyId, { status: 'accepted', scope: 'this', recurrenceDate: DATES[1] });
            expect(res.status).toBe(200);

            await untilDrawn(alice, uid, (e) => e.data?.attendees?.[0].status === 'accepted');
            expect(await datesOf(alice, uid)).toEqual(DATES);
            expect(await answersOf(alice, uid)).toEqual(['pending', 'accepted', 'pending', 'pending', 'pending']);
        });

        test('RSVP scope=all accepts all occurrences', async () => {
            const { uid, copyId } = await inviteToSeries();

            expect((await answerAsBob(copyId, { status: 'accepted' })).status).toBe(200);

            await untilDrawn(alice, uid, (e) => e.data?.attendees?.[0].status === 'accepted');
            expect(await answersOf(alice, uid)).toEqual(DATES.map(() => 'accepted'));
        });

        // A guest removes dates with DELETE, so an answer that also asks for a removal only answers.
        test('an RSVP that asks to remove its date answers for it and keeps it', async () => {
            const { uid, copyId } = await inviteToSeries();

            const body = { status: 'declined', scope: 'this', recurrenceDate: DATES[1], remove: true };
            expect((await answerAsBob(copyId, body)).status).toBe(200);

            await untilDrawn(alice, uid, (e) => e.data?.attendees?.[0].status === 'declined');
            expect(await answersOf(alice, uid)).toEqual(['pending', 'declined', 'pending', 'pending', 'pending']);
            expect(await datesOf(bob, uid)).toEqual(DATES);
        });

        test('delete scope=this removes one occurrence from attendee, declines on organizer', async () => {
            const { uid, copyId } = await inviteToSeries();

            expect((await deleteAsBob(copyId, 'this', DATES[1])).status).toBe(200);
            expect(await datesOf(bob, uid)).toEqual([DATES[0], ...DATES.slice(2)]);

            await untilDrawn(
                alice,
                uid,
                (e) => e.occurrenceDate === DATES[1] && e.data?.attendees?.[0].status === 'declined',
            );
        });

        test('delete scope=this-and-following removes future from attendee, declines series on organizer', async () => {
            const { uid, copyId } = await inviteToSeries();

            expect((await declineFrom(copyId, DATES[1])).status).toBe(200);
            expect(await datesOf(bob, uid)).toEqual([DATES[0]]);

            await untilDrawn(alice, uid, (e) => e.data?.attendees?.[0].status === 'declined');
        });

        test('a this-and-following decline refuses a full ISO instant and what keys to nothing', async () => {
            const { uid, copyId } = await inviteToSeries();

            for (const recurrenceDate of ['the second one', at(WEEK).toISOString()]) {
                expect((await declineFrom(copyId, recurrenceDate)).status).toBe(400);
            }
            expect(await datesOf(bob, uid)).toEqual(DATES);

            expect((await declineFrom(copyId, DATES[1])).status).toBe(200);
            expect(await datesOf(bob, uid)).toEqual([DATES[0]]);
        });

        test('organizer truncate does not extend attendee past their own truncation', async () => {
            const { event, uid, copyId } = await inviteToSeries();
            expect((await declineFrom(copyId, DATES[1])).status).toBe(200);
            expect(await datesOf(bob, uid)).toEqual([DATES[0]]);

            // Alice ends the series too, later than Bob did.
            await save(event, {
                rrule: 'FREQ=WEEKLY;UNTIL=20260621T100000Z',
                data: { attendees: event.data?.attendees },
            });
            // The update has landed on Bob's copy once it carries the organizer's new revision.
            await untilDrawn(bob, uid, (e) => e.sequence === 1);

            expect(await datesOf(alice, uid)).toEqual(DATES.slice(0, 3));
            expect(await datesOf(bob, uid)).toEqual([DATES[0]]);
        });
    });

    // A reminder is Bob's own. Fanned out as an organizer's edit it would mail the other guests in his name, and raise
    // the SEQUENCE of his copy past the organizer's, so her next real update would be dropped as a replay (RFC 5546).
    describe("A guest's edit of his own copy", () => {
        const remindBob = async (copyId: string) =>
            assertJson<CalendarEvent>(
                await call(bob, 'PUT', `${eventsUrl(bob, bobCalendarId)}/${copyId}`, {
                    data: { reminders: [{ type: 'notification', minutes: 10 }] },
                }),
            );

        test('raises no SEQUENCE and mails the other guests nothing', async () => {
            const carol = `carol-${crypto.randomUUID()}@example.org`;
            await mailing(async (sent) => {
                const event = await invite('Fanout Meeting', [bob.email, carol]);
                const { id: copyId } = await untilDrawn(bob, event.uid);

                const updated = await remindBob(copyId);
                expect(updated.sequence).toBe(0);
                expect(updated.data?.reminders).toEqual([{ type: 'notification', minutes: 10 }]);

                // The fan-out is fire-and-forget, so absence only counts behind a mail that IS expected: the
                // organizer's own edit, made second, mails Carol through the very path Bob's edit must not take.
                await save(event, { location: 'Room A' });
                await eventually(
                    async () => mailsTo(sent, carol).length >= 2 || undefined,
                    "the organizer's own update to reach Carol",
                );
                expect(mailsTo(sent, carol).map((mail) => [mail.subject, mail.from?.address])).toEqual([
                    ['Invitation: Fanout Meeting', alice.email],
                    ['Updated invitation: Fanout Meeting', alice.email],
                ]);
            });
        });

        test("leaves the organizer's next update to reach him", async () => {
            const event = await invite('Fanout Meeting', [bob.email]);
            const { id: copyId } = await untilDrawn(bob, event.uid);
            await remindBob(copyId);

            await save(event, { title: 'Fanout Meeting V2' });

            const copy = await untilDrawn(bob, event.uid, (e) => e.title === 'Fanout Meeting V2');
            expect(copy.id).toBe(copyId);
        });
    });

    // Every write path must hash the etag over the same basis, or a byte-identical repeat RSVP
    // flips the exception's etag and triggers a spurious CalDAV re-download.
    describe('The etag of one answered occurrence', () => {
        // Bob answers the second week of a series that is drawn on 11 June in New York and on the 12th in UTC, and the
        // copy of that week is read back.
        async function answering() {
            const event = await invite('Late call', [bob.email], {
                startTime: '2026-06-05T03:00:00Z',
                endTime: '2026-06-05T03:30:00Z',
                rrule: 'FREQ=WEEKLY',
                timezone: 'America/New_York',
            });
            // Once an override exists the range draws it under its own id, so the series is named by its id from here.
            const { id: copyId } = await untilDrawn(bob, event.uid);
            return async (status: 'accepted' | 'tentative') => {
                const res = await answerAsBob(copyId, { status, scope: 'this', recurrenceDate: '2026-06-11' });
                expect(res.status).toBe(200);
                const occurrence = findOrFail(
                    await occurrencesOf(bob, event.uid),
                    (e) => e.startTime.toISOString() === '2026-06-12T03:00:00.000Z',
                );
                expect(occurrence.data?.attendees?.[0].status).toBe(status);
                return occurrence.etag;
            };
        }

        test('the same answer twice keeps it', async () => {
            const answer = await answering();
            const first = await answer('accepted');
            expect(await answer('accepted')).toBe(first);
        });

        test('another answer changes it', async () => {
            const answer = await answering();
            const first = await answer('accepted');
            expect(await answer('tentative')).not.toBe(first);
        });
    });
});

describe('Who hears an answer', () => {
    const STRANGER = 'stranger@external.com';
    // The control's own organizer: a second delete whose decline IS expected, so absence is measured
    // against a mail that arrived rather than against nothing at all.
    const CONTROL = 'control@external.com';

    const invitation = (uid: string, title: string, attendeeEmail: string, organizer: string) =>
        vcal([
            'BEGIN:VEVENT',
            `UID:${uid}`,
            'DTSTART:20261201T090000Z',
            'DTEND:20261201T100000Z',
            `SUMMARY:${title}`,
            `ORGANIZER;CN=Stranger:mailto:${organizer}`,
            `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${attendeeEmail}`,
            'END:VEVENT',
        ]);

    // A copy that came by mail, linked to its verified sender, as inbound mail files it.
    const mailed = async (title: string, attendeeEmail: string, organizer = STRANGER) => {
        const { calendar } = await getHome(bob.id);
        const uid = crypto.randomUUID();
        await receiveMailed(calendar, parseIcs(invitation(uid, title, attendeeEmail, organizer)).events[0], organizer);
        return present((await calendar.getEventsByUid(uid))[0], title);
    };

    // An invitation a phone stored over CalDAV: it names its organizer and links to nobody.
    const phoned = async (title: string, attendeeEmail: string, organizer: string) => {
        const { calendar } = await getHome(bob.id);
        const uid = crypto.randomUUID();
        const body = invitation(uid, title, attendeeEmail, organizer);
        const stored = await calendar.putResource(bobCalendarId, `${uid}.ics`, body, {
            ifMatch: null,
            ifNoneMatch: null,
        });
        expect(stored.ok).toBe(true);
        return present((await calendar.getEventsByUid(uid))[0], title);
    };

    const removeEvent = (id: string) => call(bob, 'DELETE', `${eventsUrl(bob, bobCalendarId)}/${id}`);

    // How many mails `act` sends to `organizer`, counted once a control's decline has arrived behind it.
    const mailsAfter = (act: () => Promise<Response>, organizer: string): Promise<number> =>
        mailing(async (sent) => {
            expect((await act()).status).toBe(200);
            // Deleted second, so its decline is composed behind whatever the first act owed.
            const control = await mailed('Control meeting', bob.email, CONTROL);
            expect((await removeEvent(control.id)).status).toBe(200);
            await eventually(async () => mailsTo(sent, CONTROL).length || undefined, "the control delete's decline");
            return mailsTo(sent, organizer).length;
        });

    test('deleting an event the user is not an attendee of mails the organizer nothing', async () => {
        const event = await mailed('Not my meeting', 'someone.else@external.com');
        expect(await mailsAfter(() => removeEvent(event.id), STRANGER)).toBe(0);
    });

    test('deleting a mailed copy the user is an attendee of declines, whatever case the file spells', async () => {
        const event = await mailed('My meeting', bob.email.toUpperCase());
        expect(await mailsAfter(() => removeEvent(event.id), STRANGER)).toBe(1);
    });

    // The ORGANIZER of a copy that links to nobody is only text a phone wrote, and in 0.5.0 an own-domain address
    // there can belong to someone new.
    test('deleting an invitation a phone stored tells nobody, as an answer to it does', async () => {
        const organizer = 'phone-organizer@test.eigen.is';
        const deleted = await phoned('Phoned meeting', bob.email, organizer);
        expect(await mailsAfter(() => removeEvent(deleted.id), organizer)).toBe(0);
        const answered = await phoned('Phoned answer', bob.email, organizer);
        expect(await mailsAfter(() => answerAsBob(answered.id, { status: 'accepted' }), organizer)).toBe(0);
    });
});

// An event of one hour, an hour from now, in one of Alice's calendars.
async function newMeeting(calendarId: string, title: string, guests: string[], fields: object = {}) {
    const res = await call(alice, 'POST', eventsUrl(alice, calendarId), {
        title,
        startTime: new Date(Date.now() + 3600_000),
        endTime: new Date(Date.now() + 7200_000),
        allDay: false,
        data: { attendees: guests.map(guest) },
        ...fields,
    });
    return assertJson<CalendarEvent>(res);
}

describe('The invitation mail of one save', () => {
    const GUESTS = ['one@external.com', 'two@external.com', 'three@external.com'];

    // Counts how often the calendar file of a mail is built.
    async function building(run: (build: { mock: { calls: unknown[][] } }) => Promise<void>) {
        const build = spyOn(ical, 'serializeEventForImip');
        build.mockClear();
        try {
            await run(build);
        } finally {
            build.mockRestore();
        }
    }

    test('is built once, and each guest gets it under their own address', async () => {
        await mailing((sent) =>
            building(async (build) => {
                await newMeeting(aliceCalendarId, 'One body', GUESTS);
                const mails = await eventually(async () => {
                    const invitations = sent().filter((m) => m.subject === 'Invitation: One body');
                    return invitations.length === GUESTS.length ? invitations : undefined;
                }, 'the invitation to reach every guest');

                expect(build).toHaveBeenCalledTimes(1);
                expect(mails.map((m) => m.to.map((t) => t.address))).toEqual(GUESTS.map((email) => [email]));
                const [first] = mails;
                for (const email of GUESTS) expect(first.icalEvent?.content).toContain(`mailto:${email}`);
                for (const m of mails) expect(m.icalEvent).toEqual(first.icalEvent);
            }),
        );
    });

    test('a guest on this server gets a notice with no calendar file, and none is built for them', async () => {
        await mailing((sent) =>
            building(async (build) => {
                await newMeeting(aliceCalendarId, 'Local notice', [bob.email]);
                const notice = await eventually(
                    async () => sent().find((m) => m.subject === 'Invitation: Local notice'),
                    'the notice to Bob',
                );

                expect(notice.icalEvent).toBeUndefined();
                expect(build).not.toHaveBeenCalled();
            }),
        );
    });

    test('a guest on this server gets the notice although their home refuses the invitation', async () => {
        const { calendar } = await getHome(bob.id);
        const refusal = spyOn(calendar, 'receiveRequest').mockRejectedValue(new Error('This home refuses it'));
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        try {
            await mailing(async (sent) => {
                await newMeeting(aliceCalendarId, 'Refused request', [bob.email]);
                const notice = await eventually(
                    async () => sent().find((m) => m.subject === 'Invitation: Refused request'),
                    'the notice to Bob',
                );

                expect(notice.to.map((t) => t.address)).toEqual([bob.email]);
                const logged = errors.mock.calls.map(([line]) => String(line));
                expect(logged.filter((line) => line.includes(`calendar:request to ${bob.id}`))).toHaveLength(1);
            });
        } finally {
            errors.mockRestore();
            refusal.mockRestore();
        }
    });
});

describe('A save and the guests who hear it', () => {
    const DRESSED = {
        description: 'Agenda',
        location: 'Room 1',
        data: {
            url: 'https://example.com/agenda',
            color: '#2563eb',
            reminders: [{ type: 'notification', minutes: 10 }],
            attendees: [guest('restated@external.com')],
        },
    };

    // A meeting whose invitation reached its guest, in a calendar nothing else writes.
    async function announced(title: string, sent: () => OutboundMail[], fields: object = {}) {
        const { calendar } = await getHome(alice.id);
        const { id: calendarId } = await calendar.createCalendar({ name: title, color: '#2563eb' });
        const event = await newMeeting(calendarId, title, ['personal@external.com'], {
            timezone: 'Europe/Amsterdam',
            ...fields,
        });
        const untilMailed = (subject: string) =>
            eventually(async () => sent().some((mail) => mail.subject === subject) || undefined, subject);
        await untilMailed(`Invitation: ${title}`);
        const save = async (body: object) =>
            assertJson<CalendarEvent>(await call(alice, 'PUT', `${eventsUrl(alice, calendarId)}/${event.id}`, body));
        const ctag = async () => present(await calendar.getCollection(calendarId), title).ctag;
        const subjects = () => sent().map((mail) => mail.subject);
        return { event, save, ctag, untilMailed, subjects };
    }

    test('one that changes nothing moves no ctag, announces nothing and mails no guest', async () => {
        await mailing(async (sent) => {
            const { event, save, ctag, untilMailed, subjects } = await announced('Restated', sent, {
                rrule: 'FREQ=WEEKLY',
                ...DRESSED,
            });
            const before = await ctag();
            const sse = await collectSSE(alice.id);
            try {
                // The form restates every field on every save.
                const unchanged = await save({
                    title: event.title,
                    description: event.description,
                    location: event.location,
                    startTime: event.startTime,
                    endTime: event.endTime,
                    allDay: event.allDay,
                    timezone: event.timezone,
                    rrule: event.rrule,
                    data: event.data,
                    etag: event.etag,
                });
                expect(unchanged.etag).toBe(event.etag);
                expect(await ctag()).toBe(before);

                // Absence only counts behind what IS expected: a real edit, made second, takes the very path the save
                // must not.
                await save({ title: 'Really changed' });
                await untilMailed('Updated invitation: Really changed');

                expect(subjects()).not.toContain('Updated invitation: Restated');
                expect(sse.events.filter((e) => e.type === SSEventType.CALENDAR_EVENT_UPDATED)).toHaveLength(1);
            } finally {
                sse.stop();
            }
        });
    });

    test('a color, a reminder or another spelling of the same instants mails nobody and moves no SEQUENCE', async () => {
        await mailing(async (sent) => {
            const { event, save, untilMailed, subjects } = await announced('Mine alone', sent);
            const sse = await collectSSE(alice.id);
            try {
                const data = { ...event.data, color: '#2563eb' };
                const colored = await save({ data });
                const reminded = await save({ data: { ...data, reminders: [{ type: 'notification', minutes: 10 }] } });
                const respelled = await save({ timezone: 'Europe/London' });

                const etags = [event.etag, colored.etag, reminded.etag, respelled.etag];
                expect(new Set(etags).size).toBe(etags.length);
                expect(respelled.timezone).toBe('Europe/London');
                expect(respelled.startTime).toEqual(event.startTime);
                expect(respelled.sequence).toBe(event.sequence);

                // Absence only counts behind what IS expected: a real edit, made second, takes the very path the saves
                // must not.
                await save({ title: 'Really mine' });
                await untilMailed('Updated invitation: Really mine');

                expect(subjects()).not.toContain('Updated invitation: Mine alone');
                expect(sse.events.filter((e) => e.type === SSEventType.CALENDAR_EVENT_UPDATED)).toHaveLength(4);
            } finally {
                sse.stop();
            }
        });
    });

    // An older build stored an organizer's event with guests and no ORGANIZER line, and its next save writes one. Every
    // message names the organizer itself, so the line is no news to a guest.
    test.each([
        ['a reminder', { reminders: [{ type: 'notification', minutes: 10 }] }],
        ['a color', { color: '#2563eb' }],
    ])('the ORGANIZER line %s save adds to an event stored without one mails nobody', async (_change, data) => {
        const { calendar } = await getHome(alice.id);
        const uid = crypto.randomUUID();
        const bare = `bare-${uid}@external.com`;
        const body = vcal([
            'BEGIN:VEVENT',
            `UID:${uid}`,
            'DTSTART:20271201T090000Z',
            'DTEND:20271201T100000Z',
            'SUMMARY:Stored bare',
            `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${bare}`,
            'END:VEVENT',
        ]);
        const stored = await calendar.putResource(aliceCalendarId, `${uid}.ics`, body, {
            ifMatch: null,
            ifNoneMatch: null,
        });
        expect(stored.ok).toBe(true);
        const event = present((await calendar.getEventsByUid(uid))[0], 'the event stored bare');
        const save = (changes: object) =>
            call(alice, 'PUT', `${eventsUrl(alice, aliceCalendarId)}/${event.id}`, changes);
        await mailing(async (sent) => {
            const saved = await assertJson<CalendarEvent>(await save({ data: { ...event.data, ...data } }));
            expect(saved.data?.organizer?.email).toBe(alice.email);
            expect(saved.sequence).toBe(event.sequence);

            // Absence only counts behind what IS expected: a rename, made second, takes the path the first save must not.
            expect((await save({ title: 'Stored bare renamed' })).status).toBe(200);
            await eventually(async () => mailsTo(sent, bare).length || undefined, 'the rename to reach the guest');
            expect(mailsTo(sent, bare).map((mail) => mail.subject)).toEqual([
                'Updated invitation: Stored bare renamed',
            ]);
        });
    });

    test('a repeating event in another zone moves its later occurrences, so the guests hear it', async () => {
        await mailing(async (sent) => {
            const { save, untilMailed } = await announced('Weekly zone', sent, { rrule: 'FREQ=WEEKLY' });

            const moved = await save({ timezone: 'America/New_York' });
            expect(moved.timezone).toBe('America/New_York');

            await untilMailed('Updated invitation: Weekly zone');
        });
    });
});

// A team with a mailbox organizes its new events with guests, so a guest's reply comes back to that mailbox. Any other
// team's event names the member who first gave it guests. The line stays as it was first written, and on a team's own
// event each message names the mailbox's address that day, or none once there is no mailbox.
describe('The organizer a team event names', () => {
    const send = (who: TestUser, path: string, body: object, method = 'POST') => call(who, method, path, body);

    restoreEnvAfterEach(['MAIL_ENABLED']);

    // A team with Alice and Bob, a calendar both may write to, and the address given, if any.
    async function teamCalendar(address?: TeamAddress) {
        const name = `Organizer ${crypto.randomUUID()}`;
        const teamId = await createTeam(ctx, getPublicConfig().orgId, name);
        const owner = teamOwnerId(teamId);
        await assertJson(await send(alice, `/team/${owner}/settings`, { calendar: { enabled: true } }, 'PUT'));
        for (const member of [alice, bob]) await addMember(ctx, teamId, member.id);
        const calendar = await assertJson<CalendarItem>(
            await send(alice, `/calendar/${owner}/calendars`, { name: 'Team organizer', color: '#334455' }),
        );
        const shares = [{ targetId: owner, permission: 'write' }];
        await assertJson(await send(alice, `/calendar/${owner}/calendars/${calendar.id}`, { shares }, 'PUT'));
        const setAddress = async (next: TeamAddress) => {
            expect((await send(alice, `/team/${owner}/address`, next, 'PUT')).status).toBe(200);
        };
        if (address) await setAddress(address);
        const events = `/calendar/${owner}/calendars/${calendar.id}/events`;
        const create = async (title: string, guests: string[]) =>
            assertJson<CalendarEvent>(
                await send(alice, events, {
                    title,
                    startTime: new Date(Date.now() + 3600_000),
                    endTime: new Date(Date.now() + 7200_000),
                    allDay: false,
                    data: { attendees: guests.map(guest) },
                }),
            );
        const save = async (who: TestUser, event: CalendarEvent, body: object) =>
            assertJson<CalendarEvent>(await send(who, `${events}/${event.id}`, body, 'PUT'));
        const remove = async (event: CalendarEvent) => {
            const deleted = await call(alice, 'DELETE', `${events}/${event.id}`);
            expect(deleted.ok).toBe(true);
        };
        return { owner, name, events, setAddress, create, save, remove };
    }

    const fresh = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`;
    const mailbox = (address: string): TeamAddress => ({ address, mailbox: true, internalOnly: false });
    const copies = (address: string): TeamAddress => ({ address, mailbox: false, internalOnly: false });
    const internalCopies = (address: string): TeamAddress => ({ address, mailbox: false, internalOnly: true });
    const off: TeamAddress = { address: null, mailbox: false, internalOnly: false };
    const outsider = () => `team-guest-${crypto.randomUUID().slice(0, 8)}@external.com`;
    const unfolded = (mail: OutboundMail) => mail.icalEvent?.content.replace(/\r\n[ \t]/g, '') ?? '';
    const naming = (address: string) => new RegExp(`\\r\\nORGANIZER[^\\r]*:mailto:${address}\\r\\n`);

    const mailTo = (sent: () => OutboundMail[], address: string, what: string) =>
        eventually(async () => sent().find((mail) => mail.to[0]?.address === address), what);

    async function copyOf(who: TestUser, title: string): Promise<CalendarEventOccurrence | undefined> {
        const from = Math.floor(Date.now() / 1000);
        const range = await call(who, 'GET', `/calendar/${who.id}/event-range/${from}/${from + 86400}`);
        return (await assertJson<CalendarEventOccurrence[]>(range)).find((e) => e.title === title);
    }
    const bobsCopy = (title: string) => copyOf(bob, title);

    test("a member's save of another member's event keeps the stored ORGANIZER", async () => {
        const team = await teamCalendar();
        const GUEST = outsider();
        await mailing(async (sent) => {
            const event = await team.create('Team review', [GUEST]);
            expect(event.data?.organizer?.email).toBe(alice.email);

            const restated = await team.save(bob, event, { title: event.title, data: event.data });
            expect(restated.etag).toBe(event.etag);

            const renamed = await team.save(bob, event, { title: 'Team review moved' });
            expect(renamed.data?.organizer?.email).toBe(alice.email);
            const update = await mailTo(sent, GUEST, "Bob's update to reach the guest");
            expect(unfolded(update)).toMatch(naming(alice.email));
        });
    });

    test('a team with a mailbox organizes its new event, for outside guests and members alike', async () => {
        const address = fresh('support');
        const team = await teamCalendar(mailbox(address));
        const GUEST = outsider();
        await mailing(async (sent) => {
            const event = await team.create('Support review', [GUEST, bob.email]);
            expect(event.data?.organizer).toMatchObject({ email: address, name: team.name, ref: team.owner });
            const copy = await eventually(() => bobsCopy('Support review'), "Bob's copy");
            expect(copy.data?.organizer).toMatchObject({ email: address, ref: team.owner });

            const renamed = await team.save(bob, event, { title: 'Support review moved' });
            await team.remove(renamed);

            for (const [method, subject] of [
                ['REQUEST', 'Invitation: Support review'],
                ['REQUEST', 'Updated invitation: Support review moved'],
                ['CANCEL', 'Canceled: Support review moved'],
            ] as const) {
                const mail = await eventually(
                    async () => sent().find((m) => m.to[0]?.address === GUEST && m.subject === subject),
                    subject,
                );
                const { from, replyTo } = buildMailOptions(mail);
                expect({ from, replyTo }).toEqual({ from: { name: team.name, address }, replyTo: undefined });
                expect(mail.icalEvent?.method).toBe(method);
                expect(unfolded(mail)).toMatch(naming(address));
                expect(unfolded(mail)).not.toContain('X-EIGEN');
            }
        });
    });

    test('a team that wrote from its alias still organizes its event as its main address', async () => {
        const address = fresh('front');
        const alias = fresh('events');
        const team = await teamCalendar(mailbox(address));
        expect((await send(alice, `/team/${team.owner}/address`, { add: alias }, 'PUT')).status).toBe(200);
        const mailer = await import('../../lib/mailer/mailer');
        const outbound = spyOn(mailer, 'trySendMail').mockResolvedValue({ sent: true, refused: [] });
        try {
            const to = { value: [{ address: outsider(), name: '' }], text: 'guest' };
            const from = { value: [{ address: alias, name: '' }], text: alias };
            const mail = { subject: 'From the alias', text: 'Hello.', to, from };
            expect((await send(bob, `/mail/${team.owner}/message/send`, { mail })).status).toBe(200);
            expect(outbound.mock.calls.map(([sent]) => sent.from?.address)).toEqual([alias]);
        } finally {
            outbound.mockRestore();
        }

        await mailing(async () => {
            const event = await team.create('After the alias', [outsider()]);
            expect(event.data?.organizer).toMatchObject({ email: address, ref: team.owner });
        });
    });

    test("a member who lists herself on the team's event is a guest like any other", async () => {
        const team = await teamCalendar(mailbox(fresh('office')));
        const GUEST = outsider();
        await mailing(async (sent) => {
            const event = await team.create('Office review', [GUEST, alice.email, bob.email]);

            const invitation = await mailTo(sent, GUEST, 'the invitation to reach the guest');
            expect(unfolded(invitation)).toMatch(new RegExp(`\\r\\nATTENDEE[^\\r]*:mailto:${alice.email}\\r\\n`));
            await eventually(() => bobsCopy('Office review'), "Bob's copy");
            const copy = await eventually(() => copyOf(alice, 'Office review'), "Alice's copy");
            expect(copy.invitation).toBe(true);
            expect(sent().flatMap((mail) => mail.to.map((to) => to.address))).not.toContain(alice.email);

            const answered = await send(
                alice,
                `/calendar/${alice.id}/calendars/${copy.calendarId}/events/${copy.id}/rsvp`,
                { status: 'accepted' },
                'PUT',
            );
            expect(answered.status).toBe(200);
            await eventually(async () => {
                const held = await assertJson<CalendarEvent>(await call(alice, 'GET', `${team.events}/${event.id}`));
                return held.data?.attendees?.find((a) => a.email === alice.email)?.status === 'accepted' || undefined;
            }, "Alice's answer to reach the team's event");
        });
    });

    // Guests are told one at a time in list order, so once Charlie has the change, Alice and Bob were told or skipped.
    test("another member's save reaches his own copy, and the member who organizes gets none", async () => {
        const team = await teamCalendar();
        const guests = [alice.email, bob.email, charlie.email];
        const notices = await Promise.all(
            [bob, charlie].map(async (who) => spyOn((await getHome(who.id)).notifications, 'persist')),
        );
        const told = (title: string) =>
            notices.map((persist) => persist.mock.calls.filter(([notice]) => notice.body === title).length);
        const now = Date.now();
        try {
            await mailing(async () => {
                const series = await assertJson<CalendarEvent>(
                    await send(alice, team.events, {
                        title: 'Standup',
                        startTime: new Date(now + 3600_000),
                        endTime: new Date(now + 7200_000),
                        allDay: false,
                        rrule: 'FREQ=WEEKLY',
                        data: { attendees: guests.map(guest) },
                    }),
                );
                expect(series.data?.organizer).toMatchObject({ email: alice.email, ref: alice.id });
                await eventually(() => copyOf(charlie, 'Standup'), "Charlie's copy");
                expect(told('Standup')).toEqual([1, 1]);

                await team.save(bob, series, { title: 'Standup renamed' });
                await eventually(() => copyOf(charlie, 'Standup renamed'), "Charlie's renamed copy");
                expect((await bobsCopy('Standup renamed'))?.title).toBe('Standup renamed');

                const date = await team.save(bob, series, {
                    title: 'Standup once',
                    startTime: new Date(now + 3600_000),
                    endTime: new Date(now + 7200_000),
                    allDay: false,
                    data: series.data,
                    scope: 'this',
                    occurrence: new Date(now + 3600_000).toISOString().slice(0, 10),
                });
                expect(date.parentEventId).toBe(series.id);
                await eventually(() => copyOf(charlie, 'Standup once'), "Charlie's changed date");
                expect((await bobsCopy('Standup once'))?.occurrenceDate).toBe(date.recurrenceDate ?? 'no date');

                for (const title of ['Standup', 'Standup renamed', 'Standup once']) {
                    expect(await copyOf(alice, title)).toBeUndefined();
                }
                // Bob knows what he changed himself.
                expect(told('Standup renamed')).toEqual([0, 1]);
                expect(told('Standup once')).toEqual([0, 1]);

                await team.remove(series);
                await eventually(async () => ((await copyOf(charlie, 'Standup once')) ? undefined : true), 'no copy');
                expect(await bobsCopy('Standup once')).toBeUndefined();
            });
        } finally {
            for (const persist of notices) persist.mockRestore();
        }
    });

    test('a member who puts himself on the guest list gets the copy without a notice, and loses it when he leaves', async () => {
        const team = await teamCalendar();
        const persist = spyOn((await getHome(bob.id)).notifications, 'persist');
        try {
            await mailing(async (sent) => {
                const event = await team.create('Retro', [charlie.email]);
                const listed = event.data?.attendees ?? [];
                const joined = await team.save(bob, event, {
                    data: { attendees: [...listed, guest(bob.email)] },
                });
                await eventually(() => bobsCopy('Retro'), "Bob's copy");
                await team.save(bob, joined, { data: { attendees: listed } });
                await eventually(async () => ((await bobsCopy('Retro')) ? undefined : true), "Bob's copy to go");

                expect(persist.mock.calls.filter(([notice]) => notice.type === 'calendar-invite')).toEqual([]);
                expect(sent().flatMap((mail) => mail.to.map((to) => to.address))).not.toContain(bob.email);
            });
        } finally {
            persist.mockRestore();
        }
    });

    for (const [mode, address] of [
        ['copies', copies(fresh('billing'))],
        ['internal-only copies', internalCopies(fresh('billing'))],
        ['no address', off],
    ] as const) {
        test(`with ${mode}, the member who first adds guests organizes, and stays so once the team has a mailbox`, async () => {
            const team = await teamCalendar(address);
            const GUEST = outsider();
            await mailing(async (sent) => {
                const event = await team.create('Billing review', [GUEST]);
                expect(event.data?.organizer).toMatchObject({ email: alice.email, ref: alice.id });

                const held = fresh('billing');
                await team.setAddress(mailbox(held));
                const before = sent().length;
                const renamed = await team.save(bob, event, { title: 'Billing review moved' });
                expect(renamed.data?.organizer?.email).toBe(alice.email);
                const update = await mailTo(() => sent().slice(before), GUEST, 'the update to reach the guest');
                expect(update.from?.address).toBe(alice.email);
                const planned = await team.create('Billing planning', [outsider()]);
                expect(planned.data?.organizer?.email).toBe(held);
            });
        });
    }

    // A row outlives hosted mail being turned off, and no reply to its address would arrive then.
    test('with hosted mail off, the member who first adds guests organizes', async () => {
        const team = await teamCalendar(mailbox(fresh('desk')));
        process.env['MAIL_ENABLED'] = '0';
        await mailing(async () => {
            const event = await team.create('Desk review', [outsider()]);
            expect(event.data?.organizer?.email).toBe(alice.email);
        });
    });

    test('after the address changes, the next message names the new one', async () => {
        const team = await teamCalendar(mailbox(fresh('sales')));
        const GUEST = outsider();
        const renamed = fresh('deals');
        await mailing(async (sent) => {
            const event = await team.create('Sales review', [GUEST]);
            await mailTo(sent, GUEST, 'the invitation to reach the guest');
            await team.setAddress(mailbox(renamed));
            const before = sent().length;

            await team.save(bob, event, { title: 'Sales review moved' });

            const update = await mailTo(() => sent().slice(before), GUEST, 'the update to reach the guest');
            expect(update.from?.address).toBe(renamed);
            expect(unfolded(update)).toMatch(naming(renamed));
        });
    });

    for (const [change, address] of [
        ['switched to copies', copies(fresh('contact'))],
        ['turned off', off],
    ] as const) {
        test(`after the mailbox is ${change}, outside guests hear nothing more while members still do`, async () => {
            const held = fresh('contact');
            const team = await teamCalendar(mailbox(held));
            const GUEST = outsider();
            const title = `Contact review ${change}`;
            const warn = spyOn(console, 'warn');
            try {
                await mailing(async (sent) => {
                    const event = await team.create(title, [GUEST, bob.email]);
                    await mailTo(sent, GUEST, 'the invitation to reach the guest');
                    await eventually(() => bobsCopy(title), "Bob's copy");
                    await team.setAddress(address);
                    const before = sent().length;

                    const renamed = await team.save(alice, event, {
                        title: `${title} moved`,
                        data: {
                            attendees: [...(event.data?.attendees ?? []), guest(charlie.email)],
                        },
                    });
                    const copy = await eventually(() => bobsCopy(`${title} moved`), "Bob's updated copy");
                    expect(copy.data?.organizer?.ref).toBe(team.owner);
                    // No update rewrites a copy's organizer, so Charlie's first copy must name the address for good.
                    const invited = await eventually(() => copyOf(charlie, `${title} moved`), "Charlie's copy");
                    expect(invited.data?.organizer).toMatchObject({ email: held, name: team.name, ref: team.owner });
                    // A member's notice goes out from the server's own sender, with no address to reply to.
                    const notice = await mailTo(sent, charlie.email, "Charlie's notice");
                    const options = buildMailOptions(notice);
                    expect(options.from).toMatchObject({ address: `noreply@${getMailDomain()}` });
                    expect(options.replyTo).toBeUndefined();

                    await team.remove(renamed);
                    await eventually(
                        async () => ((await bobsCopy(`${title} moved`)) ? undefined : true),
                        'the copy to go',
                    );
                    const told = sent().slice(before);
                    expect(told.flatMap((mail) => mail.to.map((to) => to.address))).not.toContain(GUEST);
                    const skipped = warn.mock.calls.map(([line]) => String(line));
                    expect(skipped).toContain(`Skipped the iMIP invitation to ${GUEST}: the organizer has no address`);
                    expect(skipped).toContain(`Skipped the iMIP cancel to ${GUEST}: the organizer has no address`);
                });
            } finally {
                warn.mockRestore();
            }
        });
    }

    test('a mailbox turned on again mails the guests of the events the team organizes', async () => {
        const team = await teamCalendar(mailbox(fresh('back')));
        const GUEST = outsider();
        await mailing(async (sent) => {
            const event = await team.create('Back review', [GUEST]);
            await mailTo(sent, GUEST, 'the invitation to reach the guest');
            await team.setAddress(off);
            const address = fresh('back');
            await team.setAddress(mailbox(address));
            const before = sent().length;

            await team.save(alice, event, { title: 'Back review moved' });

            const update = await mailTo(() => sent().slice(before), GUEST, 'the update to reach the guest');
            expect(update.from?.address).toBe(address);
        });
    });

    const elsewhere = `sso-${crypto.randomUUID()}.com`;
    for (const [where, email, mailEnabled] of [
        ['on the mail domain', fresh('person'), '1'],
        ['on another domain', `person@${elsewhere}`, '1'],
        ['without hosted mail', fresh('person'), '0'],
    ]) {
        // Bob saves, so a Home that gave no address would name him instead.
        test(`a person ${where} organizes their calendar's event, whoever saves it`, async () => {
            await updateServerConfig({ memberDomains: { [elsewhere]: true } });
            const person = await createTestUser(email, 'testpassword123', 'Petra');
            process.env['MAIL_ENABLED'] = mailEnabled;
            const own = `/calendar/${person.id}/calendars`;
            const [calendar] = await assertJson<CalendarItem[]>(await call(person, 'GET', own));
            const shares = [{ targetId: bob.id, permission: 'write' }];
            expect((await send(person, `${own}/${calendar.id}`, { shares }, 'PUT')).status).toBe(200);
            const GUEST = outsider();
            await mailing(async (sent) => {
                const event = await assertJson<CalendarEvent>(
                    await send(bob, `${own}/${calendar.id}/events`, {
                        title: 'Own review',
                        startTime: new Date(Date.now() + 3600_000),
                        endTime: new Date(Date.now() + 7200_000),
                        allDay: false,
                        data: { attendees: [guest(GUEST)] },
                    }),
                );
                expect(event.data?.organizer).toMatchObject({ email, name: 'Petra', ref: person.id });
                const invitation = await mailTo(sent, GUEST, 'the invitation to reach the guest');
                expect(invitation.from).toEqual({ name: 'Petra', address: email });
                expect(unfolded(invitation)).toMatch(naming(email));
            });
        });
    }
});
