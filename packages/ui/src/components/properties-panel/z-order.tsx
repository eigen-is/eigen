// Shared z-order ("Arrange") chrome. The WRITE stays with the host, over lib's `zOrderKeys`, so this
// module owns the UI only: the four Arrange buttons and the keyboard brackets. Each host folds its own
// gates into `enabled` and passes an `onApply` wired to its own reorder.

import type { HotkeyChord } from '@tanstack/react-hotkeys';
import { useHotkeys } from '@tanstack/react-hotkeys';
import type { ZOp } from '@workspace/lib/vector';
import { BringToFront, ChevronDown, ChevronUp, SendToBack } from 'lucide-react';
import { TooltipButton } from '../layout/toolbar/tooltip-button';

// Every z-order op's label and hotkey, front first as Google Slides' Order ▸ lists them. The hotkeys name the bracket
// keys by their place on the keyboard, because Shift turns what they type into a brace.
export const Z_ORDER_ROWS: readonly { op: ZOp; label: string; hotkey: HotkeyChord }[] = [
    { op: 'toFront', label: 'Bring to front', hotkey: 'Mod+Shift+[BracketRight]' },
    { op: 'forward', label: 'Bring forward', hotkey: 'Mod+[BracketRight]' },
    { op: 'backward', label: 'Send backward', hotkey: 'Mod+[BracketLeft]' },
    { op: 'toBack', label: 'Send to back', hotkey: 'Mod+Shift+[BracketLeft]' },
];

const BUTTON_ICONS = { toBack: SendToBack, backward: ChevronDown, forward: ChevronUp, toFront: BringToFront };

// The Arrange row, back to front. Presentational — the host owns what each op does.
export function ZOrderButtons({ onApply }: { onApply: (op: ZOp) => void }) {
    return (
        <div className="flex items-center gap-1">
            {Z_ORDER_ROWS.toReversed().map(({ op, label }) => (
                <TooltipButton
                    key={op}
                    className="h-7 w-7"
                    icon={BUTTON_ICONS[op]}
                    tooltipText={label}
                    onClick={() => onApply(op)}
                />
            ))}
        </div>
    );
}

// ⌘[ and ⌘] step the selection back and forward, and with Shift they send it all the way. The host folds its gates,
// such as whether the user may write and whether anything is selected, into `enabled`.
export function useZOrderHotkeys(enabled: boolean, onApply: (op: ZOp) => void): void {
    useHotkeys(
        Z_ORDER_ROWS.map(({ op, hotkey }) => ({ hotkey, callback: () => onApply(op) })),
        // A Mod key skips no input by default, so this opts in: a text editor has its own ⌘[.
        { enabled, ignoreInputs: true },
    );
}
