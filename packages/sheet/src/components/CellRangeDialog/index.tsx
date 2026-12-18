// The range picker: a small dialog that names the range selected on the grid, for a link to use. It opens in the slot's
// non-modal shell, so the grid stays usable to pick on, and its field follows the selection. Its opener decides what
// Select and Cancel do, such as opening its own dialog again with the pick. Its form takes Enter and Cmd+Enter as a
// dialog form does, and Select waits until there is a range. PickRangeButton is the button in a range's field, such as
// the link dialog's or a rule's, that starts a pick.

import { DialogHeader, DialogTitle } from '@workspace/ui/components/dialog';
import { FormFooter } from '@workspace/ui/components/form-dialog';
import { FormShell } from '@workspace/ui/components/form-shell';
import { InputGroupButton } from '@workspace/ui/components/input-group';
import { TextField } from '@workspace/ui/components/text-field';
import { Grid3x3 } from 'lucide-react';
import { useContext, useEffect, useRef, useState } from 'react';
import { WorkbookContext } from '../../context';
import { usePickingRange } from '../../hooks/usePickingRange';
import { isLinkValid, rangeLabel } from '../../state';

type CellRangeDialogProps = {
    value: string;
    onConfirm: (rangeText: string) => void;
    onCancel: () => void;
};

export function CellRangeDialog({ value, onConfirm, onCancel }: CellRangeDialogProps) {
    const { context } = useContext(WorkbookContext);
    const [rangeText, setRangeText] = useState(value);
    usePickingRange(true);

    // Only a typed range can be malformed, never one picked on the grid.
    const validity = isLinkValid('cellrange', rangeText);

    // The picker opens on the stored range, such as an existing link's. The sync below skips its mount pass, which
    // would overwrite that with the grid's selection before the user picks anything.
    const skipFirstSync = useRef(true);

    // biome-ignore lint/correctness/useExhaustiveDependencies: only re-syncs when the selection changes; rangeLabel reads `context` directly
    useEffect(() => {
        if (skipFirstSync.current) {
            skipFirstSync.current = false;
            return;
        }
        if (!context.selections) return;
        const range = context.selections[context.selections.length - 1];
        // A link is followed from any sheet, so its text always names the sheet.
        setRangeText(rangeLabel(context, context.currentSheetId, range, ''));
    }, [context.selections]);

    return (
        <>
            <DialogHeader>
                <DialogTitle>Select cell range</DialogTitle>
            </DialogHeader>
            <FormShell
                className="flex flex-col gap-4"
                onSubmit={() => {
                    if (!validity.isValid) return false;
                    onConfirm(rangeText);
                }}
            >
                <TextField
                    label="Cell range"
                    labelClassName="sr-only"
                    spellCheck={false}
                    placeholder="Select cells using the cursor or enter directly"
                    value={rangeText}
                    onChange={setRangeText}
                    error={validity.tooltip}
                />
                <FormFooter pending={false} onCancel={onCancel} canSubmit={!!rangeText} submitLabel="Select" />
            </FormShell>
        </>
    );
}

// The grid button at the end of a range's field, which calls for the picker.
export function PickRangeButton({ label, onPick }: { label: string; onPick: () => void }) {
    return (
        <InputGroupButton size="icon-xs" aria-label={label} onClick={onPick}>
            <Grid3x3 />
        </InputGroupButton>
    );
}
