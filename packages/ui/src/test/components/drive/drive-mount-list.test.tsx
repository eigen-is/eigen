// The drives a Drive browser offers look the same in the column of a desktop and the select of a phone: the viewer's own
// by its house, and each team's by the team's picture. The closed select shows the drive it is on the same way.
import { afterAll, expect, mock, test } from 'bun:test';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { installHappyDom } from '../../happy-dom';
import { option, pressTrigger, selectTrigger } from '../../pointer-press';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const TEAM = 'd'.repeat(32);
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => ({ user: { id: 'me' } }) }));
const realHome = { ...(await import('@workspace/lib/home')) };
mock.module('@workspace/lib/home', () => ({
    ...realHome,
    useMyTeams: () => ({
        data: [{ id: TEAM, name: 'Design', mounts: [{ id: 'design-drive', name: 'Design files' }] }],
    }),
}));
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePerson: () => ({ displayName: 'Design', avatarSrc: 'data:,' }),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/home', () => realHome);
    mock.module('@workspace/lib/public', () => realPublic);
});

const { act, createElement } = await import('react');
const { DriveMountList, DriveMountSelect } = await import('../../../components/drive/drive-mount-list');

const onMountSelect = mock((_ownerId: string, _mountId: string) => {});
const team = { activeOwnerId: teamOwnerId(TEAM), activeMountId: 'design-drive', onMountSelect };
const mine = { activeOwnerId: 'me', activeMountId: 'default', onMountSelect };
const looks = (element: Element | undefined) => ({
    house: element?.querySelector('.lucide-house') !== null,
    picture: element?.querySelector('[data-slot="avatar"]') !== null,
});
const HOUSE = { house: true, picture: false };
const PICTURE = { house: false, picture: true };

test('the column shows the own drive by its house and a team drive by the picture of the team', async () => {
    const { container } = await renderInDocument(createElement(DriveMountList, mine));
    const rows = [...container.querySelectorAll('button')];
    expect(rows.map((row) => [row.textContent, looks(row)])).toEqual([
        ['Drive', HOUSE],
        ['Design files', PICTURE],
    ]);
});

test('the select of a phone shows the same, closed and open, and a pick hands on the drive', async () => {
    const closed = await renderInDocument(createElement(DriveMountSelect, team));
    expect(looks(selectTrigger('Drive'))).toEqual(PICTURE);
    await closed.unmount();
    await renderInDocument(createElement(DriveMountSelect, mine));
    expect(looks(selectTrigger('Drive'))).toEqual(HOUSE);
    await pressTrigger(selectTrigger('Drive'));
    expect([looks(option('Drive')), looks(option('Design files'))]).toEqual([HOUSE, PICTURE]);
    await act(async () => option('Design files').click());
    expect(onMountSelect.mock.calls).toEqual([[teamOwnerId(TEAM), 'design-drive']]);
});
