// A person list with a menu gives each row a ⋮ button that opens it. A mouse user sees the button on hover only. Tab
// skips it, since the list's menu key, Shift+F10 or the ContextMenu key, opens the menu of the row under the cursor.
// The open row has the stripe and the wash, and the cursor on another row the stripe only, as in Mail. An open menu
// shows its row as it is now, such as a contact a label toggle just changed. A letter's first row carries its header.
// A long list draws only the rows in view, and a key that moves the cursor out of them draws the cursor's row. A
// search shows its results from the top.
import { afterAll, expect, test } from 'bun:test';
import { contextMenuEvent } from '../../context-menu-event';
import { installHappyDom } from '../../happy-dom';
import { expectKeyboardReveal } from '../../hover-reveal';
import { menuRows } from '../../menu-rows';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

// happy-dom lays nothing out, and the virtualizer draws no row in a scroller 0 px tall, measures every row 0 px tall
// and scrolls no further than a content 0 px tall. Every happy-dom window shares one HTMLElement class, so afterAll
// puts back its own getters and drops the one it inherits from Element. The prototype is held here, as the window's
// globals are gone by the time afterAll runs.
const elementPrototype = HTMLElement.prototype;
const stubs = { clientHeight: 600, offsetHeight: 60, scrollHeight: 100_000 };
const originals = Object.keys(stubs).map(
    (key) => [key, Object.getOwnPropertyDescriptor(elementPrototype, key)] as const,
);
for (const [key, height] of Object.entries(stubs)) {
    Object.defineProperty(elementPrototype, key, { configurable: true, get: () => height });
}
afterAll(() => {
    for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(elementPrototype, key, descriptor);
        else Reflect.deleteProperty(elementPrototype, key);
    }
});

const { act, createElement, useState } = await import('react');
const { DropdownMenuItem } = await import('../../../components/dropdown-menu');
const { PersonList } = await import('../../../components/user/person-list');

type Person = { id: string; name: string };
const PEOPLE: Person[] = [
    { id: 'ada', name: 'Ada' },
    { id: 'grace', name: 'Grace' },
];

// The menu names the people it acts on.
async function renderList({ activeId, hasMenu }: { activeId?: string; hasMenu?: (person: Person) => boolean } = {}) {
    const { container } = await renderInDocument(
        createElement(PersonList<Person>, {
            items: PEOPLE,
            searchQuery: '',
            activeId,
            hasMenu,
            getId: (person) => person.id,
            getName: (person) => person.name,
            getSearchFields: (person) => [person.name],
            onRowClick: () => {},
            renderPerson: (person) => createElement('span', null, person.name),
            emptyState: null,
            renderMenuItems: (items) =>
                createElement(DropdownMenuItem, null, `Menu of ${items.map((p) => p.name).join(', ')}`),
        }),
    );
    return container;
}

test('each row’s ⋮ shows on hover only, Tab skips it, and a click opens that row’s menu', async () => {
    await renderList();
    const buttons = [...document.querySelectorAll('button[aria-label="More actions"]')];
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
        expectKeyboardReveal(button);
        expect(button instanceof HTMLElement && button.tabIndex).toBe(-1);
    }
    await act(async () => {
        if (buttons[1] instanceof HTMLElement) buttons[1].click();
    });
    expect(menuRows()).toEqual(['Menu of Grace']);
});

test('the menu key opens the menu of the row under the cursor, at that row', async () => {
    const container = await renderList({ activeId: 'grace' });
    const list = container.querySelector('[tabindex="0"]');
    const row = container.querySelector('[data-index="1"]');
    if (!list || !(row instanceof HTMLElement)) throw new Error('no list');
    row.getBoundingClientRect = () => new DOMRect(0, 40, 320, 48);
    const event = new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true });
    await act(async () => {
        list.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(menuRows()).toEqual(['Menu of Grace']);
    const anchor = document.querySelector('[data-slot="dropdown-menu-trigger"]');
    expect(anchor instanceof HTMLElement && [anchor.style.left, anchor.style.top]).toEqual(['320px', '88px']);
});

test('a row without a menu opens none, on the menu key or a right-click, and draws no ⋮', async () => {
    const container = await renderList({ activeId: 'grace', hasMenu: (person) => person.id !== 'grace' });
    const list = container.querySelector('[tabindex="0"]');
    const [adaRow, graceRow] = container.querySelectorAll('.eigen-list-item');
    if (!list) throw new Error('no list');
    await act(async () => {
        list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }));
    });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    await act(async () => void graceRow.dispatchEvent(contextMenuEvent('right-click')));
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(graceRow.querySelector('button[aria-label="More actions"]')).toBeNull();

    await act(async () => void adaRow.dispatchEvent(contextMenuEvent('right-click')));
    expect(menuRows()).toEqual(['Menu of Ada']);
});

test('the cursor on another row than the open one has the stripe only', async () => {
    const container = await renderList({ activeId: 'ada' });
    const list = container.querySelector('[tabindex="0"]');
    if (!list) throw new Error('no list');
    // Shift moves the cursor without opening the row.
    await act(async () => {
        list.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true, cancelable: true }),
        );
    });
    const rows = [...container.querySelectorAll('.eigen-list-item')];
    expect(rows.map((row) => row.classList.contains('eigen-list-item-active'))).toEqual([true, false]);
    expect(rows.map((row) => row.classList.contains('eigen-list-item-cursor'))).toEqual([false, true]);
});

// A contact book as its page holds it: a click opens a person, and each key's act is recorded as `kind:names`.
async function renderBook() {
    const calls: string[] = [];
    let change = (_next: { people?: Person[]; query?: string; activeId?: string }) => {};
    function Book() {
        const [page, setPage] = useState<{ people: Person[]; query: string; activeId?: string }>({
            people: ['Ada', 'Bob', 'Carl', 'Dora', 'Eve'].map((name) => ({ id: name, name })),
            query: '',
        });
        change = (next) => setPage((prev) => ({ ...prev, ...next }));
        return createElement(PersonList<Person>, {
            items: page.people,
            searchQuery: page.query,
            activeId: page.activeId,
            getId: (person) => person.id,
            getName: (person) => person.name,
            getSearchFields: (person) => [person.name],
            onRowClick: (id) => {
                calls.push(`open:${id}`);
                change({ activeId: id });
            },
            renderPerson: (person) => createElement('span', null, person.name),
            emptyState: null,
            renderMenuItems: () => createElement(DropdownMenuItem, null, 'Menu'),
            onDelete: (people) => calls.push(`delete:${people.map((p) => p.name).join()}`),
        });
    }
    const { container } = await renderInDocument(createElement(Book));
    const send = (target: Element | null | undefined, event: Event) =>
        act(async () => void target?.dispatchEvent(event));
    const keydown = (key: string, init: KeyboardEventInit = {}) =>
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    const row = (name: string) =>
        [...container.querySelectorAll('.eigen-list-item')].find((r) => r.textContent === name);
    return {
        calls,
        click: (name: string) => send(row(name), new MouseEvent('click', { bubbles: true })),
        // Esc then closes the menu the right-click opened.
        rightClick: async (name: string) => {
            await send(row(name), contextMenuEvent('right-click'));
            await send(document.querySelector('[role="menu"]'), keydown('Escape'));
        },
        press: (key: string, init?: KeyboardEventInit) =>
            send(container.querySelector('[tabindex="0"]'), keydown(key, init)),
        change: (next: { people?: Person[]; query?: string; activeId?: string }) => act(async () => change(next)),
    };
}

test('after a right-click, Delete and Enter act on that person and not on the open one', async () => {
    const book = await renderBook();
    await book.click('Ada');
    await book.rightClick('Carl');
    await book.press('Delete');
    await book.press('Enter');
    expect(book.calls).toEqual(['open:Ada', 'delete:Carl', 'open:Carl']);
});

test('after Esc clears a range, Delete and Enter act on the open person', async () => {
    const book = await renderBook();
    await book.click('Ada');
    await book.press('ArrowDown', { shiftKey: true });
    await book.press('ArrowDown', { shiftKey: true });
    await book.press('Escape');
    await book.press('Delete');
    await book.press('Enter');
    expect(book.calls).toEqual(['open:Ada', 'delete:Ada', 'open:Ada']);
});

test('Delete does nothing while a search hides the open person', async () => {
    const book = await renderBook();
    await book.click('Ada');
    await book.change({ query: 'Carl' });
    await book.press('Delete');
    expect(book.calls).toEqual(['open:Ada']);
});

test('once the right-clicked person is deleted, the keys go on from the open one', async () => {
    const book = await renderBook();
    await book.click('Dora');
    await book.rightClick('Bob');
    await book.change({ people: ['Ada', 'Carl', 'Dora', 'Eve'].map((name) => ({ id: name, name })) });
    await book.press('ArrowDown');
    expect(book.calls).toEqual(['open:Dora', 'open:Eve']);
});

test('once the open person closes, Down starts at the first one', async () => {
    const book = await renderBook();
    await book.click('Carl');
    await book.change({ activeId: undefined });
    await book.press('ArrowDown');
    expect(book.calls).toEqual(['open:Carl', 'open:Ada']);
});

test('the cursor walks the rows in the order they are drawn, a name under # included', async () => {
    const opened: string[] = [];
    const { container } = await renderInDocument(
        createElement(PersonList<Person>, {
            items: [
                { id: 'bob', name: 'Bob' },
                { id: 'omega', name: 'Ωmega' },
                { id: 'alice', name: 'Alice' },
            ],
            searchQuery: '',
            getId: (person) => person.id,
            getName: (person) => person.name,
            getSearchFields: (person) => [person.name],
            onRowClick: (id) => opened.push(id),
            renderPerson: (person) => createElement('span', null, person.id),
            emptyState: null,
        }),
    );
    const list = container.querySelector('[tabindex="0"]');
    if (!list) throw new Error('no list');
    for (let press = 0; press < 3; press++) {
        await act(async () => {
            list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
        });
    }
    const drawn = [...container.querySelectorAll('.eigen-list-item')].map((row) => row.textContent);
    expect(opened).toEqual(drawn);
});

test('an open menu follows its row as the list changes under it', async () => {
    let rename = (_name: string) => {};
    function RenamingList() {
        const [people, setPeople] = useState(PEOPLE);
        rename = (name) => setPeople([PEOPLE[0], { id: 'grace', name }]);
        return createElement(PersonList<Person>, {
            items: people,
            searchQuery: '',
            getId: (person) => person.id,
            getName: (person) => person.name,
            getSearchFields: (person) => [person.name],
            onRowClick: () => {},
            renderPerson: (person) => createElement('span', null, person.name),
            emptyState: null,
            renderMenuItems: (items) =>
                createElement(DropdownMenuItem, null, `Menu of ${items.map((p) => p.name).join(', ')}`),
        });
    }
    await renderInDocument(createElement(RenamingList));
    const grace = document.querySelectorAll('button[aria-label="More actions"]')[1];
    await act(async () => {
        if (grace instanceof HTMLElement) grace.click();
    });
    await act(async () => rename('Grace Hopper'));
    expect(menuRows()).toEqual(['Menu of Grace Hopper']);
});

test('a long list draws only the rows near the view', async () => {
    const people = Array.from({ length: 1000 }, (_, i) => ({ id: `p${i}`, name: `Person ${i}` }));
    const { container } = await renderInDocument(
        createElement(PersonList<Person>, {
            items: people,
            searchQuery: '',
            getId: (person) => person.id,
            getName: (person) => person.name,
            getSearchFields: (person) => [person.name],
            onRowClick: () => {},
            renderPerson: (person) => createElement('span', null, person.name),
            emptyState: null,
        }),
    );
    const drawn = container.querySelectorAll('.eigen-list-item').length;
    expect(drawn).toBeGreaterThan(0);
    expect(drawn).toBeLessThan(50);
});

test('a letter’s first row carries its header, ruled off from the letter above', async () => {
    const { container } = await renderInDocument(
        createElement(PersonList<Person>, {
            items: ['Ada', 'Alan', 'Bob', 'Carl', 'Cleo'].map((name) => ({ id: name, name })),
            searchQuery: '',
            getId: (person) => person.id,
            getName: (person) => person.name,
            getSearchFields: (person) => [person.name],
            onRowClick: () => {},
            renderPerson: (person) => createElement('span', null, person.name),
            emptyState: null,
        }),
    );
    const headers = [...container.querySelectorAll('[data-index]')].map((row) => row.querySelector('h2'));
    expect(headers.map((header) => header?.textContent)).toEqual(['A', undefined, 'B', 'C', undefined]);
    const ruled = headers.filter((header) => header !== null).map((header) => header.parentElement?.classList);
    expect(ruled.map((classes) => classes?.contains('border-t'))).toEqual([false, true, true]);
});

test('End on a long list draws the last row under the cursor', async () => {
    const people = Array.from({ length: 1000 }, (_, i) => ({ id: `p${i}`, name: `Person ${i}` }));
    const { container } = await renderInDocument(
        createElement(PersonList<Person>, {
            items: people,
            searchQuery: '',
            getId: (person) => person.id,
            getName: (person) => person.name,
            getSearchFields: (person) => [person.name],
            onRowClick: () => {},
            renderPerson: (person) => createElement('span', null, person.name),
            emptyState: null,
        }),
    );
    const list = container.querySelector('[tabindex="0"]');
    if (!list) throw new Error('no list');
    await act(async () => {
        list.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    });
    // happy-dom moves scrollTop on scrollTo but sends no scroll event, which a browser would.
    await act(async () => {
        list.dispatchEvent(new Event('scroll'));
    });
    expect(container.querySelector('.eigen-list-item-cursor')?.textContent).toBe('Person 999');
});

test('a search while scrolled down shows its results from the top', async () => {
    const people = Array.from({ length: 1000 }, (_, i) => ({ id: `p${i}`, name: `Person ${i}` }));
    let search = (_query: string) => {};
    function SearchedList() {
        const [query, setQuery] = useState('');
        search = setQuery;
        return createElement(PersonList<Person>, {
            items: people,
            searchQuery: query,
            getId: (person) => person.id,
            getName: (person) => person.name,
            getSearchFields: (person) => [person.name],
            onRowClick: () => {},
            renderPerson: (person) => createElement('span', null, person.name),
            emptyState: null,
        });
    }
    const { container } = await renderInDocument(createElement(SearchedList));
    const list = container.querySelector('[tabindex="0"]');
    if (!list) throw new Error('no list');
    list.scrollTop = 30_000;
    await act(async () => search('Person 1'));
    expect(list.scrollTop).toBe(0);
});

test('names sort letter by letter, ignoring case and accents, with the rest under # first', async () => {
    const names = ['bob', 'Ωmega', 'Émile', 'alice', 'Zoë', 'ada', 'Bea', '42 Club'];
    const { container } = await renderInDocument(
        createElement(PersonList<Person>, {
            items: names.map((name) => ({ id: name, name })),
            searchQuery: '',
            getId: (person) => person.id,
            getName: (person) => person.name,
            getSearchFields: (person) => [person.name],
            onRowClick: () => {},
            renderPerson: (person) => createElement('span', null, person.name),
            emptyState: null,
        }),
    );
    const drawn = [...container.querySelectorAll('.eigen-list-item')].map((row) => row.textContent);
    expect(drawn).toEqual(['42 Club', 'Ωmega', 'ada', 'alice', 'Bea', 'bob', 'Émile', 'Zoë']);
});

test('the numbers in names sort by value', async () => {
    const { container } = await renderInDocument(
        createElement(PersonList<Person>, {
            items: ['Desk 10', 'Desk 2', 'Desk 1'].map((name) => ({ id: name, name })),
            searchQuery: '',
            getId: (person) => person.id,
            getName: (person) => person.name,
            getSearchFields: (person) => [person.name],
            onRowClick: () => {},
            renderPerson: (person) => createElement('span', null, person.name),
            emptyState: null,
        }),
    );
    const drawn = [...container.querySelectorAll('.eigen-list-item')].map((row) => row.textContent);
    expect(drawn).toEqual(['Desk 1', 'Desk 2', 'Desk 10']);
});

test('a search ignores accents on either side', async () => {
    let search = (_query: string) => {};
    function SearchedList() {
        const [query, setQuery] = useState('');
        search = setQuery;
        return createElement(PersonList<Person>, {
            items: ['Émile', 'Zoë', 'Ada'].map((name) => ({ id: name, name })),
            searchQuery: query,
            getId: (person) => person.id,
            getName: (person) => person.name,
            getSearchFields: (person) => [person.name],
            onRowClick: () => {},
            renderPerson: (person) => createElement('span', null, person.name),
            emptyState: null,
        });
    }
    const { container } = await renderInDocument(createElement(SearchedList));
    const drawn = () => [...container.querySelectorAll('.eigen-list-item')].map((row) => row.textContent);
    await act(async () => search('emile'));
    expect(drawn()).toEqual(['Émile']);
    await act(async () => search('ZOË'));
    expect(drawn()).toEqual(['Zoë']);
    await act(async () => search('ádá'));
    expect(drawn()).toEqual(['Ada']);
});

test('a search filters the sorted list without sorting it again', async () => {
    let nameReads = 0;
    const nameOf = (person: Person) => {
        nameReads++;
        return person.name;
    };
    const people = ['Grace', 'ada', 'Émile', 'Alan', 'bob'].map((name) => ({ id: name, name }));
    let search = (_query: string) => {};
    function SearchedList() {
        const [query, setQuery] = useState('');
        search = setQuery;
        return createElement(PersonList<Person>, {
            items: people,
            searchQuery: query,
            getId: (person) => person.id,
            getName: nameOf,
            getSearchFields: (person) => [person.name],
            onRowClick: () => {},
            renderPerson: (person) => createElement('span', null, person.name),
            emptyState: null,
        });
    }
    const { container } = await renderInDocument(createElement(SearchedList));
    const readsAfterSort = nameReads;
    await act(async () => search('a'));
    await act(async () => search('al'));
    expect(nameReads).toBe(readsAfterSort);
    expect([...container.querySelectorAll('.eigen-list-item')].map((row) => row.textContent)).toEqual(['Alan']);
    await act(async () => search(''));
    expect([...container.querySelectorAll('.eigen-list-item')].map((row) => row.textContent)).toEqual([
        'ada',
        'Alan',
        'bob',
        'Émile',
        'Grace',
    ]);
});
