// An account's name keeps at most MEMBER_NAME_MAX_LENGTH characters where no form stops it: the hook every new member
// passes, as an identity provider's name does, and a person's own card, which a contact app may write. A card with no
// name leaves the account its old one.

import { beforeAll, describe, expect, test } from 'bun:test';
import { MEMBER_NAME_MAX_LENGTH } from '@workspace/lib/constants/auth';
import { writeUserProfile } from '../../lib/user/profile';
import { getUserById } from '../../lib/user/user';
import { createTestUser, getTestContext } from '../setup';

const address = (what: string) => `${what}-${crypto.randomUUID()}@test.eigen.is`;

describe("An account's name", () => {
    beforeAll(async () => {
        await getTestContext();
    });

    test('a new member keeps the first MEMBER_NAME_MAX_LENGTH characters of a longer name', async () => {
        const member = await createTestUser(
            address('long-name'),
            'testpassword123',
            'N'.repeat(MEMBER_NAME_MAX_LENGTH + 50),
        );
        expect((await getUserById(member.id))?.name).toBe('N'.repeat(MEMBER_NAME_MAX_LENGTH));
    });

    test("a person's own card names the account with as much as fits", async () => {
        const member = await createTestUser(address('own-card'), 'testpassword123', 'Card');
        await writeUserProfile(member.id, 'F'.repeat(MEMBER_NAME_MAX_LENGTH + 1), null);
        expect((await getUserById(member.id))?.name).toBe('F'.repeat(MEMBER_NAME_MAX_LENGTH));
    });

    test("a person's own card without a name keeps the account's", async () => {
        const member = await createTestUser(address('no-name'), 'testpassword123', 'Card');
        await writeUserProfile(member.id, '', null);
        expect((await getUserById(member.id))?.name).toBe('Card');
    });
});
