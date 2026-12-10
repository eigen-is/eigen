import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { CalendarEventOccurrence, CalendarItem } from '@workspace/lib/types/calendar';
import { drainHomeDeliveries } from '../../lib/home/home-relay';
import * as userModule from '../../lib/user/user';
import type { TestContext, TestUser } from '../setup';
import { assertJson, authedRequest, createTestUser, eventually, findOrFail, getTestContext } from '../setup';

const GUEST_COUNT = 5;

describe('An invitation to many members', () => {
    let ctx: TestContext;
    let calendarId: string;
    let guests: TestUser[];

    beforeAll(async () => {
        ctx = await getTestContext();
        const calendars = await assertJson<CalendarItem[]>(
            await authedRequest(ctx.alice.user.sessionToken, `/calendar/${ctx.alice.user.id}/calendars`),
        );
        calendarId = findOrFail(calendars, (c) => c.isDefault).id;
        guests = await Promise.all(
            Array.from({ length: GUEST_COUNT }, (_, i) =>
                createTestUser(`fan-out-${i}-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', `Guest ${i}`),
            ),
        );
    });

    // The reads of the users database the create and its fan-out make, counted once every guest has the copy.
    async function readsToInvite(title: string, invited: readonly TestUser[]): Promise<number> {
        const reads = spyOn(userModule, 'getUsersByIdOrEmail');
        try {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/calendar/${ctx.alice.user.id}/calendars/${calendarId}/events`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        title,
                        startTime: new Date(Date.now() + 3600_000),
                        endTime: new Date(Date.now() + 7200_000),
                        allDay: false,
                        data: {
                            attendees: invited.map((g) => ({ email: g.email, status: 'pending', role: 'required' })),
                        },
                    }),
                },
            );
            expect(res.status).toBe(200);
            for (const guest of invited) await eventOf(guest, title);
            await drainHomeDeliveries();
            return reads.mock.calls.length;
        } finally {
            reads.mockRestore();
        }
    }

    async function eventOf(guest: TestUser, title: string): Promise<CalendarEventOccurrence> {
        const from = Math.floor(Date.now() / 1000) - 86400;
        const to = Math.floor(Date.now() / 1000) + 86400 * 7;
        return eventually(async () => {
            const events = await assertJson<CalendarEventOccurrence[]>(
                await authedRequest(guest.sessionToken, `/calendar/${guest.id}/event-range/${from}/${to}`),
            );
            return events.find((e) => e.title === title);
        }, `the invitation to reach ${guest.email}`);
    }

    test('looks its guests up as often for many as for one, and every guest gets the copy', async () => {
        const one = await readsToInvite(`Fan-out one ${crypto.randomUUID()}`, guests.slice(0, 1));
        const title = `Fan-out many ${crypto.randomUUID()}`;
        const many = await readsToInvite(title, guests);

        expect(many).toBe(one);
        for (const guest of guests) {
            expect((await eventOf(guest, title)).data?.organizer?.email).toBe(ctx.alice.user.email);
        }
    });
});
