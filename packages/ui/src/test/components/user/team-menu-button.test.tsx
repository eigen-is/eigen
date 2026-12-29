// The menu that picks a team, as Share, Edit calendar and New chat show it: every team with its own picture, one already
// picked greyed out, and no button for someone without a team.
import { afterAll, expect, mock, test } from 'bun:test';
import type { Reference } from '@workspace/lib/types/owner';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { installHappyDom } from '../../happy-dom';
import { clickRow } from '../../menu-rows';
import { pressTrigger } from '../../pointer-press';
import { renderInDocument } from '../../render-in-document';

installHappyDom();
// Radix draws a picture only once it has loaded, and happy-dom loads none.
window.Image = class extends Image {
    public constructor() {
        super();
        Object.defineProperty(this, 'naturalWidth', { value: 8 });
    }
};

const DESIGN = { id: 'd'.repeat(32), name: 'Design' };
const SALES = { id: 'a'.repeat(32), name: 'Sales' };
let myTeams: (typeof DESIGN)[] = [];

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realHome = { ...(await import('@workspace/lib/home')) };
mock.module('@workspace/lib/home', () => ({ ...realHome, useMyTeams: () => ({ data: myTeams }) }));
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePerson: (ref: Reference) => ({
        kind: 'team',
        displayName: `picture of ${ref}`,
        resolvedEmail: 'Team',
        avatarSrc: 'data:,',
        isLoading: false,
    }),
}));
afterAll(() => {
    mock.module('@workspace/lib/home', () => realHome);
    mock.module('@workspace/lib/public', () => realPublic);
});

const { createElement } = await import('react');
const { TeamMenuButton } = await import('../../../components/user/team-menu-button');

const onPick = mock((_team: Reference) => {});
const render = (picked: readonly Reference[]) =>
    renderInDocument(createElement(TeamMenuButton, { label: 'Share with team', picked, onPick }));

test('each team shows its own picture, a picked one is greyed, and a click hands on the other', async () => {
    myTeams = [DESIGN, SALES];
    const { container } = await render([teamOwnerId(DESIGN.id)]);
    const button = container.querySelector('button');
    if (!button) throw new Error('no button');
    await pressTrigger(button);
    const rows = [...document.querySelectorAll('[role="menuitem"]')].map((row) => [
        row.textContent,
        row.querySelector('img')?.alt,
        row.getAttribute('aria-disabled'),
    ]);
    expect(rows).toEqual([
        ['Design', `picture of ${teamOwnerId(DESIGN.id)}`, 'true'],
        ['Sales', `picture of ${teamOwnerId(SALES.id)}`, null],
    ]);
    await clickRow('Sales');
    expect(onPick.mock.calls).toEqual([[teamOwnerId(SALES.id)]]);
});

test('someone without a team sees no button', async () => {
    myTeams = [];
    const { container } = await render([]);
    expect(container.querySelectorAll('button')).toHaveLength(0);
});
