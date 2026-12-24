// The Image section of the selected image's properties panel: Crop image, Flip and Reset image, as Slides and Vector
// show them. The host mounts it in the Workbook's right slot, inside the selected object's panel, for an editor only.

import { CropImageButton, FlipRow, PropertySection, ResetImageButton } from '@workspace/ui/components/properties-panel';
import { useSelectedImageActions } from '../FloatingObjects/use-image-actions';

export function ImagePanelSection() {
    const actions = useSelectedImageActions();
    if (!actions) return null;
    const { onCrop, canCrop, cropSrc, onFlip, onReset, canReset } = actions;
    return (
        <PropertySection title="Image">
            {onCrop && <CropImageButton onCrop={onCrop} disabled={!canCrop} cropping={cropSrc !== undefined} />}
            <FlipRow onFlip={onFlip} />
            <ResetImageButton onReset={onReset} disabled={!canReset} />
        </PropertySection>
    );
}
