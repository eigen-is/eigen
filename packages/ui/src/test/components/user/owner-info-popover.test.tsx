// A team's popover counts its members, and a list that failed to load says so rather than count none.
import { afterAll, expect, mock, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realPublic = { ...(await import('@workspace/lib/public')) };
const realTeam = { ...(await import('@workspace/lib/team')) };
const members: { data: [] | undefined; isPending: boolean; error: Error | null } = {
    data: [],
    isPending: false,
    error: null,
};
mock.module('@workspace/lib/public', () => ({ ...realPublic, usePerson: () => ({ displayName: 'Design' }) }));
mock.module('@workspace/lib/team', () => ({ ...realTeam, useTeamMembers: () => members }));
afterAll(() => {
    mock.module('@workspace/lib/public', () => realPublic);
    mock.module('@workspace/lib/team', () => realTeam);
});

const { act, createElement } = await import('react');
const { OwnerInfoPopover } = await import('../../../components/user/owner-info-popover');

async function openedText() {
    const { container, unmount } = await renderInDocument(
        createElement(OwnerInfoPopover, { reference: testRef(`team_${'d'.repeat(32)}`), children: 'Design' }),
    );
    await act(async () => container.querySelector('button')?.click());
    const text = document.querySelector('[data-slot="popover-content"]')?.textContent;
    await unmount();
    return text;
}

test('a team without members counts none, and one whose members failed to load says that', async () => {
    expect(await openedText()).toBe('Design0 members');
    Object.assign(members, { data: undefined, error: new Error('Server error (500)') });
    expect(await openedText()).toBe('DesignCould not load members.');
});
