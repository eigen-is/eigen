// What Crop image, Flip and Reset image do to the grid's selected image, for its right-click menu and the properties
// panel alike. A menu selects the image it opens on, so both act on the selection. Each flip or reset is one batch and
// one undo step, and a crop only starts or ends crop mode, which the image's frame on the grid runs.

import { useMediaResolver } from '@workspace/lib/drive';
import { sheetFloatingBox } from '@workspace/lib/sheets';
import { isReshaped } from '@workspace/lib/vector';
import type { ImageActions } from '@workspace/ui/components/context-menu';
import { useLayout } from '@workspace/ui/components/layout/app';
import { useImageSizes } from '@workspace/ui/hooks/use-image-sizes';
import { useContext } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import { activeFloating, refocusCrop, toggleCropping } from '../../state';
import { flipFloatingImage, resetFloatingImage } from '../../state/writers/objects';

type SelectedImageActions = ImageActions & {
    // The file of the image being cropped.
    cropSrc: string | undefined;
};

// Undefined without a selected image, and for a viewer.
export function useSelectedImageActions(): SelectedImageActions | undefined {
    const { setContext } = useContext(WorkbookContext);
    const { resolveMediaUrl } = useMediaResolver();
    const { isMobile } = useLayout();
    const active = useWorkbook((c) => c.activeObject);
    const image = useWorkbook((c) => activeFloating(c).image);
    const allowEdit = useWorkbook((c) => c.allowEdit);
    const src = (image && resolveMediaUrl(image.mediaName)) ?? undefined;
    const size = useImageSizes(src ? [src] : []).get(src ?? '');
    if (!active || !image || !allowEdit) return undefined;
    const { id, cropping } = active;
    return {
        cropSrc: cropping && !isMobile ? src : undefined,
        canCrop: src !== undefined,
        onCrop: isMobile ? undefined : () => setContext(toggleCropping),
        onFlip: (axis) =>
            setContext((ctx, apply) => {
                flipFloatingImage(ctx, apply, id, axis);
                refocusCrop(ctx);
            }),
        canReset: !!size && isReshaped({ ...sheetFloatingBox(image), crop: image.crop }, size),
        onReset: () =>
            size &&
            setContext((ctx, apply) => {
                resetFloatingImage(ctx, apply, id, size);
                refocusCrop(ctx);
            }),
    };
}
