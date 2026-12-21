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
import { useState } from 'react';
import { useWorkbook } from '../../context';
import { usePickingRange } from '../../hooks/usePickingRange';
import { badRangeError, typedRef } from '../../state';

type CellRangeDialogProps = {
    value: string;
    onConfirm: (rangeText: string) => void;
    onCancel: () => void;
};

export function CellRangeDialog({ value, onConfirm, onCancel }: CellRangeDialogProps) {
    const book = useWorkbook((c) => c.book);
    const currentSheetId = useWorkbook((c) => c.currentSheetId);
    const [rangeText, setRangeText] = useState(value);
    // Without a sheet of its own, as a link is followed from any sheet, so its text always names the sheet.
    usePickingRange({ picking: true, several: false, onPick: setRangeText });

    // Only a typed range can be malformed, never one picked on the grid.
    const error = badRangeError(rangeText, typedRef(book, rangeText, currentSheetId) !== undefined);

    return (
        <>
            <DialogHeader>
                <DialogTitle>Select cell range</DialogTitle>
            </DialogHeader>
            <FormShell
                className="flex flex-col gap-4"
                onSubmit={() => {
                    if (error) return false;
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
                    error={error}
                />
                <FormFooter pending={false} onCancel={onCancel} canSubmit={!!rangeText} submitLabel="Select" />
            </FormShell>
        </>
    );
}

// The grid button at the end of a range's field, which starts a pick.
export function PickRangeButton({ label, onPick }: { label: string; onPick: () => void }) {
    return (
        <InputGroupButton size="icon-xs" aria-label={label} onClick={onPick}>
            <Grid3x3 />
        </InputGroupButton>
    );
}
