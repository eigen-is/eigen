// Whether a dialog or a menu is open, read from the DOM. A document-level keymap folds these into its
// `enabled`, such as the canvas's or the mail list's. The hotkey library leaves a focused control only the keys the
// control uses itself, such as Enter on a button, so Delete or a letter pressed on a dialog's button would otherwise
// act on the document behind it. A handler that asks once, as it runs, such as a list taking the focus back, reads
// isDialogOpen and isMenuOpen.

import { useSyncExternalStore } from 'react';

// Presence rather than focus: a dialog opened from a context menu closes onto <body> without an event, so a focus gate
// would stick shut. Radix keeps a closing dialog mounted as data-state="closed" for its exit animation.
const OPEN_DIALOG = '[role="dialog"]:not([data-state="closed"]), [role="alertdialog"]:not([data-state="closed"])';

// An open menu, such as a bar menu, a dropdown, a select's listbox or the app switcher, whose links have no menu role.
// A menu still fading out after a pick is not open.
const OPEN_MENU =
    '[role="menu"][data-state="open"], [role="listbox"][data-state="open"], [data-slot="navigation-menu-content"][data-state="open"]';

// One observer for every subscriber, alive only while one is mounted.
const listeners = new Set<() => void>();
let observer: MutationObserver | null = null;
// A canvas renders on every pointer move and searching its page is slow, so a render reads what the observer last saw.
let dialogOpen = false;
let menuOpen = false;

function readPage() {
    dialogOpen = isDialogOpen();
    menuOpen = isMenuOpen();
}

function subscribe(onChange: () => void): () => void {
    listeners.add(onChange);
    if (!observer) {
        readPage();
        observer = new MutationObserver(() => {
            readPage();
            for (const listener of listeners) listener();
        });
        observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ['data-state'] });
    }
    return () => {
        listeners.delete(onChange);
        if (listeners.size === 0) {
            observer?.disconnect();
            observer = null;
        }
    };
}

// Without an observer, as on the first render, what it last saw may be old, so the page answers.
const getDialogSnapshot = () => (observer ? dialogOpen : isDialogOpen());
const getMenuSnapshot = () => (observer ? menuOpen : isMenuOpen());
const getServerSnapshot = () => false;

export const isDialogOpen = () => document.querySelector(OPEN_DIALOG) !== null;
export const isMenuOpen = () => document.querySelector(OPEN_MENU) !== null;

export function useDialogOpen(): boolean {
    return useSyncExternalStore(subscribe, getDialogSnapshot, getServerSnapshot);
}

// Is a menu open? A bar menu leaves the page live, so its arrow keys, Delete and letters reach the
// document keymap too.
export function useMenuOpen(): boolean {
    return useSyncExternalStore(subscribe, getMenuSnapshot, getServerSnapshot);
}
