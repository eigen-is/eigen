// A sidebar row is a link to a route, a link to a URL or a button. On the condensed rail only its icon shows, and a
// screen reader still reads what the icon says, such as a team's name, and then the label.
import { expect, test } from 'bun:test';
import { installHappyDom } from '../../../happy-dom';
import { renderInDocument } from '../../../render-in-document';

installHappyDom();

const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { SidebarItem } = await import('../../../../components/layout/sidebar/sidebar-item');

// Each of these takes the place of the words inside it, or hides them.
const SILENCERS = '[aria-label], [aria-labelledby], [aria-hidden="true"]';

test('a condensed row is read by its icon and its hidden label', async () => {
    const row = { icon: <img alt="Design team" />, label: 'Recent files', condensed: true };
    const Rows = () => (
        <>
            <SidebarItem {...row} to="/recent" />
            <SidebarItem {...row} href="https://eigen.is/" />
            <SidebarItem {...row} onClick={() => {}} />
        </>
    );
    const router = createRouter({
        routeTree: createRootRoute({ component: Rows }),
        history: createMemoryHistory(),
    });
    await router.load();
    const { container } = await renderInDocument(<RouterProvider router={router} />);

    const read = [...container.querySelectorAll('a, button')].map((element) => ({
        icon: element.querySelector('img')?.alt,
        label: element.querySelector('.sr-only')?.textContent,
        silenced: element.matches(SILENCERS) || element.querySelector(SILENCERS) !== null,
    }));
    const expected = { icon: 'Design team', label: 'Recent files', silenced: false };
    expect(read).toEqual([expected, expected, expected]);
});
