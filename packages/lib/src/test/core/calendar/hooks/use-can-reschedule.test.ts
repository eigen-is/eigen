// A drag moves an event only where its save would go through as the organizer's: not a free/busy block, not a
// calendar the viewer can only read, and not somebody else's invitation, as the server judged it for the event's own
// calendar owner, whatever address its organizer line holds.
import { describe, expect, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { CalendarEventOccurrence, CalendarItem, EventData, SharedCalendar } from '@workspace/lib/types/calendar';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';

installHappyDom();

const VIEWER = 'v1ewer0000000000000000000000000a';
const OWNER = '0wner00000000000000000000000000b';
const TEAM = 'team_7eam000000000000000000000000000c';

const { useCanReschedule } = await import('../../../../core/calendar/hooks/use-can-reschedule');

const at = new Date(0);
const own: CalendarItem = {
    id: 'mine',
    name: 'Mine',
    color: '#3b82f6',
    isDefault: true,
    visible: true,
    ctag: 1,
    shares: null,
    createdAt: at,
    updatedAt: at,
};
const sharedCalendar = (calendarId: string, ownerUserId: string, permission: SharedCalendar['permission']) => ({
    id: `share-${calendarId}`,
    ownerUserId,
    calendarId,
    calendarName: calendarId,
    calendarColor: '#000000',
    permission,
    color: null,
    visible: true,
    createdAt: at,
    updatedAt: at,
});
const shared: SharedCalendar[] = [
    sharedCalendar('their', OWNER, 'write'),
    sharedCalendar('readable', OWNER, 'read'),
    sharedCalendar('busy', OWNER, 'free-busy'),
    sharedCalendar('team', TEAM, 'write'),
];
const event = (
    calendarId: string,
    invitation = false,
    data: EventData | null = null,
    id = 'e1',
): CalendarEventOccurrence => ({
    id,
    calendarId,
    uid: `${id}@eigen`,
    uri: `${id}.ics`,
    title: 'Review',
    description: null,
    location: null,
    startTime: new Date('2026-10-13T14:00:00Z'),
    endTime: new Date('2026-10-13T15:00:00Z'),
    allDay: false,
    rrule: null,
    timezone: null,
    parentEventId: null,
    recurrenceDate: null,
    status: 'confirmed',
    sequence: 0,
    etag: 'v1',
    data,
    createByUserId: VIEWER,
    invitation,
    createdAt: at,
    updatedAt: at,
    occurrenceDate: '2026-10-13',
});
const organizedBy = (email: string): EventData => ({
    organizer: { email },
    attendees: [{ email: 'guest@else.test', status: 'pending', role: 'required' }],
});

async function canReschedule() {
    const { latest, unmount } = await renderHook(() => useCanReschedule([own], shared), new QueryClient());
    await unmount();
    return latest;
}

describe('useCanReschedule', () => {
    test('an event moves unless the server calls it an invitation, whatever address its organizer line holds', async () => {
        const can = await canReschedule();
        expect(can(event('mine'))).toBe(true);
        expect(can(event('mine', false, organizedBy('boss@else.test')))).toBe(true);
        expect(can(event('mine', true, organizedBy('viewer@eigen.test')))).toBe(false);
    });

    test('a free/busy block and a calendar the viewer can only read do not move', async () => {
        const can = await canReschedule();
        expect(can(event('busy', false, null, ''))).toBe(false);
        expect(can(event('readable'))).toBe(false);
        expect(can(event('unknown'))).toBe(false);
    });

    test("a shared or team calendar's event moves as its owner's own, and an invitation there does not", async () => {
        const can = await canReschedule();
        expect(can(event('their', false, organizedBy('someone@else.test')))).toBe(true);
        expect(can(event('their', true, organizedBy('owner@eigen.test')))).toBe(false);
        expect(can(event('team', false, organizedBy('member@eigen.test')))).toBe(true);
        expect(can(event('team', true, organizedBy('member@eigen.test')))).toBe(false);
    });
});
