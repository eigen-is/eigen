// The Admin sidebar groups its pages under People, Security and Server. Every admin sees Users, Teams and Guests under
// People and the Security log under Security; the owner also sees the waitlist while it is on, Single sign-on and Guest
// access after the Security log, and the Server section with Settings, Backups, Appearance, Landing page and Onboarding, which an
// admin who is not the owner doesn't see at all.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

// An item is a router link that needs the app's layout, so each renders as its label and its target.
const realSidebar = { ...(await import('@workspace/ui/components/layout/sidebar')) };
const { createElement } = await import('react');
mock.module('@workspace/ui/components/layout/sidebar', () => ({
    ...realSidebar,
    SidebarItem: ({ label, to }: { label: string; to: string }) => createElement('a', { 'data-to': to }, label),
}));
afterAll(() => {
    mock.module('@workspace/ui/components/layout/sidebar', () => realSidebar);
});

const { AdminSidebar } = await import('../../../components/admin/admin-sidebar');

let unmount = async () => {};
afterEach(() => unmount());

// Each section header, then the labels of its items.
async function sections(props: { isOwner?: boolean; waitlistEnabled?: boolean; condensed?: boolean }) {
    let container: HTMLElement;
    ({ container, unmount } = await renderInDocument(createElement(AdminSidebar, props)));
    return [...container.querySelectorAll('h3, a')].map((node) => node.textContent);
}

test('an admin who is not the owner sees People and Security, with no owner page and no Server section', async () => {
    expect(await sections({ waitlistEnabled: true })).toEqual([
        'People',
        'Users',
        'Teams',
        'Guests',
        'Security',
        'Security log',
    ]);
});

test('the owner sees every section, Waitlist after Guests while it is on', async () => {
    expect(await sections({ isOwner: true, waitlistEnabled: true })).toEqual([
        'People',
        'Users',
        'Teams',
        'Guests',
        'Waitlist',
        'Security',
        'Security log',
        'Single sign-on',
        'Guest access',
        'Server',
        'Settings',
        'Backups',
        'Appearance',
        'Landing page',
        'Onboarding',
    ]);
});

test('with the waitlist off the owner has no Waitlist', async () => {
    expect(await sections({ isOwner: true })).not.toContain('Waitlist');
});

test('the condensed rail draws no section headers', async () => {
    const shown = await sections({ isOwner: true, condensed: true });
    expect(shown).not.toContain('People');
    expect(shown[0]).toBe('Users');
});
