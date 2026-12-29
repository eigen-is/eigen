// The Download your mail section: a row for each mailbox the user reads in Mail, their own and each team's, named and
// addressed as Mail names them, whose button downloads that mailbox by its address. Rows wait for the team mailboxes, and those that
// failed to load can be asked for again.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

type Account = { ownerId: string; name: string; address: string };
const OWN: Account = { ownerId: 'alice', name: 'Alice', address: 'alice@example.com' };
const SUPPORT: Account = { ownerId: 'team_support', name: 'Support', address: 'support@example.com' };
const SALES: Account = { ownerId: 'team_sales', name: 'Sales', address: 'sales@example.com' };

let accounts: { accounts: Account[]; isPending: boolean; error: Error | null } = {
    accounts: [OWN],
    isPending: false,
    error: null,
};
const refetch = mock(() => {});
const submitDownload = mock((_url: string, _what: string) => {});
afterEach(() => {
    accounts = { accounts: [OWN], isPending: false, error: null };
    refetch.mockClear();
    submitDownload.mockClear();
});

// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realMail = { ...(await import('@workspace/lib/mail')) };
mock.module('@workspace/lib/mail', () => ({
    ...realMail,
    useMailAccounts: () => ({ ...accounts, refetch }),
}));
const realDownload = { ...(await import('@workspace/lib/download')) };
mock.module('@workspace/lib/download', () => ({ ...realDownload, submitDownload }));
afterAll(() => {
    mock.module('@workspace/lib/mail', () => realMail);
    mock.module('@workspace/lib/download', () => realDownload);
});

const { act, createElement } = await import('react');
const { MailExportSection } = await import('../../../components/space/mail-export-section');

let unmount = async () => {};
afterEach(() => unmount());

async function renderSection(): Promise<HTMLElement> {
    let container: HTMLElement;
    ({ container, unmount } = await renderInDocument(createElement(MailExportSection)));
    return container;
}

// Each row's name and address, as the row reads.
const rowsOf = (section: HTMLElement) =>
    [...section.querySelectorAll('[role="group"]')].map((row) => [
        row.querySelector('[data-slot="field-label"]')?.textContent,
        row.querySelector('[data-slot="field-description"]')?.textContent,
    ]);
const downloads = (section: HTMLElement) =>
    [...section.querySelectorAll('button')].filter((button) => button.textContent === 'Download');

test.each([
    ['their own mailbox', [OWN]],
    ['their own mailbox and two teams', [OWN, SUPPORT, SALES]],
    ["only a team's mailbox", [SUPPORT]],
])('a person with %s gets a row for each', async (_, list) => {
    accounts = { ...accounts, accounts: list };
    const section = await renderSection();
    expect(section.querySelector('h3')?.textContent).toBe('Download your mail');
    expect(rowsOf(section)).toEqual(list.map(({ name, address }) => [name, address]));
    expect(downloads(section)).toHaveLength(list.length);
});

test('while the team mailboxes load, the section shows the loader and no rows', async () => {
    accounts = { accounts: [OWN], isPending: true, error: null };
    const section = await renderSection();
    expect(section.querySelector('[aria-label="Loading"]')).not.toBeNull();
    expect(downloads(section)).toHaveLength(0);
});

test("a row's Download downloads that row's mailbox", async () => {
    accounts = { ...accounts, accounts: [OWN, SUPPORT] };
    const section = await renderSection();
    await act(async () => downloads(section)[1]?.click());
    expect(submitDownload.mock.calls).toEqual([
        [expect.stringMatching(/\/mail\/team_support\/export$/), '"support@example.com"'],
    ]);
});

test('team mailboxes that failed to load are asked for again', async () => {
    accounts = { accounts: [OWN], isPending: false, error: new Error('Network error') };
    const section = await renderSection();
    expect(section.textContent).toContain('Could not load your team mailboxes. Network error');
    const again = [...section.querySelectorAll('button')].find((button) => button.textContent === 'Try again');
    await act(async () => again?.click());
    expect(refetch).toHaveBeenCalledTimes(1);
});
