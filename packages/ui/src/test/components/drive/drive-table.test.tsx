// A Drive table row draws its states the way Mail's list does. The open row has the stripe and the wash, a selected
// row has the wash, and the row the keys act on has the stripe. A click, a right-click, a drag or a key moves that row,
// so the keys never act on another row than the one that looks current.
import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import { DELETE_HOTKEY } from '@workspace/lib/constants/hotkeys';
import type { DrivePath } from '@workspace/lib/types/drive';
import { Trash2 } from 'lucide-react';
import type { DriveActionRunner } from '../../../components/drive/drive-action-runner';
import { contextMenuEvent } from '../../context-menu-event';
import { drivePath } from '../../drive-path';
import { installHappyDom } from '../../happy-dom';
import { rowLabel } from '../../menu-rows';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(async () => Response.json([]), { preconnect: fetch.preconnect }),
);
// happy-dom lays nothing out, and the virtualizer draws no row in a scroller 0 px tall. Every happy-dom window shares
// one HTMLElement class, which owns clientHeight itself, so afterAll puts its getter back rather than deleting the stub.
// The prototype is held here, as the window's globals are gone by the time afterAll runs.
const elementPrototype = HTMLElement.prototype;
const clientHeight = Object.getOwnPropertyDescriptor(elementPrototype, 'clientHeight');
Object.defineProperty(elementPrototype, 'clientHeight', { configurable: true, get: () => 600 });
afterAll(() => {
    fetchSpy.mockRestore();
    if (clientHeight) Object.defineProperty(elementPrototype, 'clientHeight', clientHeight);
});

const { act, createElement, useState } = await import('react');
const { AuthProvider } = await import('@workspace/lib/auth');
const { PreviewProvider } = await import('../../../components/preview-provider');
const { DRIVE_CAPABILITIES } = await import('../../../components/drive/drive-capabilities');
const { DriveTable } = await import('../../../components/drive/drive-table');

let unmount = async () => {};
afterEach(() => unmount());

const ITEMS = ['a', 'b', 'c'].map((id) =>
    drivePath({ id, name: `${id.toUpperCase()}.txt`, type: 'file', mimeType: 'text/plain' }),
);

async function renderTable(activeItemId?: string) {
    ({ unmount } = await renderInDocument(
        createElement(
            AuthProvider,
            null,
            createElement(DriveTable, { items: ITEMS, activeItemId, ancestorBreadcrumb: [] }),
        ),
    ));
    const list = document.querySelector('[role="grid"]');
    if (!(list instanceof HTMLElement)) throw new Error('no table');
    return list;
}

// Each row's state classes, in row order.
function rowStates(): string[][] {
    return [...document.querySelectorAll('[role="row"].eigen-list-item')].map((row) =>
        ['active', 'cursor', 'selected'].filter((state) => row.classList.contains(`eigen-list-item-${state}`)),
    );
}

async function rightClick(index: number) {
    const row = document.querySelectorAll('[role="row"].eigen-list-item')[index];
    if (!row) throw new Error(`no row ${index}`);
    await act(async () => {
        row.dispatchEvent(new PointerEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
    });
}

test('a right-click takes the stripe along with the selection', async () => {
    const list = await renderTable();
    await act(async () => {
        list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    });
    expect(rowStates()).toEqual([['cursor', 'selected'], [], []]);
    await rightClick(2);
    expect(rowStates()).toEqual([[], [], ['cursor', 'selected']]);
});

test('the open row has the full look, as after a plain click, and keeps it while another row is selected', async () => {
    await renderTable('b');
    expect(rowStates()).toEqual([[], ['active', 'selected'], []]);
    await rightClick(0);
    expect(rowStates()).toEqual([['cursor', 'selected'], ['active'], []]);
});

const FILES = ['a', 'b', 'c', 'd', 'e'].map((id) =>
    drivePath({ id, name: `${id}.txt`, type: 'file', mimeType: 'text/plain' }),
);

// Drive's listing as a page holds it: a click opens a row, and each thing a key does is recorded as `kind:ids`.
async function renderListing() {
    const calls: string[] = [];
    let setItems = (_items: DrivePath[]) => {};
    const actions: DriveActionRunner = {
        capabilities: DRIVE_CAPABILITIES.browse,
        actionsFor: () => [
            {
                id: 'trash',
                label: 'Trash',
                icon: Trash2,
                group: 'destructive',
                shortcut: DELETE_HOTKEY,
                applies: () => true,
            },
        ],
        run: (id, items) => calls.push(`${id}:${items.map((item) => item.id).join()}`),
        onCreateEigenDoc: {},
        dialogs: null,
    };
    function Listing() {
        const [items, set] = useState(FILES);
        const [activeItemId, setActiveItemId] = useState<string>();
        setItems = set;
        return createElement(DriveTable, {
            items,
            activeItemId,
            ancestorBreadcrumb: [],
            actions,
            onItemClick: ({ id }) => {
                calls.push(`open:${id}`);
                setActiveItemId(id);
            },
            onQuickLook: ({ id }) => calls.push(`look:${id}`),
        });
    }
    ({ unmount } = await renderInDocument(
        createElement(AuthProvider, null, createElement(PreviewProvider, null, createElement(Listing))),
    ));
    const send = (selector: string, event: Event) =>
        act(async () => void document.querySelector(selector)?.dispatchEvent(event));
    const key = (selector: string, name: string, init: KeyboardEventInit = {}) =>
        send(selector, new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init }));
    const row = (id: string) => `[data-index="${FILES.findIndex((file) => file.id === id)}"] [role="row"]`;
    return {
        calls,
        click: (id: string, init: MouseEventInit = {}) =>
            send(row(id), new MouseEvent('click', { bubbles: true, ...init })),
        // Esc then closes the menu the right-click opened.
        rightClick: async (id: string) => {
            await send(row(id), contextMenuEvent('right-click'));
            await key('[role="menu"]', 'Escape');
        },
        press: (name: string, init?: KeyboardEventInit) => key('[role="grid"]', name, init),
        pickTrash: () =>
            act(async () => {
                const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
                items.find((item) => rowLabel(item) === 'Trash')?.click();
            }),
        list: (ids: string) => act(async () => setItems(FILES.filter(({ id }) => ids.includes(id)))),
        // The rows with the wash, which are the selected ones.
        selected: () =>
            [...document.querySelectorAll('.eigen-list-item-selected')].map((r) => r.textContent?.[0]).join(''),
    };
}

test.each([
    ['Delete', 'trash:c'],
    ['Backspace', 'trash:c'],
    ['Enter', 'open:c'],
    [' ', 'look:c'],
    ['ArrowDown', 'open:d'],
    ['ArrowUp', 'open:b'],
])('after a click on one file and a right-click on another, "%s" does %s', async (name, call) => {
    const listing = await renderListing();
    await listing.click('a');
    await listing.rightClick('c');
    // A refetch hands over the same files in a new array.
    await listing.list('abcde');
    listing.calls.length = 0;
    await listing.press(name);
    expect(listing.calls).toEqual([call]);
});

test('after a right-click on another file, the menu key opens the menu of that file', async () => {
    const listing = await renderListing();
    await listing.click('a');
    await listing.rightClick('c');
    listing.calls.length = 0;
    await listing.press('ContextMenu');
    await listing.pickTrash();
    expect(listing.calls).toEqual(['trash:c']);
});

test('Shift and an arrow go on from the row a Shift-click ended on', async () => {
    const listing = await renderListing();
    await listing.click('a');
    await listing.click('c', { shiftKey: true });
    await listing.press('ArrowDown', { shiftKey: true });
    expect(listing.selected()).toBe('abcd');
    await listing.press('Delete');
    expect(listing.calls).toEqual(['open:a', 'trash:a,b,c,d']);
});

test.each<[string, (listing: Awaited<ReturnType<typeof renderListing>>) => Promise<void>, string[]]>([
    [
        'the file still selected after another is Cmd-clicked off',
        async ({ click }) => {
            await click('c', { metaKey: true });
            await click('e', { metaKey: true });
            await click('e', { metaKey: true });
        },
        ['cd', 'cde', 'cd', 'c', 'bc'],
    ],
    [
        'the first file after everything is selected',
        ({ press }) => press('a', { ctrlKey: true, code: 'KeyA' }),
        ['ab', 'abc', 'ab', 'a', 'a'],
    ],
])('Shift and the arrows range from %s', async (_, select, ranges) => {
    const listing = await renderListing();
    await select(listing);
    const seen: string[] = [];
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowUp']) {
        await listing.press(key, { shiftKey: true });
        seen.push(listing.selected());
    }
    expect(seen).toEqual(ranges);
});

test('a Shift-click ranges from the file still selected after another is Cmd-clicked off', async () => {
    const listing = await renderListing();
    await listing.click('b', { metaKey: true });
    await listing.click('e', { metaKey: true });
    await listing.click('e', { metaKey: true });
    await listing.click('d', { shiftKey: true });
    expect(listing.selected()).toBe('bcd');
});

test('once the right-clicked file is in the Trash, the keys go on from the open one', async () => {
    const listing = await renderListing();
    await listing.click('d');
    await listing.rightClick('b');
    await listing.list('acde');
    listing.calls.length = 0;
    await listing.press('Enter');
    await listing.press('ArrowDown');
    expect(listing.calls).toEqual(['open:d', 'open:e']);
});

test('a file Cmd-clicked off is no longer the one the keys act on, and they go on from the one still selected', async () => {
    const listing = await renderListing();
    await listing.click('c', { metaKey: true });
    await listing.click('c', { metaKey: true });
    await listing.press('Delete');
    await listing.press('Enter');
    expect(listing.calls).toEqual([]);
    await listing.click('b', { metaKey: true });
    await listing.click('d', { metaKey: true });
    await listing.click('d', { metaKey: true });
    await listing.press('Enter');
    await listing.press('Delete');
    expect(listing.calls).toEqual(['open:b', 'trash:b']);
});

test('after Esc clears a range, Delete, Enter and Down all go on from the open file', async () => {
    const listing = await renderListing();
    await listing.click('a');
    await listing.press('ArrowDown', { shiftKey: true });
    await listing.press('ArrowDown', { shiftKey: true });
    expect(listing.selected()).toBe('abc');
    await listing.press('Escape');
    expect(rowStates().map((states) => states.join())).toEqual(['active', '', '', '', '']);
    listing.calls.length = 0;
    await listing.press('Delete');
    await listing.press('Enter');
    await listing.press('ArrowDown');
    expect(listing.calls).toEqual(['trash:a', 'open:a', 'open:b']);
});
