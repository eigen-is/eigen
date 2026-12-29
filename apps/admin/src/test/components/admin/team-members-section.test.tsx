// A team's Members section gives each member a remove button named after them, so a screen reader hears whom it
// removes. The organization's default team, which every user joins, is the exception: there nobody can be removed,
// so no row has the button and the section says which team it is. The button asks before it removes anyone. The section
// counts the members, or says there are none, only once the list has arrived. A list that failed to load says so, and so
// does the dialog that adds a member.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import type { OrgTeam } from '@workspace/lib/types/admin';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

// User ids as the server makes them, since each row asks who its member is by reference.
const U1 = 'u1'.padEnd(32, '0');
const U2 = 'u2'.padEnd(32, '0');

// The members, who they are and the public config are stubbed so the section needs no server. Copies, because
// mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePublicConfig: () => ({ data: { orgId: 'org-1', defaultTeamId: 'team-0' } }),
    usePerson: (ref?: string) => ({
        kind: 'member',
        displayName: ref === U1 ? 'Ada' : 'nameless@test.eigen.is',
        resolvedEmail: ref === U1 ? 'ada@test.eigen.is' : 'nameless@test.eigen.is',
        avatarSrc: '',
        isLoading: false,
    }),
}));
const ADA_AND_NAMELESS = [
    { userId: U1, ref: U1, name: 'Ada', email: 'ada@test.eigen.is' },
    { userId: U2, ref: U2, name: '', email: 'nameless@test.eigen.is' },
];
// What the members' fetch has brought, undefined while it runs.
let members: typeof ADA_AND_NAMELESS | undefined = ADA_AND_NAMELESS;
let failure: Error | null = null;
const realTeam = { ...(await import('@workspace/lib/team')) };
mock.module('@workspace/lib/team', () => ({
    ...realTeam,
    useTeamMembers: () => ({ data: members, isPending: members === undefined, error: failure }),
}));
const removeMember = mock(async (_member: { teamId: string; userId: string }) => {});
const realAdmin = { ...(await import('@workspace/lib/admin')) };
mock.module('@workspace/lib/admin', () => ({
    ...realAdmin,
    useMembers: () => ({ data: [] }),
    useRemoveTeamMember: () => ({ mutateAsync: removeMember, isPending: false }),
}));
afterAll(() => {
    mock.module('@workspace/lib/public', () => realPublic);
    mock.module('@workspace/lib/team', () => realTeam);
    mock.module('@workspace/lib/admin', () => realAdmin);
});

const { act, createElement } = await import('react');
const { AuthProvider } = await import('@workspace/lib/auth');
const { TeamMembersSection } = await import('../../../components/admin/team-members-section');

let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    removeMember.mockClear();
    members = ADA_AND_NAMELESS;
    failure = null;
});

async function render(teamId: string) {
    const team: OrgTeam = { id: teamId, name: 'Design', createdAt: new Date('2026-10-01') };
    let container: HTMLElement;
    ({ container, unmount } = await renderInDocument(
        createElement(AuthProvider, null, createElement(TeamMembersSection, { team })),
    ));
    return container;
}

// The Add button is the only other button in the section.
const removeButtons = (section: HTMLElement) => section.querySelectorAll('button').length - 1;

const buttonNamed = (section: HTMLElement, name: string) => section.querySelector(`button[aria-label="${name}"]`);

const DEFAULT_TEAM_NOTE = "This is the organization's default team. Every user joins it, so it can't be deleted.";

test('a team an admin made has a remove button on each member, named after the name or email the row shows', async () => {
    const section = await render('team-1');
    expect(section.textContent).toContain('Ada');
    expect(removeButtons(section)).toBe(2);
    expect(buttonNamed(section, 'Remove Ada from team')).not.toBeNull();
    expect(buttonNamed(section, 'Remove nameless@test.eigen.is from team')).not.toBeNull();
    expect(buttonNamed(section, 'Remove from team')).toBeNull();
    expect(section.textContent).not.toContain(DEFAULT_TEAM_NOTE);
});

test('the default team has no remove button on any member, and says it is the default team', async () => {
    const section = await render('team-0');
    expect(section.textContent).toContain('Ada');
    expect(removeButtons(section)).toBe(0);
    expect(section.textContent).toContain(DEFAULT_TEAM_NOTE);
});

test('the section counts its members, or says there are none, only once the list has arrived', async () => {
    members = undefined;
    const loading = await render('team-1');
    expect(loading.querySelector('h3')?.textContent).toBe('Members');
    expect(loading.textContent).not.toContain('No members yet.');
    await unmount();

    members = [];
    const empty = await render('team-1');
    expect(empty.querySelector('h3')?.textContent).toBe('Members (0)');
    expect(empty.textContent).toContain('No members yet.');
});

test('members that fail to load say so, in the section and in the dialog that adds one', async () => {
    members = undefined;
    failure = new Error('Server error (500)');
    const section = await render('team-1');
    expect(section.textContent).toContain('Could not load members. Server error (500)');
    expect(section.textContent).not.toContain('No members yet.');
    await act(async () => [...section.querySelectorAll('button')].find((b) => b.textContent === 'Add')?.click());
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Could not load users. Server error (500)');
    expect(dialog?.textContent).not.toContain('All members are already in this team.');
});

test('the remove button asks first, and Remove takes the member out of the team', async () => {
    const section = await render('team-1');
    await act(async () =>
        buttonNamed(section, 'Remove Ada from team')?.dispatchEvent(new MouseEvent('click', { bubbles: true })),
    );
    expect(removeMember).not.toHaveBeenCalled();
    const question = document.querySelector('[role="dialog"]');
    expect(question?.querySelector('h2')?.textContent).toBe('Remove from team');
    expect(question?.textContent).toContain('Remove Ada from Design?');

    const remove = [...(question?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Remove');
    await act(async () => remove?.click());
    expect(removeMember.mock.calls).toEqual([[{ teamId: 'team-1', userId: U1 }]]);
});
