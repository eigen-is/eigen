// What Flip and Reset image do to the canvas's selected pictures, for the right-click menu and the properties panel
// alike. The host passes its own write over the selection, which makes each command one undo step.

import { useMediaResolver } from '@workspace/lib/drive';
import type { ImageSize, VectorElement, VectorElementPatch, VectorImageElement } from '@workspace/lib/vector';
import { flipImage } from '@workspace/lib/vector';
import { useImageSizes } from '../../../hooks/use-image-sizes';
import type { ImageActions } from '../../context-menu';

export function useImageActions(
    elements: readonly VectorElement[],
    changeEach: (patch: (el: VectorElement) => VectorElementPatch) => void,
): ImageActions {
    const { resolveMediaUrl } = useMediaResolver();
    const cropped = elements.filter((el): el is VectorImageElement => el.type === 'image' && el.crop !== '');
    const sizes = useImageSizes(cropped.flatMap((el) => resolveMediaUrl(el.mediaName) ?? []));
    const sizeOf = (el: VectorImageElement): ImageSize | undefined => sizes.get(resolveMediaUrl(el.mediaName) ?? '');

    return {
        onFlip: (axis) => changeEach((el) => (el.type === 'image' ? flipImage(el, axis) : {})),
        canReset: cropped.length > 0 && cropped.every(sizeOf),
        onReset: () =>
            changeEach((el) => {
                const size = el.type === 'image' && el.crop ? sizeOf(el) : undefined;
                if (!size) return {};
                // The middle holds still, as in Google Slides.
                const height = (el.width * size.height) / size.width;
                return { crop: '', height, y: el.y + (el.height - height) / 2 };
            }),
    };
}
