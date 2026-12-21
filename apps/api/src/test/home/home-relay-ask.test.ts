import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { ApiError } from '../../lib/core';
import { getHome } from '../../lib/home';
import { askHome, getFromHomes } from '../../lib/home/home-relay';
import { getUserById } from '../../lib/user';
import { storedEvents, vevent } from '../calendar-test-helpers';
import { rejectionOf, statusOf } from '../rejection-test-helpers';
import { freshUser } from '../setup';
import { findOrFail, present } from '../wait-test-helpers';

afterEach(() => mock.restore());

describe('askHome', () => {
    test("answers with the asked Home's answer", async () => {
        const owner = await freshUser('Asked');
        const calendars = await askHome(owner.id, 'calendar:calendars', null);
        expect(calendars?.map((calendar) => calendar.isDefault)).toEqual([true]);
    });

    test("lets the Home's refusal through, where getFromHomes leaves that Home out", async () => {
        const owner = await freshUser('Refusing');
        const { calendar } = await getHome(owner.id);
        spyOn(calendar, 'getCalendars').mockRejectedValue(new ApiError(507, 'Storage quota exceeded'));
        expect(await statusOf(askHome(owner.id, 'calendar:calendars', null))).toBe(507);
        expect(await getFromHomes([owner.id], 'calendar:calendars', null)).toEqual(new Map());
    });

    test('lets a Home that throws throw', async () => {
        const owner = await freshUser('Throwing');
        const { calendar } = await getHome(owner.id);
        spyOn(calendar, 'getCalendars').mockRejectedValue(new Error('disk gone'));
        expect((await rejectionOf(askHome(owner.id, 'calendar:calendars', null))).message).toBe('disk gone');
    });

    test('refuses a Home that is not there with a 404', async () => {
        const nobody = crypto.randomUUID().replaceAll('-', '');
        expect(await statusOf(askHome(nobody, 'calendar:calendars', null))).toBe(404);
    });

    test('stores a series moved in only for a mover the asked Home lets write that calendar', async () => {
        const owner = await freshUser('Target');
        const asker = await freshUser('Asker');
        const mover = present(await getUserById(asker.id), 'the mover');
        const { calendar } = await getHome(owner.id);
        const calendarId = findOrFail(await calendar.getCalendars(), (item) => item.isDefault).id;
        const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', ...vevent(crypto.randomUUID(), 'Moved in'), 'END:VCALENDAR'];
        const ask = {
            calendarId,
            ics: ics.join('\r\n'),
            mover,
            caller: { id: mover.id, email: mover.email, isGuest: false, teamIds: [] },
        };

        expect(await askHome(owner.id, 'calendar:moved-in', ask)).toBeNull();
        await calendar.updateCalendar(calendarId, { shares: [{ targetId: mover.id, permission: 'read' }] });
        expect(await askHome(owner.id, 'calendar:moved-in', ask)).toBeNull();
        expect(storedEvents(calendar, calendarId)).toEqual([]);

        await calendar.updateCalendar(calendarId, { shares: [{ targetId: mover.id, permission: 'write' }] });
        expect((await askHome(owner.id, 'calendar:moved-in', ask))?.title).toBe('Moved in');
        expect(storedEvents(calendar, calendarId).map((row) => row.title)).toEqual(['Moved in']);
    });
});
