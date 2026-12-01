// The Custom sort dialog, opened from the Data menu: it sorts the selected range by one of its columns, ascending or
// descending, and by more columns added under it, each ordering the rows the ones above tie, as Google Sheets does.
// With Data has a header row ticked, the Sort by choices take their names from the range's first row, which stays.

import { columnIndexToLabel } from '@workspace/lib/sheets';
import { Button } from '@workspace/ui/components/button';
import { Checkbox } from '@workspace/ui/components/checkbox';
import { Field, FieldLabel } from '@workspace/ui/components/field';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { Label } from '@workspace/ui/components/label';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { RadioGroup, RadioGroupItem } from '@workspace/ui/components/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select';
import { Plus, X } from 'lucide-react';
import { useContext, useId, useState } from 'react';
import { WorkbookContext } from '../../context';
import { toA1 } from '../../engine/a1-notation';
import type { SortKey } from '../../engine/book/derive';
import { useDialogProps } from '../../hooks/useDialog';
import type { Selection } from '../../state';
import { clipToUsedExtent, scalarText } from '../../state';
import { sortRange } from '../../state/writers/data';

// `selection` is the one range selected as the dialog opened, which the sort sorts.
export function CustomSort({ selection }: { selection: Selection }) {
    const { context, setContext } = useContext(WorkbookContext);
    const dialogProps = useDialogProps();
    const id = useId();
    const [hasHeaderRow, setHasHeaderRow] = useState(false);
    // Each key's column as its position in the range, first key first. A row's `id` keys it as rows are removed: a new
    // row's is one past the last's.
    const [keys, setKeys] = useState<(SortKey & { id: number })[]>([{ id: 0, column: 0, ascending: true }]);
    const setKey = (at: number, change: Partial<SortKey>) =>
        setKeys((before) => before.map((key, index) => (index === at ? { ...key, ...change } : key)));

    // A whole-row selection spans every column of the sheet. Only the ones up to the last that holds data are worth
    // sorting by, and the rest would be thousands of empty choices.
    const [range] = clipToUsedExtent(context, [selection]);
    const {
        row: [rowStart],
        column: [columnStart, columnEnd],
    } = range;

    const sheet = context.book.sheet(context.currentSheetId);
    const columns: { offset: number; label: string }[] = [];
    for (let c = columnStart; c <= columnEnd; c += 1) {
        const letter = columnIndexToLabel(c);
        // A format that shows nothing, such as ;;;, leaves the header its value.
        const header = hasHeaderRow && sheet && (sheet.display(rowStart, c) || scalarText(sheet, rowStart, c));
        columns.push({ offset: c - columnStart, label: hasHeaderRow ? header || `Column ${letter}` : letter });
    }

    return (
        <FormDialog {...dialogProps} title="Custom sort" size="sm">
            <FormDialogForm
                submitLabel="Sort"
                changed={hasHeaderRow || keys.length > 1 || keys[0].column !== 0 || !keys[0].ascending}
                onSubmit={() =>
                    setContext((ctx, _, derive) => {
                        const { row, column } = selection;
                        const byColumn = keys.map((key) => ({
                            column: columnStart + key.column,
                            ascending: key.ascending,
                        }));
                        sortRange(ctx, derive, [row[0], column[0], row[1], column[1]], byColumn, hasHeaderRow);
                    })
                }
            >
                <p className="text-sm">
                    Sort range from {toA1(range.row[0], columnStart)} to {toA1(range.row[1], columnEnd)}
                </p>

                <Field orientation="horizontal">
                    <Checkbox
                        id={`${id}-header`}
                        checked={hasHeaderRow}
                        onCheckedChange={(v) => setHasHeaderRow(v === true)}
                    />
                    <FieldLabel htmlFor={`${id}-header`}>Data has a header row</FieldLabel>
                </Field>

                {keys.map(({ id: key, column, ascending }, at) => (
                    <div className="flex items-center gap-4" key={key}>
                        <div className="flex items-center gap-2 flex-1">
                            <FieldLabel htmlFor={`${id}-column-${at}`} className="shrink-0">
                                {at === 0 ? 'Sort by' : 'Then by'}
                            </FieldLabel>
                            <Select value={String(column)} onValueChange={(v) => setKey(at, { column: Number(v) })}>
                                <SelectTrigger id={`${id}-column-${at}`} className="w-full">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {columns.map(({ offset, label }) => (
                                        <SelectItem value={String(offset)} key={offset}>
                                            {label}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                        <RadioGroup
                            value={ascending ? 'asc' : 'desc'}
                            onValueChange={(v) => setKey(at, { ascending: v === 'asc' })}
                            className="gap-1.5"
                        >
                            <Label className="flex items-center gap-1.5">
                                <RadioGroupItem value="asc" />
                                Ascending
                            </Label>
                            <Label className="flex items-center gap-1.5">
                                <RadioGroupItem value="desc" />
                                Descending
                            </Label>
                        </RadioGroup>
                        {at > 0 && (
                            <TooltipButton
                                icon={X}
                                tooltipText="Remove sort column"
                                onClick={() => setKeys((before) => before.filter((_, index) => index !== at))}
                            />
                        )}
                    </div>
                ))}
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="self-start"
                    onClick={() =>
                        setKeys((before) => [
                            ...before,
                            { id: (before.at(-1)?.id ?? 0) + 1, column: 0, ascending: true },
                        ])
                    }
                >
                    <Plus className="size-4" />
                    Add another sort column
                </Button>
            </FormDialogForm>
        </FormDialog>
    );
}
