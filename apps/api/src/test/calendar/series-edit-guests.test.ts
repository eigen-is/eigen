import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { occurrencesOf } from '@workspace/lib/calendar/calendar-utils';
import type { CalendarEvent, RecurrenceScope } from '@workspace/lib/types/calendar';
import type { Calendar } from '../../lib/calendar/calendar';
import type { AttendeeInput, EventPatchRequest } from '../../lib/calendar/types';
import { getHome } from '../../lib/home';
import * as relay from '../../lib/home/home-relay';
import * as mailer from '../../lib/mailer/mailer';
import type { User } from '../../lib/user';
import { defaultCalendarId, makeCalendar, putResource, resourceTextOf, storedEvents } from '../calendar-test-helpers';
import { statusOf } from '../rejection-test-helpers';
import { getTestContext } from '../setup';
import { eventually, findOrFail } from '../wait-test-helpers';

const TZ = 'Europe/Amsterdam';
const SERIES_GUEST = 'series@else.test';
const DATE_GUEST = 'onedate@else.test';

type Home = { calendar: Calendar; calendarId: string; user: User };

const guest = (email: string, ref?: string): AttendeeInput => ({ email, ref, status: 'pending', role: 'required' });

// A stored file whose eight dates a client cut to three, so an edited date after 18 January lies past the end.
async function endAfterThree({ calendar, calendarId }: Home, uid: string): Promise<void> {
    const { uri } = findOrFail(storedEvents(calendar, calendarId), (row) => row.uid === uid);
    const text = await resourceTextOf(calendar, calendarId, uri);
    expect((await putResource(calendar, calendarId, uri, text.replace('COUNT=8', 'COUNT=3'))).ok).toBe(true);
}

describe('Who hears a scoped write of a series', () => {
    let mailed: ReturnType<typeof spyOn<typeof mailer, 'sendMail'>>;
    let relayed: ReturnType<typeof spyOn<typeof relay, 'pushToHomes'>>;

    beforeEach(() => {
        mailed = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        relayed = spyOn(relay, 'pushToHomes').mockResolvedValue(undefined);
    });
    afterEach(() => {
        mailed.mockRestore();
        relayed.mockRestore();
    });

    // Every message since the last call, once each delivery the writes started is done: who, what, which date and
    // which series, the old one or the one a split made.
    async function heard(old: CalendarEvent): Promise<string[]> {
        await relay.drainHomeDeliveries();
        const which = (id: string) => (id === old.uid || id === old.id ? 'old' : 'new');
        // A member also gets a notice of a new invitation by mail, which carries no file.
        const mails = mailed.mock.calls.flatMap(([mail]) => {
            const text = String(mail.icalEvent?.content ?? '').replace(/\r\n[ \t]/g, '');
            const method = /^METHOD:(.*)$/m.exec(text)?.[1];
            const uid = /^UID:(.*)$/m.exec(text)?.[1] ?? '';
            const date = /^RRULE:FREQ=WEEKLY/m.test(text) ? null : /^RECURRENCE-ID[^:]*:\d{4}(\d\d)(\d\d)/m.exec(text);
            return method
                ? [`${mail.to[0].address} ${method} ${date ? `${date[1]}-${date[2]}` : 'series'} ${which(uid)}`]
                : [];
        });
        const pushes = relayed.mock.calls.map(([, message]) => {
            if (message.type === 'calendar:request') {
                const [first] = message.events;
                return `member REQUEST ${first.recurrenceDate?.slice(5) ?? 'series'} ${which(first.uid)}`;
            }
            if (message.type !== 'calendar:invitation-removal') return message.type;
            return `member CANCEL ${message.occurrence?.recurrenceDate.slice(5) ?? 'series'} ${which(message.orgEventId)}`;
        });
        mailed.mockClear();
        relayed.mockClear();
        return [...mails, ...pushes].toSorted();
    }

    // Mondays with a mailed guest and a member, and a guest of 1 February alone.
    async function invited(rrule = 'FREQ=WEEKLY;BYDAY=MO;COUNT=8') {
        const harness = await makeCalendar();
        const member = (await makeCalendar()).instance.home.user;
        const o: Home = {
            calendar: harness.instance,
            calendarId: await defaultCalendarId(harness),
            user: harness.instance.home.user,
        };
        const attendees = [guest(SERIES_GUEST), guest(member.email, member.id)];
        const { id } = await o.calendar.createEvent(
            o.calendarId,
            {
                title: 'Weekly',
                startTime: new Date('2027-01-04T09:00:00Z'),
                endTime: new Date('2027-01-04T10:00:00Z'),
                allDay: false,
                rrule,
                timezone: TZ,
                data: { attendees },
            },
            o.user,
        );
        const update = (input: EventPatchRequest) => o.calendar.updateEvent(o.calendarId, id, input, o.user);
        const remove = (scope: RecurrenceScope, occurrence: string) =>
            o.calendar.deleteEvent(o.calendarId, id, o.user, undefined, { scope, occurrence });
        await update({
            scope: 'this',
            occurrence: '2027-02-01',
            data: { attendees: [...attendees, guest(DATE_GUEST)] },
        });
        const old = findOrFail(storedEvents(o.calendar, o.calendarId), (row) => row.id === id);
        await heard(old);
        return { o, old, member, attendees, update, remove };
    }

    test('this date: the guests of that date hear of it, and nobody else', async () => {
        const { old, update } = await invited();
        await update({ scope: 'this', occurrence: '2027-01-11', title: 'Changed' });
        expect(await heard(old)).toEqual([`${SERIES_GUEST} REQUEST 01-11 old`, 'member REQUEST 01-11 old'].toSorted());
    });

    test('this date: a guest added there is invited to it alone', async () => {
        const { old, update, attendees } = await invited();
        await update({
            scope: 'this',
            occurrence: '2027-01-11',
            data: { attendees: [...attendees, guest('extra@else.test')] },
        });
        expect(await heard(old)).toEqual(
            [
                'extra@else.test REQUEST 01-11 old',
                `${SERIES_GUEST} REQUEST 01-11 old`,
                'member REQUEST 01-11 old',
            ].toSorted(),
        );
    });

    test('all: the series guests hear the series, and the guest of one date that date', async () => {
        const { old, update } = await invited();
        await update({ scope: 'all', occurrence: '2027-01-11', title: 'Changed' });
        expect(await heard(old)).toEqual(
            [
                `${DATE_GUEST} REQUEST 02-01 old`,
                `${SERIES_GUEST} REQUEST series old`,
                'member REQUEST series old',
            ].toSorted(),
        );
    });

    test('all, moved two days: the guest of one date hears its old day cancelled and its new one', async () => {
        const { old, update } = await invited();
        const times = { startTime: new Date('2027-01-13T09:00:00Z'), endTime: new Date('2027-01-13T10:00:00Z') };
        await update({ scope: 'all', occurrence: '2027-01-11', ...times });
        expect(await heard(old)).toEqual(
            [
                `${DATE_GUEST} CANCEL 02-01 old`,
                `${DATE_GUEST} REQUEST 02-03 old`,
                `${SERIES_GUEST} REQUEST series old`,
                'member REQUEST series old',
            ].toSorted(),
        );
    });

    test.each([
        ['keeps', 'FREQ=WEEKLY;BYDAY=MO,WE;COUNT=16', []],
        ['drops', 'FREQ=WEEKLY;BYDAY=TU;COUNT=8', [`${DATE_GUEST} CANCEL 02-01 old`]],
    ])('all, with a rule that %s it: what the guest of one date hears', async (_, rrule, messages) => {
        const { old, update } = await invited();
        await update({ scope: 'all', occurrence: '2027-01-18', rrule });
        expect((await heard(old)).filter((line) => line.startsWith(DATE_GUEST))).toEqual(messages);
    });

    test('all, every second week picked on a date moved by hand before: its own guest hears nothing', async () => {
        const { old, update } = await invited();
        const tuesday = { startTime: new Date('2027-02-02T09:00:00Z'), endTime: new Date('2027-02-02T10:00:00Z') };
        await update({ scope: 'this', occurrence: '2027-02-01', ...tuesday });
        await heard(old);
        const rrule = 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO';
        await update({ scope: 'all', occurrence: '2027-02-01', ...tuesday, rrule });
        expect(await heard(old)).toEqual(
            [`${SERIES_GUEST} REQUEST series old`, 'member REQUEST series old'].toSorted(),
        );
    });

    test.each([
        ['one nobody answered', []],
        ['one a guest accepted', [{ ...guest(SERIES_GUEST), status: 'accepted' as const }]],
    ])(
        'all, set to a date with a guest of its own and its weekday, from %s: that guest hears nothing',
        async (_, answers) => {
            const { old, update } = await invited('FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=16');
            for (const answer of answers) {
                await update({ scope: 'this', occurrence: '2027-01-29', data: { attendees: [answer] } });
            }
            await heard(old);
            const monday = { startTime: new Date('2027-02-01T09:00:00Z'), endTime: new Date('2027-02-01T10:00:00Z') };
            await update({ scope: 'all', occurrence: '2027-01-29', ...monday, rrule: 'FREQ=WEEKLY;BYDAY=MO' });
            expect((await heard(old)).filter((line) => line.startsWith(DATE_GUEST))).toEqual([]);
        },
    );

    test('all, an edited first date moved in a set of weekdays: the guests of the next date hear nothing', async () => {
        const { old, attendees, update } = await invited('FREQ=WEEKLY;BYDAY=MO,WE;COUNT=12');
        const next = { attendees: [...attendees, guest('extra@else.test')] };
        await update({ scope: 'this', occurrence: '2027-01-04', title: 'First' });
        await update({ scope: 'this', occurrence: '2027-01-06', data: next });
        await heard(old);
        const tuesday = { startTime: new Date('2027-01-05T09:00:00Z'), endTime: new Date('2027-01-05T10:00:00Z') };
        await update({ scope: 'all', occurrence: '2027-01-04', ...tuesday });
        expect(await heard(old)).toEqual([`${SERIES_GUEST} REQUEST 01-04 old`, 'member REQUEST 01-04 old'].toSorted());
    });

    test('all: a guest dropped from the opened date leaves the series', async () => {
        const { old, update } = await invited();
        await update({ scope: 'all', occurrence: '2027-01-11', data: { attendees: [guest(SERIES_GUEST)] } });
        expect(await heard(old)).toEqual(
            [
                `${DATE_GUEST} REQUEST 02-01 old`,
                `${SERIES_GUEST} REQUEST series old`,
                'member CANCEL series old',
            ].toSorted(),
        );
    });

    test('all: a guest of the series keeps the answer the series holds, not the one of the opened date', async () => {
        const harness = await makeCalendar();
        const o: Home = {
            calendar: harness.instance,
            calendarId: await defaultCalendarId(harness),
            user: harness.instance.home.user,
        };
        const accepted = { ...guest(SERIES_GUEST), status: 'accepted' as const };
        const declined = { ...accepted, status: 'declined' as const };
        const old = await o.calendar.createEvent(
            o.calendarId,
            {
                title: 'Weekly',
                startTime: new Date('2027-01-04T09:00:00Z'),
                endTime: new Date('2027-01-04T10:00:00Z'),
                allDay: false,
                rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=8',
                timezone: TZ,
                data: { attendees: [accepted] },
            },
            o.user,
        );
        const update = (input: EventPatchRequest) => o.calendar.updateEvent(o.calendarId, old.id, input, o.user);
        await update({ scope: 'this', occurrence: '2027-01-18', data: { attendees: [declined] } });
        await heard(old);
        await update({ scope: 'all', occurrence: '2027-01-18', title: 'Changed', data: { attendees: [declined] } });
        const answers = storedEvents(o.calendar, o.calendarId).map((row) => [
            row.recurrenceDate,
            row.data?.attendees?.map((a) => a.status),
        ]);
        expect(answers.toSorted()).toEqual([
            [null, ['accepted']],
            ['2027-01-18', ['declined']],
        ]);
        expect(await heard(old)).toEqual([`${SERIES_GUEST} REQUEST series old`]);
    });

    test('this and following: the old series shrinks, the new one invites, and the guest of one date moves once', async () => {
        const { old, update } = await invited();
        await update({ scope: 'this-and-following', occurrence: '2027-01-25', title: 'Later' });
        expect(await heard(old)).toEqual(
            [
                `${DATE_GUEST} CANCEL 02-01 old`,
                `${DATE_GUEST} REQUEST 02-01 new`,
                `${SERIES_GUEST} REQUEST series new`,
                `${SERIES_GUEST} REQUEST series old`,
                'member REQUEST series new',
                'member REQUEST series old',
            ].toSorted(),
        );
    });

    test('this and following with "Does not repeat": the guest of a later date hears it cancelled', async () => {
        const { old, update } = await invited();
        await update({ scope: 'this-and-following', occurrence: '2027-01-25', title: 'Once', rrule: null });
        expect(await heard(old)).toEqual(
            [
                `${DATE_GUEST} CANCEL 02-01 old`,
                `${SERIES_GUEST} REQUEST series new`,
                `${SERIES_GUEST} REQUEST series old`,
                'member REQUEST series new',
                'member REQUEST series old',
            ].toSorted(),
        );
    });

    test.each([
        ['this', [`${DATE_GUEST} CANCEL 02-01 old`, `${SERIES_GUEST} CANCEL 02-01 old`, 'member CANCEL 02-01 old']],
        [
            'this-and-following',
            [`${DATE_GUEST} CANCEL 02-01 old`, `${SERIES_GUEST} REQUEST series old`, 'member REQUEST series old'],
        ],
        ['all', [`${DATE_GUEST} CANCEL series old`, `${SERIES_GUEST} CANCEL series old`, 'member CANCEL series old']],
    ] as const)('deleting %s from 1 February', async (scope, messages) => {
        const { old, remove } = await invited();
        await remove(scope, scope === 'this-and-following' ? '2027-01-25' : '2027-02-01');
        expect(await heard(old)).toEqual(messages.toSorted());
    });

    test('deleting this and following past the end of the series cancels each edited date from there on', async () => {
        const { o, old, update, remove } = await invited();
        await update({ scope: 'this', occurrence: '2027-02-08', title: 'Extra' });
        await endAfterThree(o, old.uid);
        await heard(old);
        await remove('this-and-following', '2027-02-01');
        expect(await heard(old)).toEqual(
            [
                `${DATE_GUEST} CANCEL 02-01 old`,
                `${SERIES_GUEST} CANCEL 02-01 old`,
                `${SERIES_GUEST} CANCEL 02-08 old`,
                'member CANCEL 02-01 old',
                'member CANCEL 02-08 old',
            ].toSorted(),
        );
    });
});

async function member(id: string): Promise<Home> {
    const { calendar, user } = await getHome(id);
    return { calendar, calendarId: findOrFail(await calendar.getCalendars(), (c) => c.isDefault).id, user };
}

// Alice invites Bob to eight Mondays, and Bob's copy arrives.
async function invitation() {
    const ctx = await getTestContext();
    const alice = await member(ctx.alice.user.id);
    const bob = await member(ctx.bob.user.id);
    const title = `Invited ${crypto.randomUUID()}`;
    const series = await alice.calendar.createEvent(
        alice.calendarId,
        {
            title,
            startTime: new Date('2027-01-04T09:00:00Z'),
            endTime: new Date('2027-01-04T10:00:00Z'),
            allDay: false,
            rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=8',
            timezone: TZ,
            data: { attendees: [guest(bob.user.email, bob.user.id)] },
        },
        alice.user,
    );
    const copy = await eventually(
        async () => (await bob.calendar.getEventsByUid(series.uid)).find((e) => !e.parentEventId),
        'the invitation to reach Bob',
    );
    // Bob's answer on each of Alice's rows, by date, the series under its own name.
    const answers = async () =>
        Object.fromEntries(
            (await alice.calendar.getEventsByUid(series.uid)).map((row) => [
                row.recurrenceDate ?? 'series',
                row.data?.attendees?.find((a) => a.ref === bob.user.id)?.status ?? row.status,
            ]),
        );
    const bobsDates = async () => (await bob.calendar.getEventsByUid(series.uid)).map((row) => row.recurrenceDate);
    return { alice, bob, copy, answers, bobsDates };
}

describe("A guest's scoped write of an invitation", () => {
    test('deleting one date declines that date alone', async () => {
        const { bob, copy, answers } = await invitation();
        await bob.calendar.deleteEvent(copy.calendarId, copy.id, bob.user, undefined, {
            scope: 'this',
            occurrence: '2027-01-11',
        });
        await eventually(async () => (await answers())['2027-01-11'] === 'declined', 'the decline');
        expect(await answers()).toEqual({ series: 'pending', '2027-01-11': 'declined' });
    });

    test('deleting one moved date declines that date alone, as its own row named it', async () => {
        const { alice, bob, copy, answers } = await invitation();
        const masterId = findOrFail(await alice.calendar.getEventsByUid(copy.uid), (e) => !e.parentEventId).id;
        await alice.calendar.updateEvent(
            alice.calendarId,
            masterId,
            {
                scope: 'this',
                occurrence: '2027-01-18',
                startTime: new Date('2027-01-18T14:00:00Z'),
                endTime: new Date('2027-01-18T15:00:00Z'),
            },
            alice.user,
        );
        await eventually(
            async () => (await bob.calendar.getEventsByUid(copy.uid)).find((e) => e.recurrenceDate === '2027-01-18'),
            'the moved date to reach Bob',
        );
        const at = { scope: 'this' as const, occurrence: '2027-01-18' };
        await bob.calendar.deleteEvent(copy.calendarId, copy.id, bob.user, undefined, at);
        await eventually(async () => (await answers())['2027-01-18'] === 'declined', 'the decline');
        expect((await answers())['series']).toBe('pending');
    });

    test('deleting this and following cuts the copy and declines the series', async () => {
        const { bob, copy, answers, bobsDates } = await invitation();
        await bob.calendar.deleteEvent(copy.calendarId, copy.id, bob.user, undefined, {
            scope: 'this-and-following',
            occurrence: '2027-01-25',
        });
        await eventually(async () => (await answers())['series'] === 'declined', 'the decline');
        const shown = occurrencesOf(
            await bob.calendar.getEventsInRange(
                new Date('2027-01-01T00:00:00Z'),
                new Date('2027-03-31T00:00:00Z'),
                bob.calendarId,
            ),
        );
        expect(shown.filter((e) => e.uid === copy.uid).map((e) => e.occurrenceDate)).toEqual([
            '2027-01-04',
            '2027-01-11',
            '2027-01-18',
        ]);
        expect(await bobsDates()).toEqual([null]);
    });

    test('deleting all removes the copy and declines the series', async () => {
        const { bob, copy, answers, bobsDates } = await invitation();
        await bob.calendar.deleteEvent(copy.calendarId, copy.id, bob.user, undefined, {
            scope: 'all',
            occurrence: '2027-01-25',
        });
        await eventually(async () => (await answers())['series'] === 'declined', 'the decline');
        expect(await bobsDates()).toEqual([]);
    });

    test('a guest sets reminders on one date or on all and nothing else, and may not split', async () => {
        const { bob, copy } = await invitation();
        const reminders = [{ type: 'notification' as const, minutes: 5 }];
        const save = (scope: RecurrenceScope, minutes: number, occurrence: string) =>
            bob.calendar.updateEvent(
                copy.calendarId,
                copy.id,
                {
                    scope,
                    occurrence,
                    title: 'Hijacked',
                    data: { reminders: [{ ...reminders[0], minutes }] },
                },
                bob.user,
            );
        await save('this', 5, '2027-01-11');
        await save('all', 10, '2027-01-25');
        expect(await statusOf(save('this-and-following', 15, '2027-01-25'))).toBe(400);
        const rows = await bob.calendar.getEventsByUid(copy.uid);
        expect(
            rows.map((row) => [row.recurrenceDate, row.title, row.data?.reminders?.map((r) => r.minutes)]).toSorted(),
        ).toEqual([
            [null, copy.title, [10]],
            ['2027-01-11', copy.title, [5]],
        ]);
    });

    test('a guest clears the color of their copy with an empty one', async () => {
        const { bob, copy } = await invitation();
        const paint = async (color: string) => {
            await bob.calendar.updateEvent(copy.calendarId, copy.id, { scope: 'all', data: { color } }, bob.user);
            return findOrFail(await bob.calendar.getEventsByUid(copy.uid), (row) => !row.parentEventId).data?.color;
        };
        expect(await paint('#ff0000')).toBe('#ff0000');
        expect(await paint('')).toBeUndefined();
    });
});

describe('An edited date after the end of a series, in the calendar of a guest', () => {
    const DATES = ['01-04T09:00', '01-11T09:00', '01-18T09:00'];

    // Bob holds Alice's three Mondays and an edited date on 8 and on 15 February, the second under its own title.
    async function endedInvitation() {
        const { alice, bob, copy } = await invitation();
        const { id } = findOrFail(await alice.calendar.getEventsByUid(copy.uid), (row) => !row.parentEventId);
        const update = (input: EventPatchRequest) =>
            alice.calendar.updateEvent(alice.calendarId, id, input, alice.user);
        const { title } = copy;
        await update({ scope: 'this', occurrence: '2027-02-08', location: 'Room 1' });
        await update({ scope: 'this', occurrence: '2027-02-15', title: `${title} extra` });
        await endAfterThree(alice, copy.uid);
        await update({ scope: 'all', description: 'Three times' });
        // What Bob's calendar shows once every message has arrived, less the title all of its dates start with.
        const bobSees = async () => {
            await relay.drainHomeDeliveries();
            const range = [new Date('2027-01-01T00:00:00Z'), new Date('2027-03-31T00:00:00Z')] as const;
            return occurrencesOf(await bob.calendar.getEventsInRange(...range, bob.calendarId))
                .filter((row) => row.title.startsWith(title))
                .map((row) => row.startTime.toISOString().slice(5, 16) + row.title.slice(title.length))
                .toSorted();
        };
        expect(await bobSees()).toEqual([...DATES, '02-08T09:00', '02-15T09:00 extra']);
        return { alice, id, title, update, bobSees };
    }

    test('goes with every later one when the organizer deletes this and following', async () => {
        const { alice, id, bobSees } = await endedInvitation();
        const at = { scope: 'this-and-following' as const, occurrence: '2027-02-08' };
        await alice.calendar.deleteEvent(alice.calendarId, id, alice.user, undefined, at);
        expect(await bobSees()).toEqual(DATES);
    });

    test('shows once when the organizer picks a rule there', async () => {
        const { title, update, bobSees } = await endedInvitation();
        await update({
            scope: 'this-and-following',
            occurrence: '2027-02-08',
            title: `${title} later`,
            rrule: 'FREQ=WEEKLY;COUNT=3',
        });
        expect(await bobSees()).toEqual([...DATES, '02-08T09:00 later', '02-15T09:00 extra', '02-22T09:00 later']);
    });
});

describe('Telling the guests of a save', () => {
    afterEach(() => mock.restore());

    test('is a Home delivery from its start, so a drain waits for the lookups before its first push too', async () => {
        spyOn(mailer, 'sendMail').mockResolvedValue(true);
        const relayed = spyOn(relay, 'pushToHomes').mockResolvedValue(undefined);
        const organizer = await makeCalendar();
        const member = (await makeCalendar()).instance.home.user;
        await organizer.instance.createEvent(
            await defaultCalendarId(organizer),
            {
                title: 'Lunch',
                startTime: new Date('2027-01-04T12:00:00Z'),
                endTime: new Date('2027-01-04T13:00:00Z'),
                allDay: false,
                timezone: TZ,
                data: { attendees: [guest(member.email, member.id)] },
            },
            organizer.instance.home.user,
        );
        await relay.drainHomeDeliveries();
        expect(relayed).toHaveBeenCalledTimes(1);
    });
});
