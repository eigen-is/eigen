// A rule's range as a text field that can also be filled on the grid. From the moment it has the focus it follows the
// selection, until the focus or a press goes anywhere but the field, the grid and the sheet tabs, such as to the find
// bar, which selects its matches. A field of several ranges takes only those of its rule's sheet, and a field of one
// takes the last and names another sheet. A phone has no grid beside its panel, so there it only types.

import { useLayout } from '@workspace/ui/components/layout/app';
import { TextField } from '@workspace/ui/components/text-field';
import { cn } from '@workspace/ui/lib/utils';
import { useEffect, useRef, useState } from 'react';
import { usePickingRange } from '../../hooks/usePickingRange';
import { PickRangeButton } from '../CellRangeDialog';

// The grid with its headers and its cell input, and the sheet tabs under it.
const GRID_AND_TABS = '.sheet-overlay, .app-statusbar';

type RangeFieldProps = {
    label: string;
    value: string;
    onChange: (text: string) => void;
    problem?: string;
    // The sheet the rule is on, which the grid may have left.
    sheetId: string;
    several: boolean;
    // A hidden panel's field picks nothing, and goes on once it is back.
    hidden: boolean;
};

export function RangeField({ label, value, onChange, problem, sheetId, several, hidden }: RangeFieldProps) {
    const { isMobile } = useLayout();
    const [active, setActive] = useState(false);
    const fieldRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const picking = active && !hidden && !isMobile;
    usePickingRange({ picking, sheetId, several, onPick: onChange });

    useEffect(() => {
        if (!picking) return;
        const onTaken = ({ target }: Event) => {
            if (!(target instanceof Element) || target.closest(GRID_AND_TABS)) return;
            if (!fieldRef.current?.contains(target)) setActive(false);
        };
        // Captured, so this field has ended its pick before a second range field starts one on the same event.
        document.addEventListener('focusin', onTaken, true);
        document.addEventListener('pointerdown', onTaken, true);
        return () => {
            document.removeEventListener('focusin', onTaken, true);
            document.removeEventListener('pointerdown', onTaken, true);
        };
    }, [picking]);

    return (
        // A press too, as one elsewhere, such as on a scrollbar, may have ended the pick and left the focus here.
        <div ref={fieldRef} onFocus={() => setActive(true)} onPointerDown={() => setActive(true)}>
            <TextField
                ref={inputRef}
                label={label}
                value={value}
                onChange={onChange}
                problem={problem}
                spellCheck={false}
                // Always there, as a hint that goes on the press that ends the pick would move what was pressed.
                description={!isMobile && 'Click here, then drag on the grid'}
                // The ring stays on while the focus is on the grid.
                className={cn(
                    picking &&
                        '[&_[data-slot=input-group]]:border-ring [&_[data-slot=input-group]]:ring-[3px] [&_[data-slot=input-group]]:ring-ring/50',
                )}
                endAddon={
                    !isMobile && <PickRangeButton label="Select cell range" onPick={() => inputRef.current?.focus()} />
                }
            />
        </div>
    );
}
