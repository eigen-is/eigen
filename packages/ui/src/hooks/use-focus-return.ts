// Gives the focus back when a dialog, a menu or a select closes. Radix gives it back only to a trigger, so a dialog
// that a menu or a key opened, such as a DialogContent or the file preview, would leave it on the page body, where a
// list's arrow keys do nothing. The dialog calls useFocusReturn as it opens. A closing menu or select calls
// returnFocusTo or handFocusReturnTo, which leave the focus in a dialog one of its rows opened and tell that dialog
// where to give it back. A target gets a focus ring only if it had one as it left, so a clicked button draws none.

import type { RefObject } from 'react';
import { createContext, useLayoutEffect, useState } from 'react';

// Where one open dialog gives the focus back, and whether the target had a focus ring as it lost the focus.
type FocusReturn = { content: RefObject<HTMLElement | null>; target: HTMLElement | null; ring: boolean };

// The open dialogs. Each portals its own content, so no two hold the same element.
const openDialogs = new Set<FocusReturn>();

// The page body is what has the focus when nothing does.
const focusedElement = () =>
    document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : null;

// Whether the element shows a focus ring, which a browser draws for a Tab and not for a mouse click.
export const hasFocusRing = (element: HTMLElement) => element.matches(':focus-visible');

// `content` is the dialog's content element, and `onCloseAutoFocus` the caller's own handler. The caller's handler
// runs first, and one that prevents the default keeps the focus where it put it.
export function useFocusReturn(
    content: RefObject<HTMLElement | null>,
    onCloseAutoFocus?: (event: Event) => void,
): (event: Event) => void {
    // Read as the dialog renders, before a field's autoFocus or Radix moves the focus into it.
    const [entry] = useState<FocusReturn>(() => {
        const target = focusedElement();
        return { content, target, ring: !target || hasFocusRing(target) };
    });

    // A menu row that opened the dialog is gone a moment later. A context menu hands its list over through
    // returnFocusTo, and a dropdown or bar menu its own target through handFocusReturnTo. Otherwise, such as for a menu
    // its owner opened, whose trigger Radix focuses as it closes, the first element outside every open dialog that
    // takes the focus becomes the target. A target still on the page stays, and a field in a dialog opened over this
    // one never becomes it.
    useLayoutEffect(() => {
        const replaceLostTarget = (event: FocusEvent) => {
            const focused = event.target;
            if (entry.target?.isConnected || !(focused instanceof HTMLElement)) return;
            if ([...openDialogs].some((open) => open.content.current?.contains(focused))) return;
            entry.target = focused;
            entry.ring = hasFocusRing(focused);
        };
        openDialogs.add(entry);
        document.addEventListener('focusin', replaceLostTarget);
        return () => {
            document.removeEventListener('focusin', replaceLostTarget);
            openDialogs.delete(entry);
        };
    }, [entry]);

    // Radix calls this a moment after the dialog is gone.
    return (event: Event) => {
        onCloseAutoFocus?.(event);
        const { ring } = entry;
        const target = entry.target?.isConnected ? entry.target : redrawn(entry.target);
        if (event.defaultPrevented || !target) return;
        event.preventDefault();
        returnFocusTo(target, ring);
    };
}

// The element that now stands where a save drew a removed one anew, such as an event's chip on the day it moved to.
function redrawn(removed: HTMLElement | null): HTMLElement | null {
    const key = removed?.dataset.focusKey;
    return key ? document.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(key)}"]`) : null;
}

// Gives the focus back to `target` as a dialog or a menu closes. Whatever took the focus meanwhile keeps it, such as a
// dialog that a menu or palette row opened, or a field the row focused. Pulling the focus out of a dialog that just
// opened would make its focus trap take it back and select its text. The row that opened that dialog is gone, so the
// dialog gives the focus back to `target` when it closes. Pass ring false for a target that had no focus ring as it
// left, and none is drawn.
export function returnFocusTo(target: HTMLElement, ring?: boolean) {
    if (focusedElement()) handFocusReturnTo(target, ring);
    // A list taller than the window keeps its scroll, as Radix's own focus does.
    else target.focus({ preventScroll: true, ...(ring === false ? { focusVisible: false } : {}) });
}

// What had the focus as a pointer opened a select or a bar menu, the body if nothing did. The list gives the focus back
// to it as it closes, since a trigger that keeps the focus also keeps the page's single-key shortcuts to itself.
type FocusOrigin = { target: HTMLElement; ring: boolean };

export function focusOrigin(): FocusOrigin {
    const target = focusedElement() ?? document.body;
    return { target, ring: hasFocusRing(target) };
}

// A list's trigger notes the origin here as it opens the list, and the closing list reads and clears it. A bar menu the
// keyboard opened leaves it empty, and its trigger gets the focus.
export const FocusOriginContext = createContext<RefObject<FocusOrigin | undefined>>({ current: undefined });

// Tells a closing menu whether a dialog holds the focus, such as one its row opened, so the menu leaves the focus
// there. That dialog gives the focus back to `target` when it closes, if what had the focus as it opened is gone, such
// as the row. Without `ring` it keeps the ring of the row, which a browser drew for a key and not for a mouse. A
// dialog around `target`, such as one the menu sits in, holds nothing from it.
export function handFocusReturnTo(target: HTMLElement, ring?: boolean): boolean {
    const focused = focusedElement();
    const holder = focused && [...openDialogs].find((open) => open.content.current?.contains(focused));
    if (!holder || holder.content.current?.contains(target)) return false;
    if (!holder.target?.isConnected) {
        holder.target = target;
        holder.ring = ring ?? holder.ring;
    }
    return true;
}
