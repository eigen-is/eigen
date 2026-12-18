// A rule's range as a text field that can also be filled on the grid. From the moment it has the focus, or at once when
// it starts active, it follows the selection, until the focus or a press goes anywhere but the field, the grid and the
// sheet tabs, such as to the find bar, whose matches are selected too. A field of several ranges takes only those of
// its rule's sheet, and a field of one takes the last and names another sheet. A phone has no grid beside its panel, so
// there it only types.

import { useLayout } from '@workspace/ui/components/layout/app';
import { TextField } from '@workspace/ui/components/text-field';
import { cn } from '@workspace/ui/lib/utils';
import { useContext, useEffect, useRef, useState } from 'react';
import { WorkbookContext } from '../../context';
import { usePickingRange } from '../../hooks/usePickingRange';
import { selectionText } from '../../state';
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
    startsActive?: boolean;
    // A hidden panel's field picks nothing, and goes on once it is back.
    hidden: boolean;
};

export function RangeField({
    label,
    value,
    onChange,
    problem,
    sheetId,
    several,
    startsActive = false,
    hidden,
}: RangeFieldProps) {
    const { context } = useContext(WorkbookContext);
    const { currentSheetId, selectionActive: pressed } = context;
    const { isMobile } = useLayout();
    const [active, setActive] = useState(startsActive);
    const fieldRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const picking = active && !hidden && !isMobile;
    usePickingRange(picking);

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

    // By its text, as a peer's edit can give the same selection a new object.
    const text = selectionText(context, sheetId, several);
    const seen = useRef({ text, pressed, sheet: currentSheetId });
    useEffect(() => {
        if (several && currentSheetId !== sheetId) return;
        const before = seen.current;
        seen.current = { text, pressed, sheet: currentSheetId };
        // A press on the cells already selected changes no text, but picks them all the same.
        const picked = text !== before.text || (pressed && !before.pressed);
        // A sheet that opens brings its old selection along, which is no pick.
        if (picking && text && picked && currentSheetId === before.sheet) onChange(text);
    }, [several, currentSheetId, sheetId, text, pressed, picking, onChange]);

    return (
        <div ref={fieldRef} onFocus={() => setActive(true)}>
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
