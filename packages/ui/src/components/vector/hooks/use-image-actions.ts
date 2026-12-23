// What Crop image, Flip and Reset image do to the canvas's selected pictures, for the right-click menu and the
// properties panel alike. The host passes its own write over the selection, which makes a flip or a reset one undo step,
// and the picture in crop mode, which a crop only starts or ends.

import { useMediaResolver } from '@workspace/lib/drive';
import type { ImageSize, VectorElement, VectorElementPatch, VectorImageElement } from '@workspace/lib/vector';
import { drawnCrop, flipImage } from '@workspace/lib/vector';
import { useImageSizes } from '../../../hooks/use-image-sizes';
import type { ImageActions } from '../../context-menu';

export function useImageActions(
    elements: readonly VectorElement[],
    changeEach: (patch: (el: VectorElement) => VectorElementPatch) => void,
    croppingId: string | null,
    setCroppingId: (id: string | null) => void,
): Required<ImageActions> & { cropping: boolean } {
    const { resolveMediaUrl } = useMediaResolver();
    const images = elements.filter((el): el is VectorImageElement => el.type === 'image');
    const cropped = images.filter((el) => el.crop !== '');
    const sole = elements.length === 1 ? images[0] : undefined;
    const sizes = useImageSizes((sole ? [sole] : cropped).flatMap((el) => resolveMediaUrl(el.mediaName) ?? []));
    const sizeOf = (el: VectorImageElement): ImageSize | null | undefined =>
        sizes.get(resolveMediaUrl(el.mediaName) ?? '');
    const canCrop = !!sole && !!resolveMediaUrl(sole.mediaName) && drawnCrop(sole, sizeOf(sole)) !== null;
    const cropping = canCrop && sole.id === croppingId;

    return {
        cropping,
        canCrop,
        onCrop: () => setCroppingId(sole && !cropping ? sole.id : null),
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
