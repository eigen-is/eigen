// A sidebar row is a link to a route, a link to a URL or a button. Each is named by its label, and by what its icon
// says, also on the condensed rail, where only the icon shows.
import { afterEach, expect, test } from 'bun:test';
import { present } from '@workspace/lib/test/present';
import { installHappyDom } from '../../../happy-dom';
import { renderInDocument } from '../../../render-in-document';

installHappyDom();

const { createElement } = await import('react');
const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { SidebarItem } = await import('../../../../components/layout/sidebar/sidebar-item');

let unmount = async () => {};
afterEach(() => unmount());

const TEAM_PICTURE = createElement('img', { alt: 'Design team' });

const FORMS = [
    ['route link', { to: '/recent' }],
    ['URL link', { href: 'https://eigen.is/' }],
    ['button', { onClick: () => {} }],
] as const;

async function render(form: (typeof FORMS)[number][1], condensed: boolean) {
    const item = createElement(SidebarItem, { icon: TEAM_PICTURE, label: 'Recent files', condensed, ...form });
    const router = createRouter({
        routeTree: createRootRoute({ component: () => item }),
        history: createMemoryHistory(),
    });
    await router.load();
    ({ unmount } = await renderInDocument(createElement(RouterProvider, { router })));
    return present(document.querySelector('a, button'), 'the row');
}

test.each(FORMS)('a condensed %s hides its label and is still read by its icon and label', async (_name, form) => {
    const row = await render(form, true);
    expect(row.getAttribute('aria-label')).toBeNull();
    expect(row.querySelector('img')?.alt).toBe('Design team');
    expect(row.querySelector('.sr-only')?.textContent).toBe('Recent files');
});

test.each(FORMS)('a wide %s shows its label', async (_name, form) => {
    const row = await render(form, false);
    expect(row.textContent).toBe('Recent files');
    expect(row.querySelector('.sr-only')).toBeNull();
});
