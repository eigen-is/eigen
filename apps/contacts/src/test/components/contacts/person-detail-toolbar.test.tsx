// The toolbar above a person's detail keeps Edit a single stop for Tab: a button, not a link around a button. A click on
// Edit opens the edit page of that contact, and a team member's card, which has no Edit, shows no Edit button.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { emptyContact } from '@workspace/lib/constants/contact';
import type { Contact } from '@workspace/lib/types/contact';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ user: { id: 'u1', email: 'me@test.eigen.is', name: 'Me' } }),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { act, createElement } = await import('react');
const router = await import('@tanstack/react-router');
const { PersonDetailToolbar } = await import('../../../components/contacts/person-detail-toolbar');

const ada: Contact = { ...emptyContact, id: 'c1', etag: 'v1', firstName: 'Ada', lastName: 'Lovelace' };
let unmount = async () => {};
afterEach(async () => {
    await unmount();
});

async function renderToolbar(contact: Contact, editable: boolean) {
    const toolbar = () =>
        createElement(PersonDetailToolbar, {
            contact,
            editSearch: editable ? { filterType: 'book', filterId: 'all', contactId: contact.id } : undefined,
            onDeleteClick: () => {},
        });
    const root = router.createRootRoute({ component: toolbar });
    const editRoute = router.createRoute({
        getParentRoute: () => root,
        path: '/edit/$filterType/$filterId',
        component: () => null,
    });
    const memory = router.createRouter({
        routeTree: root.addChildren([editRoute]),
        history: router.createMemoryHistory({ initialEntries: ['/'] }),
    });
    await memory.load();
    ({ unmount } = await renderInDocument(createElement(router.RouterProvider, { router: memory })));
    return memory;
}

const editButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="Edit"]');

test('Edit is a button, never a button inside a link, so Tab stops once', async () => {
    await renderToolbar(ada, true);
    expect(document.querySelectorAll('a button').length).toBe(0);
    expect(editButton()).not.toBeNull();
});

test('a click on Edit opens the edit page of that contact', async () => {
    const memory = await renderToolbar(ada, true);
    await act(async () => {
        editButton()?.click();
    });
    expect(memory.state.location.pathname).toBe('/edit/book/all');
    expect(memory.state.location.search).toEqual({ contactId: 'c1' });
});

test("a team member's card has no Edit button", async () => {
    await renderToolbar({ ...ada, eigenId: 'u2' }, false);
    expect(editButton()).toBeNull();
});
