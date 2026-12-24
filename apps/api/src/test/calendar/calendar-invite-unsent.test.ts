import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { CalendarEvent, CalendarItem } from '@workspace/lib/types/calendar';
import type { Notification } from '@workspace/lib/types/notification';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { eq } from 'drizzle-orm';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import * as imip from '../../lib/calendar/imip';
import { getPublicConfig } from '../../lib/config/server-config';
import { getServerSettings, updateServerSettings } from '../../lib/config/server-settings';
import { getHome } from '../../lib/home';
import * as relay from '../../lib/home/home-relay';
import * as mailer from '../../lib/mailer/mailer';
import { drawnFrom, eventsUrl } from '../calendar-test-helpers';
import { restoreEnvAfterEach } from '../env-test-helpers';
import type { TestContext, TestUser } from '../setup';
import { addMember, assertJson, call, createTeam, freshAddress, freshUser, getTestContext } from '../setup';
import type { SmtpServer } from '../smtp-test-helpers';
import { startSmtpServer } from '../smtp-test-helpers';
import { eventually, findOrFail } from '../wait-test-helpers';

const START = '2027-06-07T09:00:00.000Z';
const MONDAYS = 'FREQ=WEEKLY;BYDAY=MO;COUNT=8';
// One mail's connection may still be closing when the next one opens.
const CONNECTION_LIMIT = 2;

let ctx: TestContext;
let olivia: TestUser;
let olivias: string;
let smtp: SmtpServer;

type Guest = { email: string; name?: string; ref?: string };

beforeAll(async () => {
    ctx = await getTestContext();
    olivia = await freshUser('Olivia Organizer');
    olivias = await defaultCalendarOf(olivia, olivia.id);
});

restoreEnvAfterEach(['MAIL_ENABLED', 'SMTP_HOST', 'SMTP_PORT']);

beforeEach(() => {
    smtp = startSmtpServer();
    process.env['MAIL_ENABLED'] = '1';
    process.env['SMTP_HOST'] = '127.0.0.1';
    process.env['SMTP_PORT'] = String(smtp.port);
});

afterEach(() => smtp.stop());

async function defaultCalendarOf(user: TestUser, ownerId: string): Promise<string> {
    const calendars = await assertJson<CalendarItem[]>(await call(user, 'GET', `/calendar/${ownerId}/calendars`));
    return findOrFail(calendars, (calendar) => calendar.isDefault).id;
}

const outsider = (name: string): Guest => ({ name, email: `guest-${crypto.randomUUID()}@else.test` });
const attendees = (guests: readonly Guest[]) =>
    guests.map((guest) => ({ ...guest, status: 'pending', role: 'required' }));

async function invite(
    guests: readonly Guest[],
    { by = olivia, url = eventsUrl(olivia, olivias), rrule }: { by?: TestUser; url?: string; rrule?: string } = {},
): Promise<CalendarEvent> {
    const res = await call(by, 'POST', url, {
        title: `Planning ${crypto.randomUUID()}`,
        startTime: START,
        endTime: '2027-06-07T10:00:00.000Z',
        allDay: false,
        timezone: 'Europe/Amsterdam',
        rrule,
        data: { attendees: attendees(guests) },
    });
    return assertJson<CalendarEvent>(res);
}

// Once the mails of the saves before it are out.
async function stopMailServer(): Promise<void> {
    await relay.drainHomeDeliveries();
    smtp.stop();
}

// The request waits for every delivery still running, so what a save has to say is in the list.
async function unsentNotices(user: TestUser): Promise<Notification[]> {
    const all = await assertJson<Notification[]>(await call(user, 'GET', `/notifications/${user.id}?limit=100`));
    return all.filter((notice) => notice.type === 'calendar-invite-unsent');
}

// Each row about the event as one sentence, without the event's name.
const unsentFor = async (user: TestUser, event: CalendarEvent) =>
    (await unsentNotices(user))
        .filter((notice) => notice.title.endsWith(`: ${event.title}`))
        .map((notice) => `${notice.title.replace(`: ${event.title}`, '')} to ${notice.body}`);

describe('A guest whose invitation mail does not leave', () => {
    test('is named to the organizer, and the guest who got theirs is not', async () => {
        const [anna, ben] = [outsider('Anna'), outsider('Ben')];
        smtp.refuse.set(ben.email, '550 5.1.1 User unknown');
        const event = await invite([anna, ben]);
        const [notice, ...more] = (await unsentNotices(olivia)).filter((n) => n.title.endsWith(event.title));
        expect(more).toEqual([]);
        expect(notice).toMatchObject({
            title: `Invitation not sent: ${event.title}`,
            body: 'Ben',
            actor: null,
            details: null,
            tag: expect.stringContaining(`calendar-unsent:${event.id}:${Date.parse(START)}:`),
        });
        expect(smtp.received).toEqual([anna.email]);
    });

    test('is named by address without a name, and each save says what it did not send', async () => {
        const nameless = { email: outsider('').email };
        const event = await invite([outsider('Anna'), nameless]);
        expect(await unsentFor(olivia, event)).toEqual([]);
        await stopMailServer();

        const url = `${eventsUrl(olivia, olivias)}/${event.id}`;
        expect((await call(olivia, 'PUT', url, { location: 'Room 1' })).status).toBe(200);
        expect(await unsentFor(olivia, event)).toEqual([`Update not sent to Anna and ${nameless.email}`]);
        expect((await call(olivia, 'DELETE', url)).status).toBe(200);
        expect((await unsentFor(olivia, event)).toSorted()).toEqual([
            `Cancellation not sent to Anna and ${nameless.email}`,
            `Update not sent to Anna and ${nameless.email}`,
        ]);
    });

    test('is named under an update when one save loses an invitation and a cancellation', async () => {
        const [anna, ben] = [outsider('Anna'), outsider('Ben')];
        const event = await invite([anna]);
        await stopMailServer();
        const data = { attendees: attendees([ben]) };
        expect((await call(olivia, 'PUT', `${eventsUrl(olivia, olivias)}/${event.id}`, { data })).status).toBe(200);
        expect(await unsentFor(olivia, event)).toEqual(['Update not sent to Anna and Ben']);
    });

    test('stays named after they were removed and a next save fails too', async () => {
        const [anna, ben] = [outsider('Anna'), outsider('Ben')];
        const event = await invite([anna, ben]);
        await stopMailServer();
        const url = `${eventsUrl(olivia, olivias)}/${event.id}`;
        const data = { attendees: attendees([ben]) };
        expect((await call(olivia, 'PUT', url, { data })).status).toBe(200);
        expect((await call(olivia, 'PUT', url, { location: 'Room 2' })).status).toBe(200);
        expect((await unsentFor(olivia, event)).toSorted()).toEqual([
            'Update not sent to Anna and Ben',
            'Update not sent to Ben',
        ]);
    });

    test.each([
        [4, 'Invitation not sent to Guest 1, Guest 2, Guest 3, and 1 more'],
        [5, 'Invitation not sent to Guest 1, Guest 2, Guest 3, and 2 more'],
    ])('is one of three the row names before it counts the rest, of %i guests', async (count, title) => {
        await stopMailServer();
        const event = await invite(Array.from({ length: count }, (_, i) => outsider(`Guest ${i + 1}`)));
        expect(await unsentFor(olivia, event)).toEqual([title]);
    });

    test('is never a member, who has the event, though the mail beside it fails', async () => {
        const before = getServerSettings().notifications.email.userOnCalendarInvite;
        await updateServerSettings({ notifications: { email: { userOnCalendarInvite: true } } });
        try {
            await stopMailServer();
            const { email, name, id } = await freshUser('Mia Member');
            const member = { email, name, ref: id };
            expect(await unsentFor(olivia, await invite([member]))).toEqual([]);
            const both = await invite([member, outsider('Anna')]);
            expect(await unsentFor(olivia, both)).toEqual(['Invitation not sent to Anna']);
        } finally {
            await updateServerSettings({ notifications: { email: { userOnCalendarInvite: before } } });
        }
    });

    test('is named when the mail cannot be written', async () => {
        const compose = spyOn(imip, 'composeInviteRequest').mockImplementation(() => {
            throw new Error('no file');
        });
        try {
            const event = await invite([outsider('Anna')]);
            expect(await unsentFor(olivia, event)).toEqual(['Invitation not sent to Anna']);
        } finally {
            compose.mockRestore();
        }
    });

    test('is named once for a save that splits a series, in a row that opens the new series', async () => {
        const series = await invite([outsider('Anna')], { rrule: MONDAYS });
        await stopMailServer();
        const known = new Set((await unsentNotices(olivia)).map((notice) => notice.id));
        const saved = await assertJson<CalendarEvent>(
            await call(olivia, 'PUT', `${eventsUrl(olivia, olivias)}/${series.id}`, {
                scope: 'this-and-following',
                occurrence: '2027-06-21',
                title: 'Later',
            }),
        );
        expect(saved.id).not.toBe(series.id);
        const notices = (await unsentNotices(olivia)).filter((notice) => !known.has(notice.id));
        expect(notices.map(({ title, body, tag }) => [title, body, tag])).toEqual([
            [
                'Update not sent: Later',
                'Anna',
                expect.stringContaining(`calendar-unsent:${saved.id}:${saved.startTime.getTime()}:`),
            ],
        ]);
    });
});

describe('The notice of an unsent invitation', () => {
    test('reaches the member who saved and the owner of the calendar, once each', async () => {
        const editor = await freshUser('Eddy Editor');
        const shared = await call(olivia, 'PUT', `/calendar/${olivia.id}/calendars/${olivias}`, {
            shares: [{ targetId: editor.id, permission: 'write' }],
        });
        expect(shared.status).toBe(200);
        await stopMailServer();
        const event = await invite([outsider('Anna')], { by: editor });
        expect(await unsentFor(editor, event)).toEqual(['Invitation not sent to Anna']);
        expect(await unsentFor(olivia, event)).toEqual(['Invitation not sent to Anna']);
    });

    test("is not given for a member's answer, which needs no mail", async () => {
        const mia = await freshUser('Mia Member');
        const event = await invite([{ email: mia.email, name: mia.name, ref: mia.id }]);
        await stopMailServer();
        const url = eventsUrl(mia, await defaultCalendarOf(mia, mia.id));
        const from = Date.parse(START) / 1000;
        const drawn = await drawnFrom(await call(mia, 'GET', `/calendar/${mia.id}/event-range/${from}/${from + 60}`));
        const copy = findOrFail(drawn, (occurrence) => occurrence.title === event.title);
        expect((await call(mia, 'PUT', `${url}/${copy.id}/rsvp`, { status: 'accepted' })).status).toBe(200);
        expect(await unsentNotices(mia)).toEqual([]);
    });

    // The team is named as the organizer by its mailbox's address, so without one its mail has no sender.
    test('reaches the member who saved for a team, also when the team lost its mailbox', async () => {
        const [member, colleague] = [await freshUser('Tom Team'), await freshUser('Cleo Colleague')];
        const teamId = await createTeam(ctx, getPublicConfig().orgId, `Unsent ${crypto.randomUUID()}`);
        const owner = teamOwnerId(teamId);
        const enabled = await call(ctx.alice.user, 'PUT', `/team/${owner}/settings`, { calendar: { enabled: true } });
        expect(enabled.status).toBe(200);
        for (const { id } of [member, colleague]) await addMember(ctx, teamId, id);
        const db = getAuthDrizzleDb();
        db.insert(mailAddress)
            .values({ address: freshAddress('unsent-team'), teamId, mailbox: true })
            .run();
        const calendarId = await defaultCalendarOf(ctx.alice.user, owner);
        const shares = [member, colleague].map(({ id }) => ({ targetId: id, permission: 'write' }));
        const shared = await call(ctx.alice.user, 'PUT', `/calendar/${owner}/calendars/${calendarId}`, { shares });
        expect(shared.status).toBe(200);

        const url = `/calendar/${owner}/calendars/${calendarId}/events`;
        const anna = outsider('Anna');
        const event = await invite([anna], { by: member, url });
        expect(await unsentFor(member, event)).toEqual([]);
        expect(smtp.received).toEqual([anna.email]);

        db.delete(mailAddress).where(eq(mailAddress.teamId, teamId)).run();
        expect((await call(member, 'PUT', `${url}/${event.id}`, { location: 'Room 1' })).status).toBe(200);
        expect(await unsentFor(member, event)).toEqual(['Update not sent to Anna']);
        expect(await unsentFor(colleague, event)).toEqual([]);
        expect(smtp.received).toEqual([anna.email]);
    });
});

describe('An invitation to more guests than the mail server takes connections', () => {
    test('reaches every guest, in the order of the list', async () => {
        smtp.maxConnections = CONNECTION_LIMIT;
        const guests = Array.from({ length: 8 }, (_, i) => outsider(`Guest ${i}`));
        const event = await invite(guests);
        expect(await unsentFor(olivia, event)).toEqual([]);
        expect(smtp.received).toEqual(guests.map((guest) => guest.email));
    });
});

describe('An invitation to a member and a guest outside', () => {
    test('is mailed to the guest while the copy of the member still waits', async () => {
        const { email, name, id } = await freshUser('Mia Member');
        const anna = outsider('Anna');
        const opened = Promise.withResolvers<void>();
        const push = spyOn(relay, 'pushToHomes').mockReturnValue(opened.promise);
        try {
            await invite([{ email, name, ref: id }, anna]);
            await eventually(async () => smtp.received.includes(anna.email), 'the mail to the guest');
        } finally {
            opened.resolve();
            push.mockRestore();
        }
    });

    // Mia is on one date alone, so the old series' change takes her copy, and only the new series' invitation can read
    // the mark from it first.
    test('splits for the member while the mail hangs, and names the guest in one notice', async () => {
        const mia = await freshUser('Mia Member');
        const guest = { email: mia.email, name: mia.name, ref: mia.id };
        const anna = outsider('Anna');
        const series = await invite([anna], { rrule: MONDAYS });
        const url = `${eventsUrl(olivia, olivias)}/${series.id}`;
        const occurrence = '2027-06-21';
        const data = { attendees: attendees([anna, guest]) };
        expect((await call(olivia, 'PUT', url, { scope: 'this', occurrence, data })).status).toBe(200);
        await relay.drainHomeDeliveries();
        const { calendar } = await getHome(mia.id);
        const held = () => calendar.getEventsByUid(series.uid);
        const [copy] = await held();
        const own = `${eventsUrl(mia, await defaultCalendarOf(mia, mia.id))}/${copy.id}`;
        expect((await call(mia, 'PUT', own, { visibility: 'private' })).status).toBe(200);

        const hanging = Promise.withResolvers<boolean>();
        const send = spyOn(mailer, 'sendMail').mockReturnValue(hanging.promise);
        try {
            const split = { scope: 'this-and-following', occurrence, title: 'Split', data };
            const saved = await assertJson<CalendarEvent>(await call(olivia, 'PUT', url, split));
            await eventually(async () => (await held()).length === 0, 'the old copy to go');
            const [moved] = await calendar.getEventsByUid(saved.uid);
            expect(moved).toMatchObject({ title: 'Split', visibility: 'private' });
            expect(send).toHaveBeenCalledTimes(1);
            hanging.resolve(false);
            const notices = (await unsentNotices(olivia)).filter((notice) => notice.title.endsWith(': Split'));
            expect(notices.map(({ title, body, tag }) => [title, body, tag])).toEqual([
                ['Update not sent: Split', 'Anna', expect.stringContaining(`calendar-unsent:${saved.id}:`)],
            ]);
        } finally {
            hanging.resolve(false);
            send.mockRestore();
        }
    });
});
