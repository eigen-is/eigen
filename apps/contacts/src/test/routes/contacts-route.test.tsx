// The contacts page lists the book, or a label's cards alone, sorted by first or last name but always named by the
// full name, and a label that is gone goes back to the book. A contact URL opens that contact beside the list; one
// whose contact is gone, deleted or never there, says so in the detail, as Admin's users and teams do, but not while
// the book loads or after it failed, when a loader or the reason takes the page. The detail's
// Delete confirms first and names the card. Your own card, the one linked to your account, offers no Delete at all, but
// a copy that only carries your address does. A delete of several cards counts them in its title, is one request and
// leaves the open one open, a selection that holds your own card deletes the others and its confirm says your own card
// stays, and a label toggled on several cards is one request too.
// Opening a contact doesn't sort the book again. A team member's row has a menu to reach them, and your own has none.
// Several members are selected and reached at once, as several contacts are, and never you.
// The sidebar warns when the storage that mail, contacts and calendar share is nearly full.

import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { present } from '@workspace/lib/test/present';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { Contact } from '@workspace/lib/types/contact';
import type { HomeSizeResponse } from '@workspace/lib/types/settings';
import { contextMenuEvent } from '@workspace/ui/test/context-menu-event';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { checkRows, clickRow, menuRows, openSubmenu } from '@workspace/ui/test/menu-rows';
import { click, pointerClick } from '@workspace/ui/test/pointer-press';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

// Team ids as the server makes them, so each team's owner id is a reference.
const DESIGN = 't1'.padEnd(32, '0');

// A desktop window, where the list and the detail sit side by side.
const window = installHappyDom();
window.happyDOM.setViewport({ width: 1440, height: 900 });
// happy-dom lays nothing out, so the list's virtualizer would see a scroller 0 px tall and draw no row. Every happy-dom
// window shares one HTMLElement class, so afterAll puts the getter back.
const elementPrototype = window.HTMLElement.prototype;
const clientHeight = Object.getOwnPropertyDescriptor(elementPrototype, 'clientHeight');
Object.defineProperty(elementPrototype, 'clientHeight', { configurable: true, get: () => 900 });

// The route's data, stubbed: three contacts in the book, one of them me, and one team with a colleague and me.
const ada: Contact = { id: 'c1', firstName: 'Ada', lastName: 'Lovelace', email: [], phone: [], etag: 'e1' };
const grace: Contact = {
    id: 'c2',
    firstName: 'Grace',
    lastName: 'Hopper',
    email: [],
    phone: [],
    labels: ['l1'],
    etag: 'e2',
};
const ME = 'u1'.padEnd(32, '0');
const me: Contact = { id: 'c3', firstName: 'Me', lastName: 'Myself', email: [], phone: [], eigenId: ME, etag: 'e3' };
const session = { user: { id: ME, email: 'me@test.eigen.is', name: 'Me' } };
const contacts: { data: Contact[] | undefined; error: Error | null } = {
    data: [],
    error: null,
};
const navy = [{ id: 'l1', name: 'Navy', color: '#1e3a8a' }];
const labels: { data: typeof navy | undefined; isSuccess: boolean; error: Error | null } = {
    data: navy,
    isSuccess: true,
    error: null,
};
const design = [
    {
        id: DESIGN,
        name: 'Design',
        members: [
            { ref: 'u2'.padEnd(32, '0'), email: 'grace@test.eigen.is', name: 'Grace Hopper' },
            { ref: ME, email: session.user.email, name: session.user.name },
        ],
    },
];
const teams: { data: typeof design | undefined; error: Error | null } = {
    data: design,
    error: null,
};
const deleteContacts = {
    mutateAsync: mock(async (_input: { ids: readonly string[] }) => ({ failed: [] })),
    isPending: false,
};
const setContactLabel = {
    mutate: mock((_input: { ids: readonly string[]; labelId: string; labeled: boolean }) => {}),
    isPending: false,
};
// Home data is nearly full and Drive nearly empty.
const MB = 1024 * 1024;
const homeSize: { data: HomeSizeResponse; isLoading: boolean } = {
    data: {
        homeData: { used: 90 * MB, max: 100 * MB },
        drive: { default: { used: 50 * MB, max: 500 * MB } },
        total: { used: 140 * MB },
    },
    isLoading: false,
};
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realContacts = { ...(await import('@workspace/lib/contacts')) };
const realHome = { ...(await import('@workspace/lib/home')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session }));
mock.module('@workspace/lib/contacts', () => ({
    ...realContacts,
    useContacts: () => contacts,
    useLabels: () => labels,
    useDeleteContacts: () => deleteContacts,
    useSetContactLabel: () => setContactLabel,
}));
mock.module('@workspace/lib/home', () => ({ ...realHome, useMyTeams: () => teams, useHomeSize: () => homeSize }));
afterAll(() => {
    if (clientHeight) Object.defineProperty(elementPrototype, 'clientHeight', clientHeight);
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/contacts', () => realContacts);
    mock.module('@workspace/lib/home', () => realHome);
});

const { act, createElement } = await import('react');
const { createMemoryHistory, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { UploadProvider } = await import('@workspace/ui/components/upload-provider');
const { routeTree } = await import('../../routeTree.gen');

const auth = {
    isAuthenticated: true,
    isLoading: false,
    user: { ...session.user, emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
    login: async () => ({ success: true }),
    logout: async () => {},
};

let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    contacts.data = [grace, ada, me];
    contacts.error = null;
    Object.assign(labels, { data: navy, isSuccess: true, error: null });
    Object.assign(teams, { data: design, error: null });
    deleteContacts.mutateAsync.mockClear();
    setContactLabel.mutate.mockClear();
});

// More than one URL starts the history at the last, as a link opened after the others.
async function open(...urls: string[]) {
    const history = createMemoryHistory({ initialEntries: urls, initialIndex: urls.length - 1 });
    const router = createRouter({ routeTree, history, context: { auth } });
    await router.load();
    const rendered = await renderInDocument(
        createElement(UploadProvider, null, createElement(RouterProvider, { router })),
    );
    unmount = rendered.unmount;
    return {
        text: () => rendered.container.textContent ?? '',
        search: () => router.state.location.search,
        pathname: () => router.state.location.pathname,
        index: () => history.location.state.__TSR_index,
        back: () => settle(() => history.back()),
    };
}

// A back settles on the history's next tick, then the router loads the entry it lands on.
const settle = (action: () => void) =>
    act(async () => {
        action();
        await new Promise((resolve) => setTimeout(resolve, 20));
    });

// The list's rows as a user reads them.
const rows = () => [...document.querySelectorAll('.eigen-list-item')].map((row) => row.textContent);

test('the book lists every contact by first name', async () => {
    await open('/book/all');
    expect(rows()).toEqual(['Ada Lovelace', 'Grace Hopper', 'Me Myself']);
});

test('a label lists only its own cards', async () => {
    await open('/label/l1');
    expect(rows()).toEqual(['Grace Hopper']);
});

test('labels that fail to load say so under their heading, and a failed refetch keeps them', async () => {
    Object.assign(labels, { data: undefined, isSuccess: false, error: new Error('Server error (500)') });
    const headings = () => [...document.querySelectorAll('h3')].map((heading) => heading.textContent);
    const page = await open('/book/all');
    expect(headings()).toEqual(['Labels']);
    expect(page.text()).toContain('Could not load labels.');
    await unmount();

    labels.data = navy;
    const refetched = await open('/book/all');
    expect(headings()).toEqual(['Labels']);
    expect(refetched.text()).toContain('Navy');
    expect(refetched.text()).not.toContain('Could not load labels.');
});

test('a label that is gone, such as one just deleted, goes back to All contacts', async () => {
    const page = await open('/label/gone');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(page.pathname()).toBe('/book/all');
    expect(rows()).toEqual(['Ada Lovelace', 'Grace Hopper', 'Me Myself']);
});

test('sorting by last name reorders the list, keeps each card named as it is, and checks the choice', async () => {
    await open('/book/all');
    const sortButton = () => document.querySelector('button[aria-label="Sort by"]');
    await pointerClick(sortButton());
    await clickRow('Last name');
    expect(rows()).toEqual(['Grace Hopper', 'Ada Lovelace', 'Me Myself']);
    await pointerClick(sortButton());
    expect(checkRows()).toEqual([
        ['First name', 'false'],
        ['Last name', 'true'],
    ]);
});

test('a search finds a card by the domain its row shows', async () => {
    contacts.data = [ada, { ...grace, email: ['grace@xn--mnchen-3ya.de'] }];
    await open('/book/all');
    const search = document.querySelector<HTMLInputElement>('input[placeholder="Search contacts..."]');
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, 'münchen');
        search?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await waitUntil(() => rows().length < 2, 'the search');
    expect(rows()).toEqual(['Grace Hoppergrace@münchen.de']);
});

test('an empty book says so', async () => {
    contacts.data = [];
    const page = await open('/book/all');
    expect(page.text()).toContain('No contacts found');
});

test('a book that fails to load says so with the reason', async () => {
    contacts.data = undefined;
    contacts.error = new Error('Service unavailable');
    const page = await open('/book/all?contactId=c1');
    expect(page.text()).toContain('Could not load contacts. Service unavailable');
    expect(page.text()).not.toContain('Contact not found');
    expect(document.querySelectorAll('.app-main [aria-label="Loading"]').length).toBe(0);
});

test('a book whose refetch failed keeps the rows it has', async () => {
    contacts.error = new Error('Service unavailable');
    const page = await open('/book/all');
    expect(rows()).toEqual(['Ada Lovelace', 'Grace Hopper', 'Me Myself']);
    expect(page.text()).not.toContain('Could not load contacts.');
});

test('a contact the URL names opens beside the list', async () => {
    const page = await open('/all/all?contactId=c1');
    expect(page.text()).not.toContain('Contact not found');
    expect(page.search()).toEqual({ contactId: 'c1' });
});

test('a row opens its contact on a new entry, another row replaces it, and X goes back to the list', async () => {
    const page = await open('/book/all');
    await pointerClick(document.querySelectorAll('.eigen-list-item')[0]);
    expect(page.search()).toEqual({ contactId: 'c1' });
    expect(page.index()).toBe(1);
    await pointerClick(document.querySelectorAll('.eigen-list-item')[1]);
    expect(page.search()).toEqual({ contactId: 'c2' });
    expect(page.index()).toBe(1);
    await settle(() => document.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.click());
    expect(page.search()).toEqual({});
    expect(page.index()).toBe(0);
});

test('X on a contact a link opened replaces it, so back after it does not reopen the contact', async () => {
    const page = await open('/book/all', '/book/all?contactId=c1');
    await settle(() => document.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.click());
    expect(page.search()).toEqual({});
    expect(page.index()).toBe(1);
    await page.back();
    expect(page.index()).toBe(0);
    expect(page.search()).toEqual({});
});

test('a contact that is gone says so and keeps its id in the URL', async () => {
    const page = await open('/all/all?contactId=gone');
    expect(page.text()).toContain('Contact not found');
    expect(page.search()).toEqual({ contactId: 'gone' });
});

test("a team member's row opens a menu to reach them, and your own row has none", async () => {
    await open(`/team/${DESIGN}`);
    const [graceRow, myRow] = document.querySelectorAll('.eigen-list-item');
    expect(myRow.querySelector('button[aria-label="More actions"]')).toBeNull();
    await act(async () => void myRow.dispatchEvent(contextMenuEvent('right-click')));
    expect(menuRows()).toEqual([]);

    expect(graceRow.querySelector('button[aria-label="More actions"]')).not.toBeNull();
    await act(async () => void graceRow.dispatchEvent(contextMenuEvent('right-click')));
    expect(menuRows()).toEqual(['Send email', 'Start chat']);
});

test("a team's rows select as the book's do, and the menu of several leaves you out", async () => {
    design[0].members.push({ ref: 'u3'.padEnd(32, '0'), email: 'alan@test.eigen.is', name: 'Alan Turing' });
    try {
        await open(`/team/${DESIGN}`);
        const team = [...document.querySelectorAll('.eigen-list-item')];
        const [alan, graceRow, myRow] = team;
        const selected = () => team.map((row) => row.classList.contains('eigen-list-item-selected'));
        await act(async () => void graceRow.dispatchEvent(contextMenuEvent('right-click')));
        expect(selected()).toEqual([false, true, false]);

        for (const row of [alan, myRow]) {
            await act(async () => void row.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })));
        }
        expect(selected()).toEqual([true, true, true]);
        await act(async () => void graceRow.dispatchEvent(contextMenuEvent('right-click')));
        expect(menuRows()).toEqual(['Send email to 2 contacts', 'Start chat with 2 contacts']);
    } finally {
        design[0].members.pop();
    }
});

test.each([
    { what: 'the book', url: '/book/all?contactId=c1', wrong: ['Contact not found', 'No contacts found'] },
    { what: 'a team', url: `/team/${DESIGN}?contactId=${ME}`, wrong: ['Member not found'] },
])('while $what loads the page shows one loader, and calls nothing missing', async ({ url, wrong }) => {
    contacts.data = undefined;
    teams.data = undefined;
    const page = await open(url);
    expect(document.querySelectorAll('.app-main [aria-label="Loading"]')).toHaveLength(1);
    for (const words of wrong) expect(page.text()).not.toContain(words);
});

test('teams that fail to load say so with the reason, not that the member is gone', async () => {
    Object.assign(teams, { data: undefined, error: new Error('Service unavailable') });
    const page = await open(`/team/${DESIGN}?contactId=${ME}`);
    expect(page.text()).toContain('Could not load this team. Service unavailable');
    expect(page.text()).not.toContain('Member not found');
});

test('a team member who is gone says so too', async () => {
    const page = await open('/team/t1?contactId=left@test.eigen.is');
    expect(page.text()).toContain('Member not found');
});

test('Delete asks first, then deletes the card and closes the detail', async () => {
    const page = await open('/book/all?contactId=c1');
    await pointerClick(document.querySelector('button[aria-label="Delete"]'));
    expect(deleteContacts.mutateAsync).not.toHaveBeenCalled();
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.querySelector('h2')?.textContent).toBe('Delete contact');
    expect(dialog?.querySelector('p')?.innerHTML).toBe('Delete <strong>Ada Lovelace</strong>? This cannot be undone.');
    const confirm = [...(dialog?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Delete');
    expect(confirm?.getAttribute('data-variant')).toBe('destructive');
    await pointerClick(confirm);
    expect(deleteContacts.mutateAsync.mock.calls).toEqual([[{ ids: ['c1'] }]]);
    expect(page.search()).toEqual({});
});

test('deleting other cards from the list is one request and leaves the open contact open', async () => {
    const linus: Contact = { id: 'c4', firstName: 'Linus', lastName: 'Pauling', email: [], phone: [], etag: 'e4' };
    contacts.data = [grace, ada, me, linus];
    const page = await open('/book/all');
    const row = (name: string) =>
        [...document.querySelectorAll('.eigen-list-item')].find((r) => r.textContent === name);
    const metaClick = (name: string) =>
        act(async () => {
            row(name)?.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
        });
    await pointerClick(row('Ada Lovelace'));
    expect(page.search()).toEqual({ contactId: 'c1' });
    await metaClick('Ada Lovelace');
    await metaClick('Grace Hopper');
    await metaClick('Linus Pauling');
    await act(async () => {
        document
            .querySelector('[tabindex="0"]')
            ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
    });
    const dialog = document.querySelector('[role="dialog"]');
    const confirm = [...(dialog?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Delete');
    await settle(() => confirm?.click());
    expect(deleteContacts.mutateAsync.mock.calls).toEqual([[{ ids: ['c2', 'c4'] }]]);
    expect(page.search()).toEqual({ contactId: 'c1' });
    expect(page.index()).toBe(1);
});

test('a label toggled on several cards is one request, which sets it when some lack it', async () => {
    await open('/book/all');
    const row = (name: string) =>
        [...document.querySelectorAll('.eigen-list-item')].find((r) => r.textContent === name);
    for (const name of ['Ada Lovelace', 'Grace Hopper']) {
        await act(async () => {
            row(name)?.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
        });
    }
    await act(async () => {
        row('Grace Hopper')?.dispatchEvent(contextMenuEvent('right-click'));
    });
    await openSubmenu('Assign label');
    await clickRow('Navy');
    expect(setContactLabel.mutate.mock.calls).toEqual([[{ ids: ['c1', 'c2'], labelId: 'l1', labeled: true }]]);
});

test('your own card offers no Delete', async () => {
    await open('/book/all?contactId=c3');
    const buttons = [...document.querySelectorAll('button[aria-label]')].map((b) => b.getAttribute('aria-label'));
    expect(buttons).toContain('Edit');
    expect(buttons).not.toContain('Delete');
});

// A card that only carries your address, such as an imported copy of your own, is not the card the server keeps.
const twin: Contact = {
    id: 'c5',
    firstName: 'Me',
    lastName: 'Imported',
    email: [session.user.email],
    phone: [],
    etag: 'e5',
};

test('a copy of your own card, linked to no account, offers Delete', async () => {
    contacts.data = [grace, ada, me, twin];
    await open('/book/all?contactId=c5');
    const buttons = [...document.querySelectorAll('button[aria-label]')].map((b) => b.getAttribute('aria-label'));
    expect(buttons).toContain('Delete');
});

const press = (key: string, init: KeyboardEventInit = {}) =>
    act(async () => {
        document
            .querySelector('[tabindex="0"]')
            ?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    });
const listRow = (name: string) =>
    [...document.querySelectorAll('.eigen-list-item')].find((r) => r.textContent === name);

const metaClick = (name: string) =>
    act(async () => {
        listRow(name)?.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
    });
const question = () => document.querySelector('[role="dialog"] p')?.textContent;

test('after a card is Cmd-clicked on and off, Enter and Delete act on the one still selected', async () => {
    const page = await open('/book/all');
    await pointerClick(listRow('Ada Lovelace'));
    await metaClick('Grace Hopper');
    await metaClick('Grace Hopper');
    await press('Enter');
    expect(page.search()).toEqual({ contactId: 'c1' });
    await press('Delete');
    expect(question()).toBe('Delete Ada Lovelace? This cannot be undone.');
});

test('a card the back button opens is the one Delete asks about, not one selected before it', async () => {
    const page = await open('/book/all?contactId=c1', '/label/l1');
    await metaClick('Grace Hopper');
    await page.back();
    expect(page.search()).toEqual({ contactId: 'c1' });
    await press('Delete');
    expect(question()).toBe('Delete Ada Lovelace? This cannot be undone.');
});

test('Delete on a selection of every card leaves your own out and deletes the others in one request', async () => {
    await open('/book/all');
    await pointerClick(listRow('Ada Lovelace'));
    await press('a', { ctrlKey: true });
    await act(async () => {
        listRow('Grace Hopper')?.dispatchEvent(contextMenuEvent('right-click'));
    });
    expect(menuRows()).toContain('Delete 2 contacts');
    await press('Escape');
    await press('Delete');
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.querySelector('h2')?.textContent).toBe('Delete 2 contacts');
    expect(dialog?.querySelector('p')?.textContent).toBe(
        'Delete 2 contacts? Your own card stays. This cannot be undone.',
    );
    const confirm = [...(dialog?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Delete');
    await settle(() => confirm?.click());
    expect(deleteContacts.mutateAsync.mock.calls).toEqual([[{ ids: ['c1', 'c2'] }]]);
});

test('a selection of your own card and a copy of it deletes the copy', async () => {
    contacts.data = [me, twin];
    await open('/book/all');
    // The copy's row also shows its address under the name.
    await pointerClick(
        [...document.querySelectorAll('.eigen-list-item')].find((r) => r.textContent?.startsWith('Me Imported')),
    );
    await press('a', { ctrlKey: true });
    await act(async () => {
        listRow('Me Myself')?.dispatchEvent(contextMenuEvent('right-click'));
    });
    expect(menuRows()).toContain('Delete');
    expect(menuRows()).not.toContain('Send email');
    await press('Escape');
    await press('Delete');
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.querySelector('p')?.textContent).toBe(
        'Delete Me Imported? Your own card stays. This cannot be undone.',
    );
    const confirm = [...(dialog?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Delete');
    await settle(() => confirm?.click());
    expect(deleteContacts.mutateAsync.mock.calls).toEqual([[{ ids: ['c5'] }]]);
});

test('your own card alone offers no Delete in the list either', async () => {
    await open('/book/all');
    await pointerClick(listRow('Me Myself'));
    await act(async () => {
        listRow('Me Myself')?.dispatchEvent(contextMenuEvent('right-click'));
    });
    expect(menuRows()).not.toContain('Delete');
    await press('Escape');
    await press('Delete');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
});

// The list sorts the book only when the book, the search or the sort order changes. Opening a contact redraws the page,
// and a re-sort there costs some 20 ms per click at ten thousand cards.
test('opening a contact does not sort the book again', async () => {
    await open('/book/all');
    const compare = String.prototype.localeCompare;
    let compared = 0;
    String.prototype.localeCompare = function (this: string, ...args: Parameters<string['localeCompare']>) {
        compared++;
        return compare.apply(this, args);
    };
    try {
        await pointerClick(listRow('Grace Hopper'));
    } finally {
        String.prototype.localeCompare = compare;
    }
    expect(document.querySelector('.eigen-list-item-active')?.textContent).toBe('Grace Hopper');
    expect(compared).toBe(0);
});

const createLink = () => document.querySelector('a[aria-label="Create contact"]');

test("on a phone the bar above the contacts has a + that opens Create contact, and a team's has none", async () => {
    window.happyDOM.setViewport({ width: 390, height: 844 });
    try {
        await open(`/team/${DESIGN}`);
        expect(rows()).toHaveLength(2);
        expect(createLink()).toBeNull();
        await unmount();
        const page = await open('/book/all');
        await click(createLink());
        expect(page.pathname()).toBe('/new');
    } finally {
        window.happyDOM.setViewport({ width: 1440, height: 900 });
    }
});

test('on a computer Create contact stands in the sidebar only', async () => {
    const page = await open('/book/all');
    expect(page.text()).toContain('Create contact');
    expect(createLink()).toBeNull();
});

test('the storage warning is about the storage that mail, contacts and calendar share', async () => {
    await open('/book/all');
    const bar = present(document.querySelector('[role="progressbar"]'), 'the storage bar');
    expect(bar.closest('button')?.textContent).toBe('Storage90.00 MB / 100.00 MB');
});
