// A provider's detail shows its issuer and the redirect address to register. While its domain is unverified it shows the
// TXT record and the guests on the domain. Check record checks at once with no guests; with guests it asks first, by
// name, and sends exactly the guests that question showed, even if the list changed under it. Once DNS passed with
// guests left it shows only those. A verified domain points to Users. Delete says what removing the provider does, then closes the detail.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import type { SsoDnsStep, SsoProvider } from '@workspace/lib/types/sso';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const PROVIDER: SsoProvider = {
    providerId: 'sso-1',
    issuer: 'https://login.acme.com/',
    domain: 'acme.com',
    redirectUrl: 'https://eigen.test/eigen/auth/sso/callback',
    domainVerified: false,
};
const guest = (id: string, name: string): AdminUserRow => ({
    id,
    name,
    email: `${name.toLowerCase()}@acme.com`,
    promotionNeedsPassword: false,
    role: null,
    createdAt: new Date('2026-10-01'),
    lastActiveAt: null,
    teams: [],
});
const RECORD = { name: '_eigen-sso-1.acme.com', value: 'tok3n' };

// The step the page reads, which a test changes between renders, and the check's spy, which may fail.
let step: SsoDnsStep | undefined = { record: RECORD, guests: [] };
const check = mock(async (_guestIds: readonly string[]) => {});
const removeProvider = mock(async (_providerId: string) => {});
const closeDetail = mock(() => {});
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realSettings = { ...(await import('@workspace/lib/settings')) };
mock.module('@workspace/lib/settings', () => ({
    ...realSettings,
    useSsoDnsStep: () => ({ data: step }),
    useCheckSsoDnsRecord: () => ({ mutate: check, mutateAsync: check, isPending: false }),
    useRemoveSsoProvider: () => ({ mutateAsync: removeProvider, isPending: false }),
}));
afterAll(() => {
    mock.module('@workspace/lib/settings', () => realSettings);
});

const { act, createElement, useState } = await import('react');
const { SsoProviderDetail, SsoProviderDetailToolbar } = await import('../../../components/admin/sso-provider-detail');

let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    step = { record: RECORD, guests: [] };
    check.mockClear();
    removeProvider.mockClear();
    closeDetail.mockClear();
});

async function renderDetail(provider: SsoProvider = PROVIDER) {
    let container: HTMLElement;
    ({ container, unmount } = await renderInDocument(
        createElement(SsoProviderDetail, { provider, onRemoved: closeDetail }),
    ));
    return container;
}

const values = (scope: ParentNode) => [...scope.querySelectorAll('input')].map((input) => input.value);
const button = (scope: ParentNode, label: string) =>
    [...scope.querySelectorAll('button')].find((b) => b.textContent === label);
const confirmation = () => document.querySelector('[role="dialog"]');
const click = (element: Element | null | undefined) =>
    act(async () => {
        if (!element) throw new Error('nothing to click');
        element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

test('an unverified provider shows its addresses and the TXT record, and checks with no guests', async () => {
    const detail = await renderDetail();
    expect(values(detail)).toEqual([PROVIDER.issuer, PROVIDER.redirectUrl, RECORD.name, RECORD.value]);
    await click(button(detail, 'Check record'));
    expect(confirmation()).toBeNull();
    expect(check.mock.calls.map(([ids]) => ids)).toEqual([[]]);
});

test('guests on the domain are asked about by name first, and the check sends exactly them', async () => {
    step = { record: RECORD, guests: [guest('g1', 'Bea'), guest('g2', 'Cy')] };
    const detail = await renderDetail();
    expect(detail.textContent).toContain('bea@acme.com');
    expect(detail.textContent).toContain('cy@acme.com');
    await click(button(detail, 'Check record'));
    expect(check).not.toHaveBeenCalled();
    expect(confirmation()?.textContent).toContain('Check the record and delete these 2 guests, Bea and Cy?');
    await click(button(confirmation() ?? document, 'Delete'));
    expect(check.mock.calls.map(([ids]) => ids)).toEqual([['g1', 'g2']]);
});

test('a guest list that changes while the question is open sends only the guests it showed', async () => {
    step = { record: RECORD, guests: [guest('g1', 'Bea')] };
    const { container, unmount: stop } = await renderInDocument(createElement(Reread));
    unmount = stop;
    await click(button(container, 'Check record'));
    await act(async () => reread({ record: RECORD, guests: [guest('g1', 'Bea'), guest('g3', 'Dan')] }));
    expect(container.textContent).toContain('dan@acme.com');
    expect(confirmation()?.textContent).toContain('Check the record and delete this guest, Bea?');
    await click(button(confirmation() ?? document, 'Delete'));
    expect(check.mock.calls.map(([ids]) => ids)).toEqual([['g1']]);
});

test('with DNS passed and guests left, only the guests and Check record show', async () => {
    step = { record: null, guests: [guest('g1', 'Bea')] };
    const detail = await renderDetail();
    expect(values(detail)).toEqual([PROVIDER.issuer, PROVIDER.redirectUrl]);
    expect(detail.textContent).toContain('bea@acme.com');
    await click(button(detail, 'Check record'));
    await click(button(confirmation() ?? document, 'Delete'));
    expect(check.mock.calls.map(([ids]) => ids)).toEqual([['g1']]);
});

test('a verified domain says so and points to Users, with no record and no check', async () => {
    step = undefined;
    const detail = await renderDetail({ ...PROVIDER, domainVerified: true });
    expect(detail.textContent).toContain('Domain verified');
    expect(detail.textContent).toContain('Users');
    expect(values(detail)).toEqual([PROVIDER.issuer, PROVIDER.redirectUrl]);
    expect(button(detail, 'Check record')).toBeUndefined();
});

test('Delete says what removing the provider does, removes it and closes the detail', async () => {
    const detail = await renderDetail();
    await click(button(detail, 'Delete provider'));
    const question = document.querySelector('[role="dialog"]');
    for (const claim of [
        'signed out',
        'SSO logins are deleted',
        'existing members need an admin to allow them again',
        'App passwords keep working',
        'stays a member domain',
        'new TXT record',
        'no password until an admin sets one',
    ]) {
        expect(question?.textContent).toContain(claim);
    }
    await click(question && button(question, 'Delete'));
    expect(removeProvider.mock.calls).toEqual([['sso-1']]);
    expect(closeDetail).toHaveBeenCalledTimes(1);
});

test('the toolbar opens Change client secret', async () => {
    const { container, unmount: stop } = await renderInDocument(
        createElement(SsoProviderDetailToolbar, { provider: PROVIDER }),
    );
    unmount = stop;
    await click(container.querySelector('button[aria-label="Change client secret"]'));
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe('Change client secret');
});

// The detail under a parent whose state stands in for a refetched step, so a test can hand it a new guest list.
let reread = (_next: SsoDnsStep) => {};
function Reread() {
    const [current, setCurrent] = useState(step);
    reread = setCurrent;
    step = current;
    return createElement(SsoProviderDetail, { provider: PROVIDER, onRemoved: closeDetail });
}
