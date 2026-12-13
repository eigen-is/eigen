// A scroll belongs to its page. A path change opens the new page's box at its top, though the page before it was built
// from the same shell and scrolled down, and back puts the old page where it stood. A change of only the search, which
// a detail column's ?panel= or ?chat= is, leaves every scroll box alone.
import { expect, test } from 'bun:test';
import { installHappyDom } from '../happy-dom';
import { renderInDocument } from '../render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const router = await import('@tanstack/react-router');
const { SettingsPage } = await import('../../components/layout/app/settings-page');
const { PAGE_SCROLL_ID } = await import('../../components/layout/app/column-layout');
const { createEigenAppRouter } = await import('../../lib/eigenAppRouter');

const root = router.createRootRoute({ component: router.Outlet });
const settingsRoute = (path: string) =>
    router.createRoute({
        getParentRoute: () => root,
        path,
        validateSearch: (search: Record<string, unknown>): { tab?: string } =>
            typeof search.tab === 'string' ? { tab: search.tab } : {},
        component: () => createElement(SettingsPage, { title: path, children: 'Sections' }),
    });

const pageBox = () => {
    const box = document.querySelector(`[data-scroll-restoration-id="${PAGE_SCROLL_ID}"]`);
    if (!(box instanceof HTMLElement)) throw new Error('no page box');
    return box;
};

function scrollPage(top: number) {
    const box = pageBox();
    box.scrollTop = top;
    box.dispatchEvent(new Event('scroll'));
}

test('scroll is restored on a path change and left alone on a search change', () => {
    const docs = createEigenAppRouter({ routeTree: router.createRootRoute(), basepath: '/docs' });
    const { scrollRestoration } = docs.options;
    if (typeof scrollRestoration !== 'function') throw new Error('scrollRestoration is not a function');
    const at = (pathname: string, search = '') =>
        scrollRestoration({
            location: docs.parseLocation({
                pathname,
                search,
                hash: '',
                href: pathname + search,
                state: { __TSR_index: 0 },
            }),
        });
    expect(at('/docs/doc/a')).toBe(true);
    expect(at('/docs/doc/a', '?panel=comments')).toBe(false);
    expect(at('/docs/doc/a', '?panel=comments&chat=c')).toBe(false);
    expect(at('/docs')).toBe(true);
    expect(at('/docs/doc/a')).toBe(true);
});

test('a path change opens the page at its top, back restores it, a search change keeps it', async () => {
    window.history.replaceState(null, '', '/settings');
    const app = createEigenAppRouter({
        routeTree: root.addChildren([settingsRoute('/settings'), settingsRoute('/onboarding')]),
        basepath: '/',
    });
    await app.load();
    await renderInDocument(createElement(router.RouterProvider, { router: app }));

    scrollPage(300);
    await act(async () => app.navigate({ to: '/onboarding' }));
    expect(app.state.location.pathname).toBe('/onboarding');
    expect(pageBox().scrollTop).toBe(0);

    await act(async () => {
        app.history.back();
        await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(app.state.location.pathname).toBe('/settings');
    expect(pageBox().scrollTop).toBe(300);

    scrollPage(200);
    await act(async () => app.navigate({ to: '/settings', search: { tab: 'mail' } }));
    expect(app.state.location.search).toEqual({ tab: 'mail' });
    expect(pageBox().scrollTop).toBe(200);
});
