// One menu of an app's bar, such as Insert, Format or Filter: a trigger with its label and the menu's rows below it.
// It sits in a Menubar, which the bar renders around its menus, so the menus open, switch and close as one bar.
// Menus such as FileMenu and EditMenu are built on it. Each app passes its own rows and, for an editor, the handler
// that hands focus back to the editor as the menu closes. Otherwise a menu a pointer opened, or the dialog its row
// opened, gives the focus back to what had it, and after the keyboard to the trigger.

import type { ReactNode } from 'react';
import { useContext, useRef } from 'react';
import { FocusOriginContext, focusOrigin, handFocusReturnTo, returnFocusTo } from '../../../hooks/use-focus-return';
import { cn } from '../../../lib/utils';
import { MenubarContent, MenubarMenu, MenubarTrigger } from '../../menubar';

type AppBarMenuProps = {
    label: string;
    // The menu's name in the bar, for a bar that opens or closes it itself, as Stickies' Filter.
    value?: string;
    // Tints the trigger and shows the number after its label, such as the cards Stickies' filter lets through. Zero
    // shows too, so a menu with nothing on leaves it out.
    count?: number;
    // Classes for the menu content, such as its width.
    contentClassName?: string;
    onCloseAutoFocus?: (event: Event) => void;
    children: ReactNode;
};

const BAR = '[role="menubar"]';
const barIsOpen = (trigger: HTMLElement) => !!trigger.closest(BAR)?.querySelector('[data-state="open"]');

export function AppBarMenu({ label, value, count, contentClassName, onCloseAutoFocus, children }: AppBarMenuProps) {
    // While another menu of the bar is open, Radix opens this one as the pointer moves onto its trigger, before the
    // press the user aimed at it. That press must not close the menu again, as a press on an open trigger does.
    const openedByHoverRef = useRef(false);
    const keepOpenPressRef = useRef<PointerEvent | null>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const origin = useContext(FocusOriginContext);
    return (
        <MenubarMenu value={value}>
            <MenubarTrigger
                ref={triggerRef}
                className={cn(count !== undefined && 'gap-1 bg-(--app-current-color-soft)')}
                onPointerEnter={(event) => {
                    if (event.currentTarget.dataset.state === 'open') return;
                    openedByHoverRef.current = barIsOpen(event.currentTarget);
                }}
                // A pointer that leaves without a press opened nothing a later press aims at.
                onPointerLeave={() => {
                    openedByHoverRef.current = false;
                }}
                onPointerDown={(event) => {
                    if (!barIsOpen(event.currentTarget)) origin.current = focusOrigin();
                    if (event.button === 0 && event.currentTarget.dataset.state === 'open') {
                        if (openedByHoverRef.current) keepOpenPressRef.current = event.nativeEvent;
                        // The trigger takes no focus from the press: a menu that stays open keeps it, so the arrow keys
                        // work in it, and one that closes gives it back.
                        if (openedByHoverRef.current || origin.current) event.preventDefault();
                    }
                    openedByHoverRef.current = false;
                }}
                // A right press opens no menu, so its origin would still be here when a key opens one.
                onKeyDown={() => {
                    origin.current = undefined;
                }}
            >
                {label}
                {count !== undefined && <span className="text-(--app-current-color)">({count})</span>}
            </MenubarTrigger>
            <MenubarContent
                className={contentClassName}
                // The row that opened a dialog, such as File's Rename, is gone once the menu closes, so the menu tells
                // the dialog where to give the focus back, also when an editor's handler left the focus in it.
                onCloseAutoFocus={(event) => {
                    onCloseAutoFocus?.(event);
                    const trigger = triggerRef.current;
                    if (!trigger || barIsOpen(trigger)) return;
                    const from = origin.current;
                    origin.current = undefined;
                    if (from && !event.defaultPrevented) {
                        event.preventDefault();
                        returnFocusTo(from.target, from.ring);
                    } else {
                        handFocusReturnTo(from?.target ?? trigger, from?.ring);
                    }
                }}
                // A press outside the bar chose where the focus goes.
                onPointerDownOutside={(event) => {
                    const inBar = event.target instanceof Element && event.target.closest(BAR);
                    if (event.detail.originalEvent === keepOpenPressRef.current) event.preventDefault();
                    else if (!inBar) origin.current = undefined;
                }}
            >
                {children}
            </MenubarContent>
        </MenubarMenu>
    );
}
