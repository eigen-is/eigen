// An account's name keeps at most MEMBER_NAME_MAX characters, trimmed, wherever it comes in: the sign-up hook every new
// member passes, as an identity provider's name does, better-auth's own update-user, a person's own card, which a
// contact app may write, and a guest's local part. A default calendar named after an older, longer name fits too.
import { beforeAll, describe, expect, test } from 'bun:test';
import { CALENDAR_NAME_MAX_LENGTH } from '@workspace/lib/constants/calendar';
import { MEMBER_NAME_MAX } from '@workspace/lib/validation';
import { createGuestUser } from '../../lib/auth/guest-auth';
import { getHome } from '../../lib/home/get-home';
import { writeUserProfile } from '../../lib/user/profile';
import { getUserById, updateUser } from '../../lib/user/user';
import { authedRequest, createTestGuest, createTestUser, getTestContext } from '../setup';

const address = (what: string) => `${what}-${crypto.randomUUID()}@test.eigen.is`;

describe("An account's name", () => {
    beforeAll(async () => {
        await getTestContext();
    });

    test('a new member keeps the first MEMBER_NAME_MAX characters of a longer name', async () => {
        const member = await createTestUser(address('long-name'), 'testpassword123', 'N'.repeat(MEMBER_NAME_MAX + 50));
        expect((await getUserById(member.id))?.name).toBe('N'.repeat(MEMBER_NAME_MAX));
    });

    test("a person's own card names the account with as much as fits", async () => {
        const member = await createTestUser(address('own-card'), 'testpassword123', 'Card');
        await writeUserProfile(member.id, 'C'.repeat(MEMBER_NAME_MAX + 1), null);
        expect((await getUserById(member.id))?.name).toBe('C'.repeat(MEMBER_NAME_MAX));
    });

    test('a cut that ends between first and last name keeps no space', async () => {
        const member = await createTestUser(address('two-names'), 'testpassword123', 'Two');
        await writeUserProfile(member.id, `${'F'.repeat(MEMBER_NAME_MAX - 1)} Last`, null);
        expect((await getUserById(member.id))?.name).toBe('F'.repeat(MEMBER_NAME_MAX - 1));
    });

    test("a rename through better-auth's update-user keeps as much as fits", async () => {
        const guest = await createTestGuest('Renaming Guest');
        const res = await authedRequest(guest.sessionToken, '/auth/update-user', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'R'.repeat(MEMBER_NAME_MAX * 3) }),
        });
        expect(res.status).toBe(200);
        expect((await getUserById(guest.id))?.name).toBe('R'.repeat(MEMBER_NAME_MAX));
    });

    test("a guest's name from a long local part fits too", async () => {
        const guest = await createGuestUser(`${'g'.repeat(MEMBER_NAME_MAX + 20)}@guests.example`);
        expect(guest.name).toBe('g'.repeat(MEMBER_NAME_MAX));
    });

    test('a default calendar named after an older, longer name fits a calendar name', async () => {
        const member = await createTestUser(address('old-name'), 'testpassword123', 'Old');
        await updateUser(member.id, 'O'.repeat(CALENDAR_NAME_MAX_LENGTH + 50), '');
        const calendars = await (await getHome(member.id)).calendar.getCalendars();
        expect(calendars.map((calendar) => calendar.name)).toEqual(['O'.repeat(CALENDAR_NAME_MAX_LENGTH)]);
    });
});
