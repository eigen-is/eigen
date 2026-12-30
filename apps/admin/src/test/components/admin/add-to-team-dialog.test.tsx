// Add to team loads the teams when it opens, and a pick hands the selected users to one add, which closes the dialog
// once it has settled. While it runs its row is busy and a pick does nothing.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import { type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import type { Add } from '../../add-team-members';

// Team ids as the server makes them, so each team's owner id is a reference.
const ACME = 'team0'.padEnd(32, '0');
const DESIGN = 'team1'.padEnd(32, '0');
const SALES = 'team2'.padEnd(32, '0');

installHappyDom();

// The dialog's two hooks, stubbed: their own test covers the calls to better-auth and the toast of a refused add. Copies,
// because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAdmin = { ...(await import('@workspace/lib/admin')) };
const { useStubbedAdd } = await import('../../add-team-members');
const teamLoads: string[] = [];
const addMembers = mock(async (_add: Add) => {});
const ORG_TEAMS = [
    { id: ACME, name: 'Acme', createdAt: new Date('2026-09-01') },
    { id: DESIGN, name: 'Design', createdAt: new Date('2026-10-01') },
    { id: SALES, name: 'Équipe', createdAt: new Date('2026-10-02') },
];
const teams: { data: typeof ORG_TEAMS | undefined; error: Error | null } = { data: ORG_TEAMS, error: null };
mock.module('@workspace/lib/admin', () => ({
    ...realAdmin,
    useTeams: (organizationId: string) => {
        teamLoads.push(organizationId);
        return teams;
    },
    useAddTeamMembers: () => useStubbedAdd(addMembers),
}));
// The public config names the default team, which the picker never offers.
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePublicConfig: () => ({ data: { orgId: 'org-1', defaultTeamId: ACME } }),
}));
afterAll(() => {
    mock.module('@workspace/lib/admin', () => realAdmin);
    mock.module('@workspace/lib/public', () => realPublic);
});

const { act, createElement } = await import('react');
const { AuthProvider } = await import('@workspace/lib/auth');
const { AddToTeamDialog } = await import('../../../components/admin/add-to-team-dialog');

let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    teamLoads.length = 0;
    addMembers.mockClear();
    Object.assign(teams, { data: ORG_TEAMS, error: null });
});

const user = (id: string, teams: AdminUserRow['teams'] = []): AdminUserRow => ({
    id,
    name: `User ${id}`,
    email: `${id}@test.eigen.is`,
    promotionNeedsPassword: false,
    twoFactor: 'off',
    role: 'member',
    createdAt: new Date('2026-10-01'),
    lastActiveAt: null,
    teams,
});

async function renderDialog(open: boolean, onOpenChange: (open: boolean) => void = () => {}) {
    ({ unmount } = await renderInDocument(
        createElement(
            AuthProvider,
            null,
            createElement(AddToTeamDialog, {
                open,
                onOpenChange,
                users: [user('u1'), user('u2', [{ id: DESIGN, name: 'Design' }]), user('u3')],
            }),
        ),
    ));
}

const teamRow = (name: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((row) => row.textContent?.includes(name));

test('a closed dialog loads no teams', async () => {
    await renderDialog(false);
    expect(teamLoads).toEqual([]);
});

test('a team click adds the selected users not yet in it in one go, then closes the dialog', async () => {
    const closes: boolean[] = [];
    await renderDialog(true, (open) => closes.push(open));
    expect(teamLoads).toContain('org-1');
    await act(async () => teamRow('Design')?.click());
    expect(addMembers.mock.calls).toEqual([[{ teamId: DESIGN, userIds: ['u1', 'u3'] }]]);
    expect(closes).toEqual([false]);
});

test('the default team every user joins is not offered', async () => {
    await renderDialog(true);
    const names = [...document.querySelectorAll('[role="option"]')].map((b) => b.textContent);
    expect(names).toContain('Design');
    expect(names).not.toContain('Acme');
});

test('the search ignores accents, and Enter picks the first team it finds', async () => {
    await renderDialog(true);
    const search = document.querySelector('[role="dialog"] input');
    if (!(search instanceof HTMLInputElement)) throw new Error('no search field');
    await type(search, 'equipe');
    await act(async () =>
        search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })),
    );
    expect(addMembers.mock.calls).toEqual([[{ teamId: SALES, userIds: ['u1', 'u2', 'u3'] }]]);
});

test('while an add runs its team row shows a spinner, and no row adds anything more', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    addMembers.mockImplementationOnce(() => promise);
    await renderDialog(true);
    await act(async () => teamRow('Design')?.click());
    expect(teamRow('Design')?.querySelector('.eigen-late')).not.toBeNull();
    expect(teamRow('Équipe')?.querySelector('.eigen-late')).toBeNull();
    for (const name of ['Design', 'Équipe']) await act(async () => teamRow(name)?.click());
    await act(async () => resolve());
    expect(addMembers).toHaveBeenCalledTimes(1);
});

test('teams that fail to load say so, not that there are none', async () => {
    Object.assign(teams, { data: undefined, error: new Error('Server error (500)') });
    await renderDialog(true);
    expect(document.body.textContent).toContain('Could not load teams. Server error (500)');
    expect(document.body.textContent).not.toContain('There are no teams yet.');
});

test('the search field has the focus as the dialog opens', async () => {
    await renderDialog(true);
    expect(document.activeElement?.getAttribute('placeholder')).toBe('Search teams...');
});
