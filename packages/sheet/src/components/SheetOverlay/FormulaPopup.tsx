// The popup under a cell editor that the function list and the function's hint share. It hangs a Radix popover from a
// fixed box over the editor's rect, kept in step on resize and scroll, so the popup portals to the page body and sits
// above the grid's own overlays.

import { Popover, PopoverAnchor, PopoverContent } from '@workspace/ui/components/popover';
import type { ReactNode } from 'react';
import { useLayoutEffect, useState } from 'react';

type FormulaPopupProps = {
    anchorRef: { readonly current: HTMLElement | null };
    open: boolean;
    children: ReactNode;
};

export function FormulaPopup({ anchorRef, open, children }: FormulaPopupProps) {
    const [rect, setRect] = useState<{ left: number; top: number; width: number; height: number } | null>(null);

    useLayoutEffect(() => {
        if (!open) {
            setRect(null);
            return;
        }
        const update = () => {
            const box = anchorRef.current?.getBoundingClientRect();
            if (box) setRect({ left: box.left, top: box.top, width: box.width, height: box.height });
        };
        update();
        window.addEventListener('resize', update);
        window.addEventListener('scroll', update, true);
        return () => {
            window.removeEventListener('resize', update);
            window.removeEventListener('scroll', update, true);
        };
    }, [open, anchorRef]);

    if (!open || !rect) return null;

    return (
        <Popover open>
            <PopoverAnchor asChild>
                <div
                    style={{
                        position: 'fixed',
                        left: rect.left,
                        top: rect.top,
                        width: rect.width,
                        height: rect.height,
                        pointerEvents: 'none',
                    }}
                />
            </PopoverAnchor>
            <PopoverContent
                side="bottom"
                align="start"
                sideOffset={4}
                className="sheet-mousedown-cancel w-80 max-h-[300px] overflow-y-auto p-0"
                // A press on the popup leaves the focus in the editor.
                onMouseDown={(e) => e.preventDefault()}
                onOpenAutoFocus={(e) => e.preventDefault()}
                onCloseAutoFocus={(e) => e.preventDefault()}
            >
                {children}
            </PopoverContent>
        </Popover>
    );
}
