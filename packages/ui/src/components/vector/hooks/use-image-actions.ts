// What Crop image, Flip and Reset image do to the canvas's selected pictures, for the right-click menu and the
// properties panel alike. The host passes its own write over the selection, which makes a flip or a reset one undo step,
// and the picture in crop mode, which a crop only starts or ends.

import { useMediaResolver } from '@workspace/lib/drive';
import type { ImageSize, VectorElement, VectorElementPatch, VectorImageElement } from '@workspace/lib/vector';
import { drawnCrop, flipImage, isReshaped, uncroppedFrame } from '@workspace/lib/vector';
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
    const sole = elements.length === 1 ? images[0] : undefined;
    const sizes = useImageSizes(images.flatMap((el) => resolveMediaUrl(el.mediaName) ?? []));
    const sizeOf = (el: VectorImageElement): ImageSize | null | undefined =>
        sizes.get(resolveMediaUrl(el.mediaName) ?? '');
    const resetOf = (el: VectorImageElement): VectorElementPatch | null => {
        const size = sizeOf(el);
        return size && isReshaped(el, size) ? { crop: '', ...uncroppedFrame(el, size) } : null;
    };
    const canCrop = !!sole && !!resolveMediaUrl(sole.mediaName) && drawnCrop(sole, sizeOf(sole)) !== null;
    const cropping = canCrop && sole.id === croppingId;

    return {
        cropping,
        canCrop,
        onCrop: () => setCroppingId(sole && !cropping ? sole.id : null),
        onFlip: (axis) => changeEach((el) => (el.type === 'image' ? flipImage(el, axis) : {})),
        // Never half of them: a cropped picture without a size can't be reset.
        canReset: images.some(resetOf) && images.every((el) => !el.crop || sizeOf(el)),
        onReset: () => changeEach((el) => (el.type === 'image' && resetOf(el)) || {}),
    };
}
