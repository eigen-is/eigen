// The teams list sorts by name until a header is clicked, with the newest team first on Created. A search ignores
// accents, and the arrow keys open the next team.
import { afterEach, expect, mock, test } from 'bun:test';
import type { OrgTeam } from '@workspace/lib/types/admin';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import { pressListKey } from '../../press-list-key';

installHappyDom();

const { act, createElement } = await import('react');
const { AuthProvider } = await import('@workspace/lib/auth');
const { AdminTeamsTable } = await import('../../../components/admin/teams-table');

// Team ids as the server makes them, since each row draws its team's avatar by reference.
const team = (id: string, name: string, created: string): OrgTeam => ({
    id: id.padEnd(32, '0'),
    name,
    createdAt: new Date(created),
});
const teams = [
    team('t1', 'Team 10', '2026-10-01'),
    team('t2', 'Équipe', '2026-10-02'),
    team('t3', 'Team 2', '2026-10-03'),
];

let unmount = async () => {};
afterEach(() => unmount());

async function renderTable(searchQuery = '', onRowClick = (_teamId: string) => {}) {
    let container: HTMLElement;
    ({ container, unmount } = await renderInDocument(
        createElement(AuthProvider, null, createElement(AdminTeamsTable, { teams, searchQuery, onRowClick })),
    ));
    return container;
}

const names = (container: HTMLElement) =>
    [...container.querySelectorAll('button.eigen-list-item .truncate.font-medium')].map((cell) => cell.textContent);

test('the list sorts by name, the numbers in it by value, and by the newest team once Created is clicked', async () => {
    const table = await renderTable();
    expect(names(table)).toEqual(['Équipe', 'Team 2', 'Team 10']);
    await act(async () => {
        [...table.querySelectorAll('button')].find((button) => button.textContent === 'Created')?.click();
    });
    expect(names(table)).toEqual(['Team 2', 'Équipe', 'Team 10']);
});

test('a search ignores accents, and says so when nothing matches', async () => {
    expect(names(await renderTable('equipe'))).toEqual(['Équipe']);
    await unmount();
    expect((await renderTable('nobody')).textContent).toContain('No teams match your search.');
});

test('the arrow keys open the next team', async () => {
    const onRowClick = mock((_teamId: string) => {});
    const table = await renderTable('', onRowClick);
    await pressListKey(table, 'ArrowDown');
    expect(onRowClick.mock.calls).toEqual([[teams[1].id]]);
});

test('the cursor stays on its team when the list is sorted anew', async () => {
    const onRowClick = mock((_teamId: string) => {});
    const table = await renderTable('', onRowClick);
    await pressListKey(table, 'ArrowDown');
    await act(async () => {
        [...table.querySelectorAll('button')].find((button) => button.textContent === 'Created')?.click();
    });
    await pressListKey(table, 'ArrowDown');
    expect(onRowClick.mock.calls).toEqual([[teams[1].id], [teams[0].id]]);
});
