// DialogDescription wraps a long unbroken word, such as a file name, instead of making the dialog scroll sideways. A
// click outside a dialog stacked on another closes the top one alone.
import { afterEach, expect, mock, test } from 'bun:test';
import type { ReactNode } from 'react';
import { installHappyDom } from '../happy-dom';
import { renderInDocument } from '../render-in-document';

installHappyDom();

const { act, createElement, useState } = await import('react');
const { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } = await import('../../components/dialog');

let unmount = async () => {};
afterEach(async () => {
    await unmount();
});

test('the description breaks long words', async () => {
    ({ unmount } = await renderInDocument(
        createElement(
            Dialog,
            { open: true },
            createElement(
                DialogContent,
                null,
                createElement(DialogTitle, null, 'Import'),
                createElement(DialogDescription, null, `${'a'.repeat(200)}.ics`),
            ),
        ),
    ));
    expect(document.querySelector('[data-slot="dialog-description"]')?.classList.contains('break-words')).toBe(true);
});

test('a dialog is wide unless it asks to be narrow, and its footer sits in the wide box', async () => {
    const content = (size?: 'sm') =>
        createElement(
            Dialog,
            { open: true },
            createElement(
                DialogContent,
                { size, 'aria-describedby': undefined },
                createElement(DialogTitle, null, size ?? 'wide'),
                createElement(DialogFooter, null, 'Footer'),
            ),
        );
    ({ unmount } = await renderInDocument(createElement('div', null, content(), content('sm'))));
    const boxes = [...document.querySelectorAll('[data-slot="dialog-content"]')];
    expect(boxes.map((box) => box.getAttribute('data-size'))).toEqual(['lg', 'sm']);
    expect(boxes[0]?.querySelector('[data-slot="dialog-footer"]')?.textContent).toBe('Footer');
});

const dialog = (title: string, onOpenChange: (open: boolean) => void, children?: ReactNode, open = true) =>
    createElement(
        Dialog,
        { open, onOpenChange },
        createElement(
            DialogContent,
            { 'aria-describedby': undefined },
            createElement(DialogTitle, null, title),
            children,
        ),
    );

// Radix starts listening for outside clicks a tick after the dialog opens.
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
// Radix waits for the click before it closes a dialog, so the whole press goes in.
const clickTopOverlay = async () => {
    const overlays = document.querySelectorAll('[data-slot="dialog-overlay"]');
    const overlay = overlays[overlays.length - 1];
    if (!overlay) throw new Error('no dialog is open');
    await act(async () => {
        overlay.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
        overlay.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        overlay.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
    });
    await settle();
};

test('a click outside a dialog stacked on another closes the top one alone', async () => {
    const picker = mock((_open: boolean) => {});
    const newFolder = mock((_open: boolean) => {});
    // New folder opens once the picker is up, as it does when the user asks for it.
    let openNewFolder = () => {};
    function Picker() {
        const [newFolderOpen, setNewFolderOpen] = useState(false);
        openNewFolder = () => setNewFolderOpen(true);
        return dialog('Save to Drive', picker, dialog('New folder', newFolder, null, newFolderOpen));
    }
    ({ unmount } = await renderInDocument(createElement(Picker)));
    await settle();
    await act(async () => openNewFolder());
    await settle();
    await clickTopOverlay();
    expect(newFolder.mock.calls).toEqual([[false]]);
    expect(picker).not.toHaveBeenCalled();
});

// Radix gives the focus back only to a DialogTrigger, so alone it would leave the focus on the page body when a dialog
// opened from a menu or a button closes. A dialog gives it back to what had it as the dialog opened. If that is gone,
// such as a menu row, a context menu hands over the list it opened from, and a menu with its own trigger focuses it.
const pressEscape = () =>
    act(async () => {
        (document.activeElement ?? document).dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }),
        );
    });

test('Escape from a dialog opened by a button gives the focus back to the button', async () => {
    let open = () => {};
    function Page() {
        const [isOpen, setOpen] = useState(false);
        open = () => setOpen(true);
        return createElement(
            'div',
            null,
            createElement('button', { 'data-opener': '' }, 'Rename'),
            dialog('Rename', setOpen, createElement('input', { autoFocus: true }), isOpen),
        );
    }
    ({ unmount } = await renderInDocument(createElement(Page)));
    document.querySelector<HTMLElement>('[data-opener]')?.focus();
    await act(async () => open());
    await settle();
    expect(document.activeElement?.tagName).toBe('INPUT');

    await pressEscape();
    await settle();
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
    expect(document.activeElement?.hasAttribute('data-opener')).toBe(true);
});

test('a dialog whose opener was drawn anew while it was open gives the focus to the one with its focus key', async () => {
    let open = () => {};
    let move = () => {};
    // An event chip, such as one a save moved to another day: a new element in another column, with the same key.
    function Page() {
        const [isOpen, setOpen] = useState(false);
        const [day, setDay] = useState(1);
        open = () => setOpen(true);
        move = () => setDay(2);
        const chip = (column: number) =>
            createElement(
                'div',
                { key: column },
                day === column && createElement('button', { 'data-focus-key': 'gig' }, 'Gig'),
            );
        return createElement(
            'div',
            null,
            chip(1),
            chip(2),
            dialog('Edit event', setOpen, createElement('input', { autoFocus: true }), isOpen),
        );
    }
    ({ unmount } = await renderInDocument(createElement(Page)));
    const before = document.querySelector<HTMLElement>('[data-focus-key="gig"]');
    before?.focus();
    await act(async () => open());
    await settle();
    await act(async () => move());
    await pressEscape();
    await settle();
    const after = document.querySelector('[data-focus-key="gig"]');
    expect(after).not.toBe(before);
    expect(document.activeElement).toBe(after);
});

test('a dialog opened from a row’s menu gives the focus back to the list', async () => {
    const { ContextMenuAnchor, useContextMenu } = await import('../../components/context-menu');
    const { DropdownMenuItem } = await import('../../components/dropdown-menu');
    let openMenu = () => {};
    function Listing() {
        const [isOpen, setOpen] = useState(false);
        const menu = useContextMenu<string>();
        openMenu = () => menu.openAt('notes.txt', 0, 0);
        return createElement(
            'div',
            null,
            createElement('div', { tabIndex: 0, 'data-list': '' }, 'notes.txt'),
            createElement(ContextMenuAnchor, {
                contextMenu: menu,
                children: createElement(DropdownMenuItem, { onClick: () => setOpen(true) }, 'Rename'),
            }),
            dialog('Rename', setOpen, createElement('input', { autoFocus: true }), isOpen),
        );
    }
    ({ unmount } = await renderInDocument(createElement(Listing)));
    document.querySelector<HTMLElement>('[data-list]')?.focus();
    await act(async () => openMenu());
    await settle();
    const row = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (r) => r.textContent === 'Rename',
    );
    await act(async () => row?.click());
    await settle();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement?.tagName).toBe('INPUT');

    await pressEscape();
    await settle();
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
    expect(document.activeElement?.hasAttribute('data-list')).toBe(true);
});

// Focusing the list while the dialog is open would make the dialog's focus trap take the focus back and select all of
// its field's text, undoing a selection such as Rename's name without its extension.
test('a closing menu hands the list to the dialog it opened without taking the focus', async () => {
    const { ContextMenuAnchor, useContextMenu } = await import('../../components/context-menu');
    const { DropdownMenuItem } = await import('../../components/dropdown-menu');
    let openMenu = () => {};
    function Listing() {
        const [isOpen, setOpen] = useState(false);
        const menu = useContextMenu<string>();
        openMenu = () => menu.openAt('notes.txt', 0, 0);
        return createElement(
            'div',
            null,
            createElement('div', { tabIndex: 0, 'data-list': '' }, 'notes.txt'),
            createElement(ContextMenuAnchor, {
                contextMenu: menu,
                children: createElement(DropdownMenuItem, { onClick: () => setOpen(true) }, 'Rename'),
            }),
            dialog('Rename', setOpen, createElement('input', { autoFocus: true, defaultValue: 'notes.txt' }), isOpen),
        );
    }
    ({ unmount } = await renderInDocument(createElement(Listing)));
    document.querySelector<HTMLElement>('[data-list]')?.focus();
    await act(async () => openMenu());
    await settle();
    const focused: string[] = [];
    const record = ({ target }: FocusEvent) =>
        target instanceof HTMLElement && focused.push(target.hasAttribute('data-list') ? 'list' : target.tagName);
    document.addEventListener('focusin', record);
    const row = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (r) => r.textContent === 'Rename',
    );
    await act(async () => row?.click());
    const input = document.querySelector('input');
    input?.setSelectionRange(0, 5);
    await settle();
    document.removeEventListener('focusin', record);
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect([input?.selectionStart, input?.selectionEnd]).toEqual([0, 5]);
    expect(focused.slice(focused.indexOf('INPUT'))).not.toContain('list');
    expect(document.activeElement).toBe(input);

    await pressEscape();
    await settle();
    expect(document.activeElement?.hasAttribute('data-list')).toBe(true);
});

// A dropdown menu with its own trigger, such as a toolbar's ⋮ menu, focuses that trigger as it closes, while the dialog
// is open. A bar menu doesn't, and hands its trigger to the dialog instead, which the app bar menu's own test covers.
test('a dialog opened from a menu with its own trigger gives the focus back to the trigger', async () => {
    const { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } = await import(
        '../../components/dropdown-menu'
    );
    function FileMenu() {
        const [isOpen, setOpen] = useState(false);
        return createElement(
            'div',
            null,
            createElement(
                DropdownMenu,
                { defaultOpen: true },
                createElement(DropdownMenuTrigger, { id: 'file-menu' }, 'File'),
                createElement(
                    DropdownMenuContent,
                    null,
                    createElement(DropdownMenuItem, { onClick: () => setOpen(true) }, 'Rename'),
                ),
            ),
            dialog('Rename', setOpen, createElement('input', { autoFocus: true }), isOpen),
        );
    }
    ({ unmount } = await renderInDocument(createElement(FileMenu)));
    await settle();
    const row = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (r) => r.textContent === 'Rename',
    );
    await act(async () => row?.click());
    await settle();
    expect(document.activeElement?.tagName).toBe('INPUT');

    await pressEscape();
    await settle();
    expect(document.activeElement?.id).toBe('file-menu');
});

// Such as Drive's list, which takes the focus as the dialog leaves the page and hears its keys from there.
test('a list that took the focus as a dialog closed keeps it from the button of its row', async () => {
    let open = () => {};
    const focusList = () => document.querySelector<HTMLElement>('[data-list]')?.focus();
    function Page() {
        const [isOpen, setOpen] = useState(false);
        open = () => setOpen(true);
        return createElement(
            'div',
            { 'data-list': '', tabIndex: 0 },
            createElement('button', { 'data-opener': '' }, 'More'),
            createElement(
                Dialog,
                { open: isOpen, onOpenChange: setOpen },
                createElement(
                    DialogContent,
                    { 'aria-describedby': undefined, onCloseAutoFocus: focusList },
                    createElement(DialogTitle, null, 'Rename'),
                ),
            ),
        );
    }
    ({ unmount } = await renderInDocument(createElement(Page)));
    document.querySelector<HTMLElement>('[data-opener]')?.focus();
    await act(async () => open());
    await settle();
    await pressEscape();
    await settle();
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
    expect(document.activeElement?.hasAttribute('data-list')).toBe(true);
});

// The sheet's handler prevents the default even when it leaves the focus alone, because a press outside put it where
// the user wanted it.
test('a caller that prevents the default on close decides where the focus goes', async () => {
    let open = () => {};
    const keepFocus = (event: Event) => event.preventDefault();
    function Page() {
        const [isOpen, setOpen] = useState(false);
        open = () => setOpen(true);
        return createElement(
            'div',
            null,
            createElement('button', { 'data-opener': '' }, 'Insert'),
            createElement(
                Dialog,
                { open: isOpen, onOpenChange: setOpen },
                createElement(
                    DialogContent,
                    { 'aria-describedby': undefined, onCloseAutoFocus: keepFocus },
                    createElement(DialogTitle, null, 'Insert'),
                ),
            ),
        );
    }
    ({ unmount } = await renderInDocument(createElement(Page)));
    document.querySelector<HTMLElement>('[data-opener]')?.focus();
    await act(async () => open());
    await settle();
    await pressEscape();
    await settle();
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
    expect(document.activeElement?.hasAttribute('data-opener')).toBe(false);
});
