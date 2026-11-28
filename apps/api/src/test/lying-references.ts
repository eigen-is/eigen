import { getServerConfig } from '../lib/config/server-config';
import { deleteUserCompletely } from '../lib/user/delete-user';
import { createTestGuest, createTestUser, ensureServer } from './setup';

export type LyingReference = { what: string; value: string; memberAddress?: true };

// One of each reference a lying browser could send where a living member's id belongs. A field that takes only a
// reference refuses every one; a field that also takes a typed address turns a member's address into their id,
// so it loops over the rest.
export async function lyingReferences(): Promise<LyingReference[]> {
    await ensureServer();
    const slug = crypto.randomUUID();
    const [guest, leaver, member] = await Promise.all([
        createTestGuest('Lying Guest'),
        createTestUser(`lying-leaver-${slug}@test.eigen.is`, 'testpassword123', 'Lying Leaver'),
        createTestUser(`lying-member-${slug}@test.eigen.is`, 'testpassword123', 'Lying Member'),
    ]);
    await deleteUserCompletely(leaver.id, null);
    return [
        { what: "a guest's account id", value: guest.id },
        { what: "a former member's id", value: leaver.id },
        { what: 'an id nobody has', value: 'nobodyHasThisId0123456789abcdefg' },
        { what: "a member's address", value: member.email, memberAddress: true },
        { what: 'a team id', value: `team_${getServerConfig()?.defaultTeamId}` },
        { what: 'an own-domain address with no member', value: `lying-nobody-${slug}@test.eigen.is` },
    ];
}
