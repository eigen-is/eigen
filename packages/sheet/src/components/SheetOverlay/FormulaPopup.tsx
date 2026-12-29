// The popup under a cell editor that the function list and the function's hint share: a Radix popover on the editor
// itself, which follows it as it grows or scrolls. It portals to the page body, so it sits above the grid's own overlays.

import { Popover, PopoverAnchor, PopoverContent } from '@workspace/ui/components/popover';
import type { ReactNode, RefObject } from 'react';

type FormulaPopupProps = {
    anchorRef: RefObject<HTMLElement | null>;
    open: boolean;
    children: ReactNode;
};

export function FormulaPopup({ anchorRef, open, children }: FormulaPopupProps) {
    if (!open) return null;

    return (
        <Popover open>
            <PopoverAnchor virtualRef={anchorRef} />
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
