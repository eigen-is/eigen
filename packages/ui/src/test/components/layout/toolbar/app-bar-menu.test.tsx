// The app bar's menus are one Radix Menubar: an open menu leaves the page live, so one press on another trigger opens
// that menu, and the rows every DropdownMenu shows work in a bar menu too, a phone's drill-in pages included.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { installHappyDom } from '../../../happy-dom';
import { checkRows, clickRow, menuRows, openSubmenu } from '../../../menu-rows';
import { testRef } from '../../../reference';
import { renderInDocument } from '../../../render-in-document';

const window = installHappyDom();

// The person search reads display names for the session's user. One session object, as the real hook returns, so no
// effect that reads it runs on every render.
const session = { user: { id: 'me', email: 'me@example.com' } };
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session }));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { act, createElement } = await import('react');
const { ChoiceMenuSub, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } = await import(
    '../../../../components/dropdown-menu'
);
const { Menubar } = await import('../../../../components/menubar');
const { AppBarMenu } = await import('../../../../components/layout/toolbar/app-bar-menu');
const { CommentFilterMenuItems } = await import('../../../../components/comments/comment-filter-menu-items');

let unmount = async () => {};
afterEach(() => unmount());

const SPACINGS = [
    { value: 1, label: 'Single' },
    { value: 2, label: 'Double' },
] as const;

const onChange = mock((_value: number) => {});

async function render(width: number) {
    window.happyDOM.setViewport({ width, height: 900 });
    onChange.mockClear();
    ({ unmount } = await renderInDocument(
        createElement(
            Menubar,
            null,
            createElement(AppBarMenu, {
                label: 'Format',
                children: [
                    createElement(DropdownMenuItem, { key: 'bold' }, 'Bold'),
                    createElement(ChoiceMenuSub<number>, {
                        key: 'spacing',
                        trigger: 'Line spacing',
                        value: 1,
                        options: SPACINGS,
                        onChange,
                    }),
                ],
            }),
            createElement(AppBarMenu, { label: 'Edit', children: createElement(DropdownMenuItem, null, 'Undo') }),
        ),
    ));
}

const trigger = (label: string) =>
    [...document.querySelectorAll('button[aria-haspopup="menu"]')].find((button) => button.textContent === label);

// A pointer reaches a trigger before it presses it, as a mouse or a finger does.
async function hover(label: string) {
    await act(async () => {
        trigger(label)?.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
    });
    // Radix starts listening for a press outside a new menu a tick after it opens.
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
}

// A press focuses the button it lands on, as a browser does, unless a handler prevents that.
async function press(label: string) {
    await hover(label);
    const button = trigger(label);
    if (!(button instanceof HTMLElement)) throw new Error(`no ${label} trigger`);
    await act(async () => {
        const down = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
        button.dispatchEvent(down);
        if (!down.defaultPrevented) button.focus();
    });
}

// The label of the one open menu's trigger, read through the menu's aria-labelledby.
const openMenu = () => {
    const menus = [...document.querySelectorAll('[role="menu"]')];
    if (menus.length !== 1) return `${menus.length} menus`;
    return document.getElementById(menus[0]?.getAttribute('aria-labelledby') ?? '')?.textContent;
};

test('an open menu leaves the page live, and one press on another trigger opens its menu', async () => {
    await render(1600);
    await press('Format');
    expect(openMenu()).toBe('Format');
    expect(document.body.style.pointerEvents).not.toBe('none');

    // Moving onto Edit opens it already; the press the user aimed at Edit keeps it open.
    await hover('Edit');
    expect(openMenu()).toBe('Edit');
    await press('Edit');
    expect(openMenu()).toBe('Edit');
    expect(menuRows()).toEqual(['Undo']);
    // The press leaves the focus in the menu, where the arrow keys work, not on the trigger.
    expect(document.activeElement?.getAttribute('role')).toBe('menu');

    // A second press on the open trigger closes the bar.
    await press('Edit');
    expect(openMenu()).toBe('0 menus');
});

async function key(name: string) {
    await act(async () => {
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
    });
}

// A pointer that moved onto Edit opened it, then left without a press. The arrow keys bring Edit back, and a press on
// it now closes it, as on any open trigger.
test('a menu the pointer opened and left closes on the next press once the arrow keys bring it back', async () => {
    await render(1600);
    await press('Format');
    await hover('Edit');
    await act(async () => {
        trigger('Edit')?.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body }));
    });
    await key('ArrowLeft');
    expect(openMenu()).toBe('Format');
    await key('ArrowRight');
    expect(openMenu()).toBe('Edit');
    await press('Edit');
    expect(openMenu()).toBe('0 menus');
});

// Only the main button's press is the one a hover-opened menu stays open through; Radix toggles on no other.
test('a right press on a trigger the pointer opened keeps the browser default', async () => {
    await render(1600);
    await press('Format');
    await hover('Edit');
    const down = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 2 });
    await act(async () => {
        trigger('Edit')?.dispatchEvent(down);
    });
    expect(down.defaultPrevented).toBe(false);
});

// A finger enters and presses in one go, before the menu it opens listens for a press outside. Outside act, React
// renders in the microtask after each event, as in a browser, and no timer runs in between.
async function tap(label: string) {
    const button = trigger(label);
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', false);
    button?.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
    await Promise.resolve();
    button?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
}

test('a tap on another trigger opens its menu, and a second tap closes it', async () => {
    await render(390);
    await tap('Format');
    await tap('Edit');
    expect(openMenu()).toBe('Edit');
    await tap('Edit');
    expect(openMenu()).toBe('0 menus');
});

test("a DropdownMenu's rows work in a bar menu: a choice's submenu checks the current option and a pick sets it", async () => {
    await render(1600);
    await press('Format');
    await openSubmenu('Line spacing');
    expect(checkRows()).toEqual([
        ['Single', 'true'],
        ['Double', 'false'],
    ]);
    await clickRow('Double');
    expect(onChange.mock.calls).toEqual([[2]]);
});

// The rows a phone shows: a drill-in page hides the rows of the pages it covers.
const shownRows = () =>
    [...document.querySelectorAll('[role="menu"] [role^="menuitem"]')]
        .filter((row) => !row.closest('.hidden'))
        .map((row) => row.textContent?.trim());

test('on a phone a submenu is a page of the bar menu, and the menu reopens at its root', async () => {
    await render(390);
    await press('Format');
    expect(shownRows()).toEqual(['Bold', 'Line spacing']);

    await openSubmenu('Line spacing');
    // Still one menu: the page took the root rows' place, under a back row named for the submenu.
    expect(document.querySelectorAll('[role="menu"]').length).toBe(1);
    expect(shownRows()).toEqual(['Line spacing', 'Single', 'Double']);

    await act(async () =>
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    expect(document.querySelectorAll('[role="menu"]').length).toBe(0);
    await press('Format');
    expect(shownRows()).toEqual(['Bold', 'Line spacing']);
});

// A DropdownMenu inside a bar menu's rows, such as a picker, is a menu of its own: a pick closes it and leaves the bar
// menu open.
test("a DropdownMenu nested in a bar menu's rows closes on a pick and leaves the bar menu open", async () => {
    window.happyDOM.setViewport({ width: 1600, height: 900 });
    const onSelect = mock(() => {});
    ({ unmount } = await renderInDocument(
        createElement(
            Menubar,
            null,
            createElement(AppBarMenu, {
                label: 'Format',
                children: createElement(
                    DropdownMenu,
                    { modal: false },
                    createElement(DropdownMenuTrigger, null, 'Picker'),
                    createElement(DropdownMenuContent, null, createElement(DropdownMenuItem, { onSelect }, 'Deep')),
                ),
            }),
        ),
    ));
    await press('Format');
    const picker = [...document.querySelectorAll('[role="menu"] button')].find((b) => b.textContent === 'Picker');
    await act(async () => {
        picker?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
    });
    expect(document.querySelectorAll('[role="menu"]').length).toBe(2);
    await clickRow('Deep');
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(openMenu()).toBe('Format');
});

// A long member list has a search box. Its arrow keys move the caret, where in a bar menu they would move to the next
// menu, and Home and End move it to either end, where the list would take them to its first or last person.
test("the caret keys in the Filter menu's person search stay in the box", async () => {
    window.happyDOM.setViewport({ width: 1600, height: 900 });
    const filter = {
        filter: { assignee: 'all' as const, colors: new Set<string>(), status: 'open' as const },
        setAssignee: () => {},
        toggleColor: () => {},
        setStatus: () => {},
        isActive: false,
        clear: () => {},
    };
    const members = Array.from({ length: 9 }, (_, i) => ({
        ref: testRef(`p${i}@example.com`),
        email: `p${i}@example.com`,
        read: true,
        write: true,
    }));
    ({ unmount } = await renderInDocument(
        createElement(
            Menubar,
            null,
            createElement(AppBarMenu, {
                label: 'Filter',
                children: createElement(CommentFilterMenuItems, {
                    filter,
                    members,
                    currentUserEmail: 'me@example.com',
                }),
            }),
            createElement(AppBarMenu, { label: 'Edit', children: createElement(DropdownMenuItem, null, 'Undo') }),
        ),
    ));
    await press('Filter');
    await openSubmenu('Assigned to');
    const search = document.querySelector<HTMLInputElement>('[role="menu"] input');
    if (!search) throw new Error('no search box');
    search.focus();
    for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End', 'PageUp', 'PageDown']) {
        const down = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
        await act(async () => {
            search.dispatchEvent(down);
        });
        expect([key, down.defaultPrevented]).toEqual([key, false]);
        expect(openMenu()).not.toBe('Edit');
        expect(document.activeElement).toBe(search);
    }
});

// File › Rename opens a dialog the menu doesn't hold, as FileMenu does. The row is gone once the menu closes, and a bar
// menu doesn't focus its trigger when the dialog took the focus, so the dialog has nowhere to give the focus back. An
// editor's handler, such as Docs' or Sheets', keeps the focus where a dialog put it.
async function renderFileMenu(onCloseAutoFocus?: (event: Event) => void) {
    const { useState } = await import('react');
    const { Dialog, DialogContent, DialogTitle } = await import('../../../../components/dialog');
    function Bar() {
        const [renameOpen, setRenameOpen] = useState(false);
        return createElement(
            'div',
            null,
            createElement(
                Menubar,
                null,
                createElement(AppBarMenu, {
                    label: 'File',
                    onCloseAutoFocus,
                    children: createElement(DropdownMenuItem, { onClick: () => setRenameOpen(true) }, 'Rename'),
                }),
            ),
            createElement(
                Dialog,
                { open: renameOpen, onOpenChange: setRenameOpen },
                createElement(
                    DialogContent,
                    { 'aria-describedby': undefined },
                    createElement(DialogTitle, null, 'Rename'),
                    createElement('input', { autoFocus: true }),
                ),
            ),
        );
    }
    window.happyDOM.setViewport({ width: 1600, height: 900 });
    ({ unmount } = await renderInDocument(createElement(Bar)));
}

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 10)));

test('Escape from a dialog that a bar menu’s row opened gives the focus back to the menu’s trigger', async () => {
    const { focusLeftToEditor } = await import('../../../../components/menubar');
    const editor = document.createElement('div');
    const keepEditorFocus = (event: Event) => {
        event.preventDefault();
        if (focusLeftToEditor()) editor.focus();
    };
    for (const [onCloseAutoFocus, opener] of [
        [undefined, 'press'],
        [keepEditorFocus, 'press'],
        [keepEditorFocus, 'Enter'],
    ] as const) {
        await renderFileMenu(onCloseAutoFocus);
        if (opener === 'press') {
            await press('File');
        } else {
            const file = trigger('File');
            if (file instanceof HTMLElement) file.focus();
            await key('Enter');
        }
        await settle();
        await clickRow('Rename');
        await settle();
        expect(document.activeElement?.tagName).toBe('INPUT');
        await key('Escape');
        await settle();
        expect([opener, document.activeElement?.tagName, document.activeElement === trigger('File')]).toEqual([
            opener,
            'BUTTON',
            true,
        ]);
        await unmount();
    }
});

// A browser draws a focus ring on a row the keyboard reached and none on one the mouse moved onto, and the dialog the
// row opened gives the focus back to File the same way. A ring on File after a mouse opened it would light it up.
test('the dialog gives File the focus back with a ring only when the keyboard opened the menu', async () => {
    const { recordFocus } = await import('../../../focus-calls');
    const restored = [];
    for (const opener of ['press', 'Enter'] as const) {
        await renderFileMenu();
        const file = trigger('File');
        if (!(file instanceof HTMLElement)) throw new Error('no File trigger');
        if (opener === 'press') {
            await press('File');
        } else {
            file.focus();
            await key('Enter');
        }
        await settle();
        const row = document.activeElement;
        if (opener === 'press' && row instanceof HTMLElement) recordFocus(row, { withoutRing: true });
        await clickRow('Rename');
        await settle();
        const calls = recordFocus(file);
        await key('Escape');
        await settle();
        restored.push([
            opener,
            document.activeElement === file,
            calls.map((options) => options?.focusVisible ?? 'default'),
        ]);
        await unmount();
    }
    expect(restored).toEqual([
        ['press', true, [false]],
        ['Enter', true, ['default']],
    ]);
});
