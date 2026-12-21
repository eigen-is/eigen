// The link card over the grid, pinned with the pane of the cell whose link it shows. A pointer on a link sets the card,
// so this leaf renders on that hover and the overlay around it does not.

import { useWorkbook } from '../../context';
import type { Freeze, OverlayRegionSpec } from '../../state';
import { overlayRegionForCell } from '../../state';
import { LinkEditCard } from '../LinkEditCard';
import { OverlayRegion } from './OverlayRegion';

type Props = {
    regions: OverlayRegionSpec[];
    freeze: Freeze | undefined;
};

export function LinkCardRegion({ regions, freeze }: Props) {
    const linkCard = useWorkbook((c) => c.linkCard);
    const currentSheetId = useWorkbook((c) => c.currentSheetId);
    if (!linkCard || linkCard.sheetId !== currentSheetId) return null;
    const { fixedLeft, fixedTop } = overlayRegionForCell(regions, freeze, linkCard.r, linkCard.c);
    return (
        <OverlayRegion left={0} top={0} width={0} height={0} clip={false} fixedLeft={fixedLeft} fixedTop={fixedTop}>
            <LinkEditCard {...linkCard} />
        </OverlayRegion>
    );
}
