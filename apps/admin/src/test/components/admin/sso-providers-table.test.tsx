// The providers list names each provider by its domain, its issuer's host and whether the domain is verified, opens one
// on a click, sorts by domain until a header is clicked, searches domain and issuer, and says so when nothing shows.
// The + in its toolbar opens Add sign-in provider.
import { afterEach, expect, mock, test } from 'bun:test';
import type { SsoProvider } from '@workspace/lib/types/sso';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const { act, createElement, useState } = await import('react');
const { SsoProvidersTable, SsoProvidersToolbar } = await import('../../../components/admin/sso-providers-table');

let unmount = async () => {};
afterEach(() => unmount());

const provider = (providerId: string, domain: string, domainVerified: boolean, issuer = `https://login.${domain}/`) =>
    ({
        providerId,
        issuer,
        domain,
        redirectUrl: 'https://eigen.test/eigen/auth/sso/callback',
        domainVerified,
    }) satisfies SsoProvider;

const acmeOrg = provider('sso-2', 'acme.org', false);
const acmeCom = provider('sso-1', 'acme.com', true);
const zeta = provider('sso-3', 'zeta.test', true, 'https://auth.acme.test/realms/zeta/');

async function render(element: Parameters<typeof renderInDocument>[0]) {
    let container: HTMLElement;
    ({ container, unmount } = await renderInDocument(element));
    return container;
}

async function renderTable(searchQuery = '', onRowClick = (_providerId: string) => {}) {
    return render(
        createElement(SsoProvidersTable, {
            providers: [acmeOrg, zeta, acmeCom],
            searchQuery,
            onRowClick,
            onAdd: () => {},
        }),
    );
}

// Each row's domain, in the order the list shows them.
const domains = (container: HTMLElement) =>
    [...container.querySelectorAll('button.eigen-list-item .truncate.font-medium')].map((cell) => cell.textContent);
const sortBy = (container: HTMLElement, label: string) =>
    act(async () => {
        [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)?.click();
    });

test('each provider shows its domain, its issuer host and whether it is verified, and a click opens it', async () => {
    const onRowClick = mock((_providerId: string) => {});
    const list = await renderTable('', onRowClick);
    const rows = [...list.querySelectorAll('button.eigen-list-item')].map((row) => row.textContent);
    expect(rows).toEqual([
        'acme.comlogin.acme.comVerified',
        'acme.orglogin.acme.orgNot verified',
        'zeta.testauth.acme.testVerified',
    ]);
    await act(async () => list.querySelectorAll<HTMLButtonElement>('button.eigen-list-item')[1]?.click());
    expect(onRowClick.mock.calls).toEqual([['sso-2']]);
});

test('the list sorts by domain until a header is clicked, and a second click flips it', async () => {
    const table = await renderTable();
    expect(domains(table)).toEqual(['acme.com', 'acme.org', 'zeta.test']);
    await sortBy(table, 'Domain');
    expect(domains(table)).toEqual(['zeta.test', 'acme.org', 'acme.com']);
});

test('Issuer sorts A to Z by host, and Status puts the unverified first', async () => {
    const table = await renderTable();
    await sortBy(table, 'Issuer');
    expect(domains(table)).toEqual(['zeta.test', 'acme.com', 'acme.org']);
    await sortBy(table, 'Status');
    expect(domains(table)[0]).toBe('acme.org');
});

test('the arrow keys open the next provider', async () => {
    const onRowClick = mock((_providerId: string) => {});
    const table = await renderTable('', onRowClick);
    await act(async () => {
        table
            .querySelector('[tabindex="0"]')
            ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    });
    expect(onRowClick.mock.calls).toEqual([['sso-1']]);
});

test('a search matches a domain or an issuer host, in any case', async () => {
    expect(domains(await renderTable('ACME.ORG'))).toEqual(['acme.org']);
    await unmount();
    expect(domains(await renderTable('auth.acme'))).toEqual(['zeta.test']);
});

// The toolbar and the list sharing one Add dialog, as the page wires them.
function Page() {
    const [addOpen, setAddOpen] = useState(false);
    return createElement(
        'div',
        null,
        createElement(SsoProvidersToolbar, {
            searchQuery: '',
            onSearchChange: () => {},
            addOpen,
            onAddOpenChange: setAddOpen,
            onAdded: () => {},
        }),
        createElement(SsoProvidersTable, {
            providers: [],
            searchQuery: '',
            onRowClick: () => {},
            onAdd: () => setAddOpen(true),
        }),
    );
}

const dialogTitle = () => document.querySelector('[role="dialog"] h2')?.textContent;

test('with no providers the list says what one is, and its button opens Add sign-in provider', async () => {
    const page = await render(createElement(Page));
    expect(page.textContent).toContain('No sign-in providers yet');
    expect(page.textContent).toContain('such as authentik, Keycloak or Okta.');
    await act(async () =>
        [...page.querySelectorAll('button')].find((b) => b.textContent === 'Add sign-in provider')?.click(),
    );
    expect(dialogTitle()).toBe('Add sign-in provider');
});

test('a search with no match says so', async () => {
    expect((await renderTable('nothing')).textContent).toContain('No sign-in providers match your search');
});

test('the + opens Add sign-in provider', async () => {
    const page = await render(createElement(Page));
    await act(async () => page.querySelector<HTMLButtonElement>('button[aria-label="Add sign-in provider"]')?.click());
    expect(dialogTitle()).toBe('Add sign-in provider');
});
