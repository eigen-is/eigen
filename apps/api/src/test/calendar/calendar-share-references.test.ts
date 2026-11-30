// A calendar share names its person by a reference, as a Drive share does. The settings dialog sends the whole list
// on every save: a share already on it is kept as stored, a former member's included, and only an added one is
// checked. A calendar is never shared outside the server, since a guest has no calendar.
import { beforeAll, describe, expect, test } from 'bun:test';
import type { CalendarItem } from '@workspace/lib/types/calendar';
import { PERSON_REFUSALS } from '@workspace/lib/validation';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import { lyingReferences } from '../lying-references';
import type { TestUser } from '../setup';
import { assertJson, authedRequest, createTestUser, ensureServer } from '../setup';

const PASSWORD = 'testpassword123';

let bob: TestUser;

beforeAll(async () => {
    await ensureServer();
    bob = await createTestUser(`share-bob-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Bob Share');
});

async function newCalendar(name: string): Promise<CalendarItem> {
    return assertJson<CalendarItem>(
        await authedRequest(bob.sessionToken, `/calendar/${bob.id}/calendars`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name }),
        }),
    );
}

const saveCalendar = (calendar: CalendarItem, body: object) =>
    authedRequest(bob.sessionToken, `/calendar/${bob.id}/calendars/${calendar.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });

const read = (targetId: string) => ({ targetId, permission: 'read' });

// Whether `user` may read the calendar's events, as the route a shared calendar is drawn from decides.
async function reads(user: TestUser, calendar: CalendarItem): Promise<boolean> {
    const res = await authedRequest(
        user.sessionToken,
        `/calendar/${bob.id}/calendars/${calendar.id}/event-range/1700000000/1900000000`,
    );
    return res.status === 200;
}

describe('a calendar share', () => {
    test('names a member typed by address by their id, and gives them the calendar', async () => {
        const mira = await createTestUser(`share-mira-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Mira');
        const calendar = await newCalendar('Shared by address');
        const saved = await assertJson<CalendarItem>(await saveCalendar(calendar, { shares: [read(mira.email)] }));
        expect<string[] | undefined>(saved.shares?.map((share) => share.targetId)).toEqual([mira.id]);
        expect(await reads(mira, calendar)).toBe(true);
    });

    test("refuses a member twice, by id and by today's address", async () => {
        const mira = await createTestUser(`share-mira-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Mira');
        const calendar = await newCalendar('Mira twice');
        const res = await saveCalendar(calendar, {
            shares: [read(mira.id), { targetId: mira.email, permission: 'write' }],
        });
        expect(res.status).toBe(400);
        expect(await res.text()).toContain(PERSON_REFUSALS.alreadyHasAccess);
    });

    test('refuses a member it holds already, typed by address', async () => {
        const mira = await createTestUser(`share-mira-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Mira');
        const calendar = await assertJson<CalendarItem>(
            await saveCalendar(await newCalendar('Mira again'), { shares: [read(mira.id)] }),
        );
        const res = await saveCalendar(calendar, { shares: [read(mira.id), read(mira.email)] });
        expect(res.status).toBe(400);
        expect(await res.text()).toContain(PERSON_REFUSALS.alreadyHasAccess);
    });

    test('with an outside address is refused with its own sentence', async () => {
        const calendar = await newCalendar('Outside');
        const res = await saveCalendar(calendar, { shares: [read('jan@other.org')] });
        expect(res.status).toBe(400);
        expect(await res.text()).toContain(PERSON_REFUSALS.calendarOutside);
    });

    // A member's address is turned into their id, and a team is a share a calendar takes.
    test('refuses every lying reference it adds', async () => {
        const calendar = await newCalendar('Lies');
        for (const { what, value, memberAddress } of await lyingReferences()) {
            if (memberAddress || value.startsWith('team_')) continue;
            const res = await saveCalendar(calendar, { shares: [read(value)] });
            expect({ what, status: res.status }).toEqual({ what, status: 400 });
        }
    });
});

describe('a calendar shared with a member who was deleted', () => {
    let anna: TestUser;
    let newAnna: TestUser;
    let calendar: CalendarItem;

    beforeAll(async () => {
        anna = await createTestUser(`share-anna-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Anna');
        calendar = await assertJson<CalendarItem>(
            await saveCalendar(await newCalendar('With Anna'), { shares: [read(anna.email)] }),
        );
        await deleteUserCompletely(anna.id, null);
        newAnna = await createTestUser(anna.email, PASSWORD, 'New Anna');
    });

    test('is renamed with its stored shares sent back, and the new holder of her address reads nothing', async () => {
        const res = await saveCalendar(calendar, { name: 'Renamed', shares: calendar.shares });
        const renamed = await assertJson<CalendarItem>(res);
        expect(renamed.name).toBe('Renamed');
        expect(renamed.shares).toEqual(calendar.shares);
        expect(await reads(newAnna, calendar)).toBe(false);
    });

    test('drops her share when the save leaves it out', async () => {
        const saved = await assertJson<CalendarItem>(await saveCalendar(calendar, { shares: [] }));
        expect(saved.shares).toEqual([]);
    });
});
