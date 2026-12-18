import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { ApiError } from '../../lib/core';
import { getHome } from '../../lib/home';
import { askHome, getFromHomes } from '../../lib/home/home-relay';
import { rejectionOf, statusOf } from '../rejection-test-helpers';
import { freshUser } from '../setup';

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
});
