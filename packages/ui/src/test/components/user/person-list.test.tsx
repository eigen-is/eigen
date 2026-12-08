// A person list with a menu gives each row a ⋮ button that opens it. A mouse user sees the button on hover only. Tab
// skips it, since the list's menu key, Shift+F10 or the ContextMenu key, opens the menu of the row under the cursor.
// The open row has the stripe and the wash, and the cursor on another row the stripe only, as in Mail. An open menu
// shows its row as it is now, such as a contact a label toggle just changed. A long list draws only the rows in view.
import { afterAll, expect, test } from 'bun:test';
import { installHappyDom } from '../../happy-dom';
import { expectKeyboardReveal } from '../../hover-reveal';
import { menuRows } from '../../menu-rows';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

// happy-dom lays nothing out, and the virtualizer draws no row in a scroller 0 px tall, and every row it measures 0 px
// tall. Every happy-dom window shares one HTMLElement class, which owns both getters, so afterAll puts them back rather
// than deleting the stubs. The prototype is held here, as the window's globals are gone by the time afterAll runs.
const elementPrototype = HTMLElement.prototype;
const clientHeight = Object.getOwnPropertyDescriptor(elementPrototype, 'clientHeight');
const offsetHeight = Object.getOwnPropertyDescriptor(elementPrototype, 'offsetHeight');
Object.defineProperty(elementPrototype, 'clientHeight', { configurable: true, get: () => 600 });
Object.defineProperty(elementPrototype, 'offsetHeight', { configurable: true, get: () => 60 });
afterAll(() => {
    if (clientHeight) Object.defineProperty(elementPrototype, 'clientHeight', clientHeight);
    if (offsetHeight) Object.defineProperty(elementPrototype, 'offsetHeight', offsetHeight);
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
async function renderList(activeId?: string) {
    const { container } = await renderInDocument(
        createElement(PersonList<Person>, {
            items: PEOPLE,
            searchQuery: '',
            activeId,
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
    const container = await renderList('grace');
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

test('the cursor on another row than the open one has the stripe only', async () => {
    const container = await renderList('ada');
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
