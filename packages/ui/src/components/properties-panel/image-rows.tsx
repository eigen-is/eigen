// The rows of a panel's Image section that edit a picture itself, one look for every app with pictures, such as Slides.
// They are apart, so a host can put its own rows between them. The host owns what each does.

import type { FlipAxis } from '@workspace/lib/vector';
import { FlipHorizontal, FlipVertical, RotateCcw } from 'lucide-react';
import { Button } from '../button';
import { TooltipButton } from '../layout/toolbar/tooltip-button';
import { PropertyRow } from './properties-panel';

export function FlipRow({ onFlip }: { onFlip: (axis: FlipAxis) => void }) {
    return (
        <PropertyRow label="Flip">
            <div className="flex items-center gap-1">
                <TooltipButton
                    className="h-7 w-7"
                    icon={FlipHorizontal}
                    tooltipText="Flip horizontally"
                    onClick={() => onFlip('horizontal')}
                />
                <TooltipButton
                    className="h-7 w-7"
                    icon={FlipVertical}
                    tooltipText="Flip vertically"
                    onClick={() => onFlip('vertical')}
                />
            </div>
        </PropertyRow>
    );
}

export function ResetImageButton({ onReset, disabled }: { onReset: () => void; disabled: boolean }) {
    return (
        <Button variant="outline" size="sm" className="w-full" onClick={onReset} disabled={disabled}>
            <RotateCcw /> Reset image
        </Button>
    );
}
