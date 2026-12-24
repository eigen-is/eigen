// The Image section of the selected image's properties panel: Flip, Crop image and Reset image, as the Docs panel
// orders them. The host mounts it in the Workbook's right slot, inside the selected object's panel, for an editor only.

import { CropImageButton, FlipRow, PropertySection, ResetImageButton } from '@workspace/ui/components/properties-panel';
import { useSelectedImageActions } from '../FloatingObjects/use-image-actions';

export function ImagePanelSection() {
    const actions = useSelectedImageActions();
    if (!actions) return null;
    const { onCrop, canCrop, cropSrc, onFlip, onReset, canReset } = actions;
    return (
        <PropertySection title="Image">
            <FlipRow onFlip={onFlip} />
            {onCrop && <CropImageButton onCrop={onCrop} disabled={!canCrop} cropping={cropSrc !== undefined} />}
            <ResetImageButton onReset={onReset} disabled={!canReset} />
        </PropertySection>
    );
}
