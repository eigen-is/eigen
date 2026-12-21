// The overlay region of the pane that holds the focus cell, for the parts that follow the focus, such as the cell
// editor, the validation list and its hint card. It renders again only when the focus moves to another pane, and the
// parts inside it render on their own reads, so an arrow key leaves the overlay around them alone.

import type React from 'react';
import { useWorkbook } from '../../context';
import type { Freeze, OverlayRegionSpec } from '../../state';
import { overlayRegionForCell } from '../../state';
import { OverlayRegion } from './OverlayRegion';

type Props = {
    regions: OverlayRegionSpec[];
    freeze: Freeze | undefined;
    // A popup pins with the focus's pane but never clips, since it overflows the pane.
    popup?: boolean;
    children: React.ReactNode;
};

export function FocusRegion({ regions, freeze, popup = false, children }: Props) {
    const region = useWorkbook((c) => {
        const focus = c.selections?.at(-1);
        return overlayRegionForCell(regions, freeze, focus?.row_focus ?? 0, focus?.column_focus ?? 0);
    });
    if (!popup) return <OverlayRegion {...region}>{children}</OverlayRegion>;
    return (
        <OverlayRegion
            left={0}
            top={0}
            width={0}
            height={0}
            clip={false}
            fixedLeft={region.fixedLeft}
            fixedTop={region.fixedTop}
        >
            {children}
        </OverlayRegion>
    );
}
