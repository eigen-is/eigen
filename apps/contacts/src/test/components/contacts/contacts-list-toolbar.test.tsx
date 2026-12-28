// Every button in the toolbar above the contact list has a name, for a screen reader and on hover. The sort button
// and the ⋮ menu show only an icon, so the name is all that says what they do. With its name, the sort button still
// opens the menu.
import { afterAll, expect, mock, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const session = { user: { id: 'u1', email: 'me@test.eigen.is', name: 'Me' } };
// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session }));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { act, createElement } = await import('react');
const { ContactsListToolbar } = await import('../../../components/contacts/contacts-list');

async function toolbarButtons(): Promise<HTMLButtonElement[]> {
    const { container } = await renderInDocument(
        createElement(ContactsListToolbar, {
            searchQuery: '',
            onSearchChange: () => {},
            onSortChange: () => {},
            onImportClick: () => {},
        }),
    );
    return [...container.querySelectorAll('button')];
}

test('every button in the toolbar has a name, also on hover', async () => {
    const buttons = await toolbarButtons();
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(['Sort', 'More actions']);
    expect(buttons.map((button) => button.getAttribute('title'))).toEqual(['Sort', 'More actions']);
});

test('the named sort button still opens its menu', async () => {
    const [sort] = await toolbarButtons();
    await act(async () => {
        sort?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    const items = [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent);
    expect(items).toEqual(['First name', 'Last name']);
});
