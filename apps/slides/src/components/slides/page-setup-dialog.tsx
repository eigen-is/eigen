// File › Page setup in Slides: the size every slide of the deck shares, a screen shape, a poster, a paper or a typed
// one, either way round. A writer picks one and Apply writes it to the deck, in pt as the deck stores it. A viewer sees
// the size with only a Close button.

import { mmToPt, PAPER_SIZES, ptToMm } from '@workspace/lib/docs/eigendoc';
import type { SlidePage } from '@workspace/lib/vector';
import { MAX_SLIDE_SIDE, MIN_SLIDE_SIDE } from '@workspace/lib/vector';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { isPageSizeInRange, PageSizeFields } from '@workspace/ui/components/page-size-fields';
import { useState } from 'react';

type PageSetupFormProps = {
    page: SlidePage;
    canWrite: boolean;
    onPageChange: (page: SlidePage) => void;
};

type PageSetupDialogProps = PageSetupFormProps & {
    open: boolean;
    onOpenChange: (open: boolean) => void;
};

const POSTER_SIZES = [
    { name: 'A0', width: 841, height: 1189 },
    { name: 'A1', width: 594, height: 841 },
    { name: 'A2', width: 420, height: 594 },
    { name: '18 × 24 in', width: 457.2, height: 609.6 },
    { name: '24 × 36 in', width: 609.6, height: 914.4 },
];

const MIN_MM = ptToMm(MIN_SLIDE_SIDE);
const MAX_MM = ptToMm(MAX_SLIDE_SIDE);

export function PageSetupDialog({ open, onOpenChange, ...form }: PageSetupDialogProps) {
    return (
        <FormDialog open={open} onOpenChange={onOpenChange} title="Page setup">
            <PageSetupForm {...form} />
        </FormDialog>
    );
}

// Until the user changes something, it shows the deck's page as it is now, a peer's change included.
function PageSetupForm({ page: stored, canWrite, onPageChange }: PageSetupFormProps) {
    const [picked, setPicked] = useState<SlidePage | null>(null);
    const page = picked ?? stored;
    const size = { width: ptToMm(page.slideWidth), height: ptToMm(page.slideHeight) };
    const changed = !samePage(page, stored);

    // A side that only moved or stayed keeps its exact pt, which a trip through mm would shift by a float.
    const sidePt = (mm: number) => {
        if (mm === size.width) return page.slideWidth;
        if (mm === size.height) return page.slideHeight;
        return mmToPt(mm);
    };

    return (
        <FormDialogForm
            submitLabel="Apply"
            changed={changed}
            readOnly={!canWrite}
            onSubmit={() => {
                if (!isPageSizeInRange(size, MIN_MM, MAX_MM)) return false;
                if (changed) onPageChange(page);
            }}
        >
            <PageSizeFields
                label="Slide size"
                size={size}
                onSizeChange={({ width, height }) =>
                    setPicked({ slideWidth: sidePt(width), slideHeight: sidePt(height) })
                }
                presets={[...screenShapes(stored), ...POSTER_SIZES, ...PAPER_SIZES]}
                min={MIN_MM}
                max={MAX_MM}
                disabled={!canWrite}
            />
        </FormDialogForm>
    );
}

// Google's screen shapes at the deck's own long side, so a landscape deck that switches shape keeps its width and its
// text sizes. A deck too small for a 16:9 short side takes the least one that fits.
function screenShapes({ slideWidth, slideHeight }: SlidePage) {
    const width = ptToMm(Math.max(slideWidth, slideHeight, (MIN_SLIDE_SIDE * 16) / 9));
    return [
        { name: 'Widescreen 16:9', width, height: (width * 9) / 16 },
        { name: 'Standard 4:3', width, height: (width * 3) / 4 },
        { name: 'Widescreen 16:10', width, height: (width * 10) / 16 },
    ];
}

// Far less than the 0.01 cm a field steps by, and more than the float a trip through mm adds.
const SAME_PT = 0.01;

function samePage(a: SlidePage, b: SlidePage): boolean {
    return Math.abs(a.slideWidth - b.slideWidth) <= SAME_PT && Math.abs(a.slideHeight - b.slideHeight) <= SAME_PT;
}
