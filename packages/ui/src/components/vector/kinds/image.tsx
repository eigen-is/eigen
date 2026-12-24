// The image's own rows of the canvas properties panel: its flips, how the picture fills its box, Crop image beside that,
// and Reset image. A cropped picture shows Cropped as its fit, which only a crop sets, and picking a fit takes the crop off.

import type { ObjectFit, VectorImageElement } from '@workspace/lib/vector';
import { OBJECT_FITS } from '@workspace/lib/vector';
import {
    CropImageIconButton,
    FlipRow,
    getMergedValue,
    MergedSelect,
    PropertySection,
    ResetImageButton,
} from '@workspace/ui/components/properties-panel';
import { useImageActions } from '../hooks/use-image-actions';
import type { KindPanelSectionProps } from './index';

const OBJECT_FIT_LABELS: Record<ObjectFit, string> = { fill: 'Stretch', contain: 'Fit', cover: 'Fill' };
const OBJECT_FIT_OPTIONS = OBJECT_FITS.map((value) => ({ value, label: OBJECT_FIT_LABELS[value] }));
const CROPPED_OPTIONS = [...OBJECT_FIT_OPTIONS, { value: 'cropped', label: 'Cropped', disabled: true } as const];

export function ImagePanelSection({
    elements,
    onChange,
    onChangeEach,
    croppingId,
    setCroppingId,
}: KindPanelSectionProps) {
    // The panel shows a kind's section only when every selected element is of that kind, so this only narrows.
    const images = elements.filter((el): el is VectorImageElement => el.type === 'image');
    const fit = getMergedValue(images, (el) => (el.crop ? 'cropped' : el.objectFit));
    const actions = useImageActions(images, onChangeEach, croppingId, setCroppingId);
    return (
        <PropertySection title="Image">
            <FlipRow onFlip={actions.onFlip} />
            <div className="flex items-center gap-1">
                <div className="flex-1 min-w-0">
                    <MergedSelect
                        label="Fit"
                        value={fit}
                        onChange={(picked) => picked !== 'cropped' && onChange({ objectFit: picked, crop: '' })}
                        options={fit === 'cropped' ? CROPPED_OPTIONS : OBJECT_FIT_OPTIONS}
                    />
                </div>
                <CropImageIconButton onCrop={actions.onCrop} disabled={!actions.canCrop} cropping={actions.cropping} />
            </div>
            <ResetImageButton onReset={actions.onReset} disabled={!actions.canReset} />
        </PropertySection>
    );
}
