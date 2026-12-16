// A team's Email aliases section lists its email aliases, each with a remove button named after it that asks
// first. It says where their mail goes, and for a team mailbox where answers come from. Add stops at the cap and the
// section says why. There is no section while the team has no address or this server hosts no mail.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { TEAM_ALIASES_MAX } from '@workspace/lib/constants/settings';
import type { TeamSettingsRead } from '@workspace/lib/types/settings';
import { field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const COPIES: TeamSettingsRead = {
    address: 'sales@test.eigen.is',
    mailbox: false,
    internalOnly: false,
    aliases: ['contact@test.eigen.is', 'press@test.eigen.is'],
    noMemberMailbox: false,
};
let settings = COPIES;
let mailEnabled = true;
const remove = mock(async (_address: string) => {});
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realPublic = { ...(await import('@workspace/lib/public')) };
const realTeam = { ...(await import('@workspace/lib/team')) };
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePublicConfig: () => ({ data: { mailEnabled, mailDomain: 'test.eigen.is' } }),
}));
mock.module('@workspace/lib/team', () => ({
    ...realTeam,
    useTeamSettings: () => ({ data: settings }),
    useRemoveTeamAlias: () => ({ mutateAsync: remove }),
}));
afterAll(() => {
    mock.module('@workspace/lib/public', () => realPublic);
    mock.module('@workspace/lib/team', () => realTeam);
});

const { act, createElement } = await import('react');
const { TeamAliasesSection } = await import('../../../components/admin/team-aliases-section');

let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    remove.mockClear();
    settings = COPIES;
    mailEnabled = true;
});

async function render(): Promise<HTMLElement> {
    let container: HTMLElement;
    ({ container, unmount } = await renderInDocument(createElement(TeamAliasesSection, { teamId: 't1' })));
    return container;
}

const button = (root: Element | null, text: string) =>
    [...(root?.querySelectorAll('button') ?? [])].find((b) => b.textContent === text);

test('counts and lists the addresses, and says where their mail goes', async () => {
    const section = await render();
    expect(section.textContent).toContain('Email aliases (2)');
    expect(section.textContent).toContain('Mail sent to an alias arrives just like mail sent to sales@test.eigen.is.');
    expect(section.textContent).not.toContain('Replies');
    for (const alias of COPIES.aliases) expect(section.textContent).toContain(alias);
});

test('of a team mailbox says that replies come from the main address', async () => {
    settings = { ...COPIES, mailbox: true };
    expect((await render()).textContent).toContain('Replies still come from that address.');
});

test('with none says so, and Add opens the dialog', async () => {
    settings = { ...COPIES, aliases: [] };
    const section = await render();
    expect(section.textContent).toContain('No email aliases yet.');
    await act(async () => button(section, 'Add')?.click());
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe('Add email alias');
});

test("Add refuses the team's main address and its aliases under the field", async () => {
    const section = await render();
    await act(async () => button(section, 'Add')?.click());
    const dialog = document.querySelector('[role="dialog"]');
    for (const held of ['sales', 'press']) {
        await type('Address', held);
        await act(async () => button(dialog, 'Add')?.click());
        expect(field('Address').getAttribute('aria-invalid')).toBe('true');
        expect(dialog?.textContent).toContain('The team already has this address');
    }
});

test(`Add stops at ${TEAM_ALIASES_MAX}, and the section says why`, async () => {
    settings = { ...COPIES, aliases: Array.from({ length: TEAM_ALIASES_MAX }, (_, i) => `desk${i}@test.eigen.is`) };
    const section = await render();
    expect(button(section, 'Add')?.disabled).toBe(true);
    expect(section.textContent).toContain(`A team can have up to ${TEAM_ALIASES_MAX} aliases.`);
});

test('the remove button is named after the address and asks first', async () => {
    const section = await render();
    await act(async () =>
        section.querySelector<HTMLElement>('button[aria-label="Remove press@test.eigen.is"]')?.click(),
    );
    const question = document.querySelector('[role="dialog"]');
    expect(question?.textContent).toContain('Remove press@test.eigen.is?');
    expect(remove).not.toHaveBeenCalled();
    await act(async () => button(question, 'Remove')?.click());
    expect(remove.mock.calls).toEqual([['press@test.eigen.is']]);
});

test.each([
    ['the team has no address', { ...COPIES, address: null, aliases: [] }, true],
    ['this server hosts no mail', COPIES, false],
])('is not there while %s', async (_, read, enabled) => {
    settings = read;
    mailEnabled = enabled;
    expect((await render()).textContent).toBe('');
});
