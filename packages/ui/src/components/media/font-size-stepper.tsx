// The font size control of a formatting toolbar, such as the docs and sheets toolbars: a box between a
// minus and a plus button. The buttons step the size, and the box applies a typed size on Enter or blur
// and drops it on Escape.

import { readFontSize } from '@workspace/lib/constants/fonts';
import { Minus, Plus } from 'lucide-react';
import { useRef, useState } from 'react';
import { TooltipButton } from '../layout/toolbar/tooltip-button';

type FontSizeStepperProps = {
    // None for a selection of mixed sizes, which shows an empty box, as Google's does.
    value: number | undefined;
    onChange: (size: number) => void;
    onStep: (by: 1 | -1) => void;
    // Takes the focus back, such as into the document, as the box blurs with nowhere else to go.
    returnFocus?: (event: Event) => void;
};

// Google Docs' and Sheets' "− [11] +", as narrow as theirs: a 32px box between 24px buttons.
export function FontSizeStepper({ value, onChange, onStep, returnFocus }: FontSizeStepperProps) {
    const shown = value === undefined ? '' : String(value);
    // What is typed in the box, none while nobody types, so the box follows the selection. A step drops it.
    const [draft, setDraft] = useState<string | null>(null);
    // Escape blurs too, and that blur's handler still holds the typed draft.
    const escaped = useRef(false);

    const step = (by: 1 | -1) => {
        setDraft(null);
        onStep(by);
    };

    const commit = () => {
        const size = escaped.current || !draft?.trim() ? undefined : readFontSize(Number(draft));
        escaped.current = false;
        setDraft(null);
        if (size !== undefined && size !== value) onChange(size);
    };

    return (
        <div
            className="flex items-center"
            onBlur={(e) => {
                if (!e.relatedTarget) returnFocus?.(e.nativeEvent);
            }}
        >
            <TooltipButton
                icon={Minus}
                tooltipText="Decrease font size"
                className="h-6 w-6"
                preventFocusLoss
                onClick={() => step(-1)}
            />
            <input
                value={draft ?? shown}
                inputMode="decimal"
                aria-label="Font size"
                className="h-6 w-8 rounded-md border border-input bg-background px-0 text-center text-xs tabular-nums focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commit}
                onKeyDown={(e) => {
                    // The keys typed here are not the editor's around it. The blur applies the size and may focus an
                    // editor, where Enter's own action would type a line break over the selection.
                    e.stopPropagation();
                    if (e.key === 'Escape') escaped.current = true;
                    if (e.key === 'Enter') e.preventDefault();
                    if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
                }}
            />
            <TooltipButton
                icon={Plus}
                tooltipText="Increase font size"
                className="h-6 w-6"
                preventFocusLoss
                onClick={() => step(1)}
            />
        </div>
    );
}
