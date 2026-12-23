// The image's own row of the canvas properties panel: how the picture fills its box. A cropped picture shows Cropped
// there, which only a crop sets, and picking a fit takes the crop off.

import type { ObjectFit, VectorImageElement } from '@workspace/lib/vector';
import { OBJECT_FITS } from '@workspace/lib/vector';
import { getMergedValue, MergedSelect, PropertySection } from '@workspace/ui/components/properties-panel';
import type { KindPanelSectionProps } from './index';

const OBJECT_FIT_LABELS: Record<ObjectFit, string> = { fill: 'Stretch', contain: 'Fit', cover: 'Fill' };
const OBJECT_FIT_OPTIONS = OBJECT_FITS.map((value) => ({ value, label: OBJECT_FIT_LABELS[value] }));
const CROPPED_OPTIONS = [{ value: 'cropped', label: 'Cropped', disabled: true } as const, ...OBJECT_FIT_OPTIONS];

export function ImagePanelSection({ elements, onChange }: KindPanelSectionProps) {
    // The panel shows a kind's section only when every selected element is of that kind, so this only narrows.
    const images = elements.filter((el): el is VectorImageElement => el.type === 'image');
    const fit = getMergedValue(images, (el) => (el.crop ? 'cropped' : el.objectFit));
    return (
        <PropertySection title="Image">
            <MergedSelect
                label="Fit"
                value={fit}
                onChange={(picked) => picked !== 'cropped' && onChange({ objectFit: picked, crop: '' })}
                options={fit === 'cropped' ? CROPPED_OPTIONS : OBJECT_FIT_OPTIONS}
            />
        </PropertySection>
    );
}
