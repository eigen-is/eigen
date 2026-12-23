import { beforeAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { MEMBER_NAME_MAX_LENGTH } from '@workspace/lib/constants/auth';
import { getAvatarsDir } from '../../lib/config/paths';
import { avatarFileName, writeUserProfile } from '../../lib/user/profile';
import { getUserById } from '../../lib/user/user';
import { createTestUser, freshAddress, getTestContext, TEST_PNG_BYTES } from '../setup';
import { present } from '../wait-test-helpers';

// No form stops a name in the hook every new member passes, as an identity provider's name does, nor in a person's
// own card, which a contact app may write.
describe("An account's name", () => {
    beforeAll(async () => {
        await getTestContext();
    });

    test('a new member keeps the first MEMBER_NAME_MAX_LENGTH characters of a longer name', async () => {
        const member = await createTestUser(
            freshAddress('long-name'),
            'testpassword123',
            'N'.repeat(MEMBER_NAME_MAX_LENGTH + 50),
        );
        expect((await getUserById(member.id))?.name).toBe('N'.repeat(MEMBER_NAME_MAX_LENGTH));
    });

    test("a person's own card names the account with as much as fits", async () => {
        const member = await createTestUser(freshAddress('own-card'), 'testpassword123', 'Card');
        await writeUserProfile(member.id, 'F'.repeat(MEMBER_NAME_MAX_LENGTH + 1), null);
        expect((await getUserById(member.id))?.name).toBe('F'.repeat(MEMBER_NAME_MAX_LENGTH));
    });

    test("a person's own card without a name keeps the account's", async () => {
        const member = await createTestUser(freshAddress('no-name'), 'testpassword123', 'Card');
        await writeUserProfile(member.id, '', null);
        await writeUserProfile(member.id, '');
        expect((await getUserById(member.id))?.name).toBe('Card');
    });

    test('a rename keeps the profile photo', async () => {
        const member = await createTestUser(freshAddress('photo'), 'testpassword123', 'Card');
        await writeUserProfile(member.id, 'Card', Buffer.from(TEST_PNG_BYTES));
        const before = present(await getUserById(member.id), 'the member');
        await writeUserProfile(member.id, 'Renamed');
        expect(await getUserById(member.id)).toMatchObject({ name: 'Renamed', image: before.image });
        expect(existsSync(join(getAvatarsDir(), avatarFileName(member.id)))).toBe(true);
    });
});
