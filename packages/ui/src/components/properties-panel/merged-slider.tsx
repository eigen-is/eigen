// A slider of a properties panel with the number it sets beside it, such as an object's opacity: the slider for a drag or
// the arrow keys, the number for an exact value. Over a mixed selection the thumb rests at the minimum with no filled
// range, the number shows '—', and the first edit sets every selected object.

import { Slider } from '@workspace/ui/components/slider';
import { cn } from '@workspace/ui/lib/utils';
import { useCallback } from 'react';
import { MergedNumberInput } from './merged-number-input';
import type { MergedValue } from './merged-value';
import { isMixed } from './merged-value';
import { usePropertyRowName } from './properties-panel';
import { useHeldGesture } from './property-gesture';

type MergedSliderProps = {
    value: MergedValue<number>;
    // The write itself; the gesture around it decides the undo step.
    onChange: (v: number) => void;
    min: number;
    max: number;
    step?: number;
};

export function MergedSlider({ value, onChange, min, max, step = 1 }: MergedSliderProps) {
    const name = usePropertyRowName();
    const mixed = isMixed(value);
    // A drag writes on every frame, so one gesture holds until its end and the drag is one undo step. Radix commits only
    // a changed value, so the pointer-up closes a drag that ended where it started.
    const { hold, end: endGesture } = useHeldGesture();
    const write = useCallback(
        (v: number) => {
            hold();
            onChange(v);
        },
        [hold, onChange],
    );

    return (
        // React's onBlur bubbles, so one handler on the row ends the gesture of either control.
        <div className="flex items-center gap-2 h-7" onBlur={endGesture}>
            <Slider
                aria-label={name}
                value={[mixed || value === undefined ? min : value]}
                min={min}
                max={max}
                step={step}
                data-mixed={mixed ? '' : undefined}
                className={cn('flex-1', mixed && '[&_[data-slot=slider-range]]:opacity-0')}
                onValueChange={([v]) => write(v)}
                onValueCommit={endGesture}
                onPointerUp={endGesture}
                onPointerCancel={endGesture}
            />
            {/* Wide enough for "100" at the panel's 14px input text, with px-2 rather than the
                default px-3 so the slider keeps most of the row. */}
            <div className="w-16 shrink-0">
                <MergedNumberInput value={value} onChange={onChange} min={min} max={max} step={step} className="px-2" />
            </div>
        </div>
    );
}
