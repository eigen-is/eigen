// The Row height and Column width dialog, opened from a row or column header's menu. It sets every selected row or
// column to one size in pixels, and opens on their size when they all share one. A size the engine can't take says
// why under the field as it is typed, and an empty one once Apply is pressed.

import { MAX_LINE_SIZE } from '@workspace/lib/sheets/limits';
import { wholeNumberProblem } from '@workspace/lib/validation';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { NumberField } from '@workspace/ui/components/number-field';
import { useContext, useState } from 'react';
import { WorkbookContext } from '../../context';
import { useDialogProps } from '../../hooks/useDialog';
import type { Axis } from '../../state';
import { resizeLines } from '../../state/writers/layout';

export function ResizeDialog({ mode }: { mode: Axis }) {
    const { getContext, setContext } = useContext(WorkbookContext);
    const dialogProps = useDialogProps();
    const isRow = mode === 'row';

    // The size every selected row or column shares, else NaN, an empty field.
    const [opened] = useState(() => {
        const ctx = getContext();
        const sheet = ctx.book.sheet(ctx.currentSheetId);
        const fallback = isRow ? ctx.defaultrowlen : ctx.defaultcollen;
        const sizes = new Set<number>();
        for (const s of ctx.selections ?? []) {
            const [start, end] = isRow ? s.row : s.column;
            for (let i = start; i <= end; i += 1)
                sizes.add((isRow ? sheet?.row(i) : sheet?.column(i))?.size ?? fallback);
        }
        const [size] = sizes;
        return sizes.size === 1 ? size : Number.NaN;
    });
    const [size, setSize] = useState(opened);
    const problem = wholeNumberProblem(size, 1, MAX_LINE_SIZE[mode]);

    const apply = () => {
        if (problem) return false;
        setContext((draftCtx, apply) => resizeLines(draftCtx, apply, isRow, size));
    };

    return (
        <FormDialog {...dialogProps} title={isRow ? 'Row height' : 'Column width'}>
            <FormDialogForm submitLabel="Apply" changed={!Object.is(size, opened)} onSubmit={apply}>
                <NumberField
                    label={isRow ? 'Row height in pixels' : 'Column width in pixels'}
                    min={1}
                    max={MAX_LINE_SIZE[mode]}
                    value={size}
                    onChange={setSize}
                    problem={problem}
                />
            </FormDialogForm>
        </FormDialog>
    );
}
