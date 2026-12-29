// File › Page setup in Slides: the size every slide of the deck shares, a screen shape, a poster, a paper or a typed
// one, either way round. A writer picks one and Apply writes it to the deck, in pt as the deck stores it. A viewer sees
// the size with only a Close button.

import { cmText, mmToPt, PAPER_SIZES, ptToMm } from '@workspace/lib/docs/eigendoc';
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

// Google's screen shapes, 13.33 in wide as a new deck is.
const SCREEN_SIZES = [
    { name: 'Widescreen 16:9', width: ptToMm(960), height: ptToMm(540) },
    { name: 'Standard 4:3', width: ptToMm(960), height: ptToMm(720) },
    { name: 'Widescreen 16:10', width: ptToMm(960), height: ptToMm(600) },
];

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
function PageSetupForm({ page, canWrite, onPageChange }: PageSetupFormProps) {
    const stored = { width: ptToMm(page.slideWidth), height: ptToMm(page.slideHeight) };
    const [picked, setPicked] = useState<typeof stored | null>(null);
    const size = picked ?? stored;
    // Compared to 0.01 mm, since a paper's size is a float off the same page stored in pt.
    const changed =
        cmText(size.width, 3) !== cmText(stored.width, 3) || cmText(size.height, 3) !== cmText(stored.height, 3);

    return (
        <FormDialogForm
            submitLabel="Apply"
            changed={changed}
            readOnly={!canWrite}
            onSubmit={() => {
                if (!isPageSizeInRange(size, MIN_MM, MAX_MM)) return false;
                if (changed) onPageChange({ slideWidth: mmToPt(size.width), slideHeight: mmToPt(size.height) });
            }}
        >
            <PageSizeFields
                label="Slide size"
                size={size}
                onSizeChange={setPicked}
                presets={[...SCREEN_SIZES, ...POSTER_SIZES, ...PAPER_SIZES]}
                min={MIN_MM}
                max={MAX_MM}
                disabled={!canWrite}
            />
        </FormDialogForm>
    );
}
