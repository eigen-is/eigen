import { describe, expect, test } from 'bun:test';
import { listWaitlist, submitWaitlist } from '../../lib/waitlist/waitlist';

// A file of its own, so nothing has opened the waitlist database before: a second first caller must await the same
// open, as createAsyncSingleton memoizes the init promise, rather than read the handle before it resolves.
describe('Waitlist', () => {
    test('concurrent first waitlist calls do not race the DB singleton (cold start)', async () => {
        const [first, second] = [
            `race-a-${crypto.randomUUID()}@example.com`,
            `race-b-${crypto.randomUUID()}@example.com`,
        ];
        await Promise.all([submitWaitlist(first, ''), submitWaitlist(second, '')]);

        const emails = (await listWaitlist()).map((e) => e.email);
        expect(emails).toContain(first);
        expect(emails).toContain(second);
    });
});
