// The providers list names each provider by its domain with whether that domain is verified, opens one on a click, and
// says so when there are none. The + in its toolbar opens Add sign-in provider.
import { afterEach, expect, mock, test } from 'bun:test';
import type { SsoProvider } from '@workspace/lib/types/sso';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { SsoProvidersTable, SsoProvidersToolbar } = await import('../../../components/admin/sso-providers-table');

let unmount = async () => {};
afterEach(() => unmount());

const provider = (providerId: string, domain: string, domainVerified: boolean): SsoProvider => ({
    providerId,
    issuer: `https://login.${domain}/`,
    domain,
    redirectUrl: 'https://eigen.test/eigen/auth/sso/callback',
    domainVerified,
});

async function render(element: Parameters<typeof renderInDocument>[0]) {
    let container: HTMLElement;
    ({ container, unmount } = await renderInDocument(element));
    return container;
}

test('each provider shows its domain and whether it is verified, and a click opens it', async () => {
    const onRowClick = mock((_providerId: string) => {});
    const list = await render(
        createElement(SsoProvidersTable, {
            providers: [provider('sso-1', 'acme.com', true), provider('sso-2', 'acme.org', false)],
            onRowClick,
        }),
    );
    const rows = [...list.querySelectorAll('button')].map((row) => row.textContent);
    expect(rows).toEqual(['acme.comVerified', 'acme.orgNot verified']);
    await act(async () => list.querySelectorAll('button')[1]?.click());
    expect(onRowClick.mock.calls).toEqual([['sso-2']]);
});

test('with no providers the list says so', async () => {
    const list = await render(createElement(SsoProvidersTable, { providers: [], onRowClick: () => {} }));
    expect(list.textContent).toContain('No sign-in providers yet');
});

test('the + opens Add sign-in provider', async () => {
    const toolbar = await render(createElement(SsoProvidersToolbar, { onAdded: () => {} }));
    await act(async () =>
        toolbar.querySelector<HTMLButtonElement>('button[aria-label="Add sign-in provider"]')?.click(),
    );
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe('Add sign-in provider');
});
