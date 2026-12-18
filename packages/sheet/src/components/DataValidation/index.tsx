// The data-validation dialog, opened from the Data menu: it edits a rule for a range, such as a drop-down list, a tick
// box or a number condition. It opens on the focus cell's rule, and Apply checks the draft and puts the rule on the
// range. A refused range or value keeps it open with the reason under the field. A grid button hands its place to the
// cell-range picker, which opens this dialog again with the draft and the picked range or list source.

import type { Rect } from '@workspace/lib/sheets/ops';
import { Checkbox } from '@workspace/ui/components/checkbox';
import { Field, FieldError, FieldLabel } from '@workspace/ui/components/field';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { Input } from '@workspace/ui/components/input';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@workspace/ui/components/input-group';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { OptionSelect } from '@workspace/ui/components/option-select';
import { TextField } from '@workspace/ui/components/text-field';
import { isEqual } from 'es-toolkit';
import { Trash2 } from 'lucide-react';
import type React from 'react';
import { useContext, useId, useState } from 'react';
import { WorkbookContext } from '../../context';
import { useDialog, useDialogProps } from '../../hooks/useDialog';
import type { Context, DataValidationDraft, RangeOrWholeAxis } from '../../state';
import {
    CHECKBOX_CHECKED_VALUE,
    CHECKBOX_UNCHECKED_VALUE,
    getCellDataValidation,
    NO_RANGE_MESSAGE,
    rangeLabel,
    validationRange,
    validationValueProblem,
} from '../../state';
import { removeValidation, setValidation } from '../../state/writers/rules';
import { CellRangeDialog, PickRangeButton } from '../CellRangeDialog';

const VALIDATION_TYPES = [
    { value: 'dropdown', label: 'Drop-down list' },
    { value: 'checkbox', label: 'Checkbox' },
    { value: 'number', label: 'Number' },
    { value: 'number_integer', label: 'Whole number' },
    { value: 'number_decimal', label: 'Decimal number' },
    { value: 'text_content', label: 'Text' },
    { value: 'text_length', label: 'Text length' },
    { value: 'date', label: 'Date' },
] as const;

const NUMBER_CONDITIONS = [
    { value: 'between', label: 'Between' },
    { value: 'notBetween', label: 'Not between' },
    { value: 'equal', label: 'Equal to' },
    { value: 'notEqualTo', label: 'Not equal to' },
    { value: 'moreThanThe', label: 'Greater than' },
    { value: 'lessThan', label: 'Less than' },
    { value: 'greaterOrEqualTo', label: 'Greater than or equal to' },
    { value: 'lessThanOrEqualTo', label: 'Less than or equal to' },
];

const DATE_CONDITIONS = [
    { value: 'between', label: 'Between' },
    { value: 'notBetween', label: 'Not between' },
    { value: 'equal', label: 'Equal to' },
    { value: 'notEqualTo', label: 'Not equal to' },
    { value: 'earlierThan', label: 'Earlier than' },
    { value: 'noEarlierThan', label: 'Not earlier than' },
    { value: 'laterThan', label: 'Later than' },
    { value: 'noLaterThan', label: 'Not later than' },
];

const TEXT_CONTENT_CONDITIONS = [
    { value: 'include', label: 'Includes' },
    { value: 'exclude', label: 'Does not include' },
    { value: 'equal', label: 'Equal to' },
];

// The condition and values a rule compares a cell with; a new rule starts on the first condition. A date box draws no
// placeholder.
const NUMBER = {
    conditions: NUMBER_CONDITIONS,
    input: 'number',
    name: 'Value',
    placeholder: 'Numeric value, such as 10',
};
const COMPARISONS: Partial<Record<DataValidationDraft['type'], typeof NUMBER>> = {
    number: NUMBER,
    number_integer: NUMBER,
    number_decimal: NUMBER,
    text_content: {
        conditions: TEXT_CONTENT_CONDITIONS,
        input: 'text',
        name: 'Text',
        placeholder: 'Enter the text',
    },
    text_length: NUMBER,
    date: { conditions: DATE_CONDITIONS, input: 'date', name: 'Date', placeholder: '' },
};

const HINT_TOGGLES = [
    { value: 'prohibitInput', label: 'Prohibit input when input data is invalid' },
    { value: 'hintShow', label: 'Show prompt when the cell is selected' },
] as const;

// Why Apply or Remove validation refused the draft: its range, or the values its condition compares against.
type Problem = { field: 'range' | 'value'; message: string };

// `reopened` is the rule as the user left it when the range picker took this dialog's place, and the rule the dialog
// first opened on, which tells whether anything changed.
type Reopened = { draft: DataValidationDraft; opened: DataValidationDraft };

export function DataValidation({ reopened }: { reopened?: Reopened }) {
    const { context, setContext } = useContext(WorkbookContext);
    const dialogProps = useDialogProps();
    const { showDialog, showNonModalDialog } = useDialog();
    const [opened] = useState(() => reopened?.opened ?? draftAtSelection(context));
    const [draft, setDraft] = useState(reopened?.draft ?? opened);
    const [problem, setProblem] = useState<Problem>();
    const id = useId();
    const problemId = `${id}-problem`;
    const comparison = COMPARISONS[draft.type];

    // A change to the draft takes back the message about it.
    const update = (change: Partial<DataValidationDraft>) => {
        setDraft((prev) => ({ ...prev, ...change }));
        setProblem(undefined);
    };

    const refused = problem?.field === 'value';
    const textInput = (field: 'value1' | 'value2' | 'hintValue', label: string) => ({
        'aria-label': label,
        'aria-invalid': refused,
        'aria-describedby': refused ? problemId : undefined,
        value: draft[field],
        onChange: (e: React.ChangeEvent<HTMLInputElement>) => update({ [field]: e.target.value }),
    });

    // The picker's Select opens this dialog again with the pick, and Cancel or Escape with the draft as it was.
    const pickRange = (field: 'rangeTxt' | 'value1') => {
        const reopen = (picked: string) =>
            showDialog(<DataValidation reopened={{ draft: { ...draft, [field]: picked }, opened }} />);
        const cancel = () => reopen(draft[field]);
        showNonModalDialog(
            <CellRangeDialog value={draft[field]} variant="validation" onConfirm={reopen} onCancel={cancel} />,
            { onEscape: cancel },
        );
    };

    const rangeOrRefuse = (): Rect | undefined => {
        const target = validationRange(context, draft.rangeTxt);
        if (!target) setProblem({ field: 'range', message: NO_RANGE_MESSAGE });
        return target && [target.row[0], target.column[0], target.row[1], target.column[1]];
    };

    const apply = () => {
        const target = rangeOrRefuse();
        if (!target) return false;
        const message = validationValueProblem(draft);
        if (message) {
            setProblem({ field: 'value', message });
            return false;
        }
        const { rangeTxt: _, ...rule } = draft;
        setContext((ctx, apply) => setValidation(ctx, apply, target, rule));
    };

    const remove = () => {
        const target = rangeOrRefuse();
        if (!target) return;
        setContext((ctx, apply) => removeValidation(ctx, apply, target));
        dialogProps.onOpenChange(false);
    };

    return (
        <FormDialog {...dialogProps} title="Data validation">
            <FormDialogForm
                submitLabel="Apply"
                changed={!isEqual(draft, opened)}
                onSubmit={apply}
                footerStart={<TooltipButton icon={Trash2} tooltipText="Remove validation" onClick={remove} />}
            >
                <TextField
                    label="Cell range"
                    spellCheck={false}
                    value={draft.rangeTxt}
                    onChange={(rangeTxt) => update({ rangeTxt })}
                    endAddon={<PickRangeButton label="Select cell range" onPick={() => pickRange('rangeTxt')} />}
                    error={problem?.field === 'range' && problem.message}
                />

                <Field>
                    <FieldLabel htmlFor={`${id}-type`}>Validation condition</FieldLabel>
                    <OptionSelect
                        id={`${id}-type`}
                        value={draft.type}
                        onChange={(type) => {
                            // A tick box arrives usable: the same TRUE/FALSE pair Insert → Tick box writes, so the
                            // two routes to a checkbox rule agree.
                            const isCheckbox = type === 'checkbox';
                            update({
                                type,
                                type2: COMPARISONS[type]?.conditions[0].value ?? '',
                                value1: isCheckbox ? CHECKBOX_CHECKED_VALUE : '',
                                value2: isCheckbox ? CHECKBOX_UNCHECKED_VALUE : '',
                            });
                        }}
                        options={VALIDATION_TYPES}
                        className="w-full"
                    />

                    {draft.type === 'dropdown' && (
                        <>
                            <InputGroup>
                                <InputGroupInput
                                    spellCheck={false}
                                    placeholder="Enter the options, separated by commas, such as 1,2,3,4,5"
                                    {...textInput('value1', 'Options')}
                                />
                                <InputGroupAddon align="inline-end">
                                    <PickRangeButton
                                        label="Select options from a range"
                                        onPick={() => pickRange('value1')}
                                    />
                                </InputGroupAddon>
                            </InputGroup>
                            <Field orientation="horizontal">
                                <Checkbox
                                    id={`${id}-multiple`}
                                    checked={draft.type2 === 'true'}
                                    onCheckedChange={(checked) => update({ type2: `${checked}` })}
                                />
                                <FieldLabel htmlFor={`${id}-multiple`}>Allow multiple selection</FieldLabel>
                            </Field>
                        </>
                    )}

                    {draft.type === 'checkbox' && (
                        <>
                            <div className="flex items-center gap-2">
                                <span className="text-sm shrink-0">Selected</span>
                                <Input placeholder="Enter a value" {...textInput('value1', 'Selected')} />
                            </div>
                            <div className="flex items-center gap-2">
                                <span className="text-sm shrink-0">Not selected</span>
                                <Input placeholder="Enter a value" {...textInput('value2', 'Not selected')} />
                            </div>
                        </>
                    )}

                    {comparison && (
                        <>
                            <OptionSelect
                                aria-label="Condition"
                                value={draft.type2}
                                onChange={(type2) => update({ type2, value1: '', value2: '' })}
                                options={comparison.conditions}
                                className="w-full"
                            />
                            {draft.type2 === 'between' || draft.type2 === 'notBetween' ? (
                                <div className="flex items-center gap-2">
                                    <Input
                                        type={comparison.input}
                                        placeholder="1"
                                        {...textInput('value1', `${comparison.name} 1`)}
                                    />
                                    <span className="text-sm">-</span>
                                    <Input
                                        type={comparison.input}
                                        placeholder="100"
                                        {...textInput('value2', `${comparison.name} 2`)}
                                    />
                                </div>
                            ) : (
                                <Input
                                    type={comparison.input}
                                    placeholder={comparison.placeholder}
                                    {...textInput('value1', comparison.name)}
                                />
                            )}
                        </>
                    )}
                    {refused && <FieldError id={problemId}>{problem.message}</FieldError>}
                </Field>

                {HINT_TOGGLES.map(({ value, label }) => (
                    <Field orientation="horizontal" key={value}>
                        <Checkbox
                            id={`${id}-${value}`}
                            checked={draft[value]}
                            onCheckedChange={() => update({ [value]: !draft[value] })}
                        />
                        <FieldLabel htmlFor={`${id}-${value}`}>{label}</FieldLabel>
                    </Field>
                ))}
                {draft.hintShow && (
                    <Input
                        placeholder="Enter the prompt shown when the cell is selected"
                        {...textInput('hintValue', 'Prompt')}
                    />
                )}
            </FormDialogForm>
        </FormDialog>
    );
}

// The draft the dialog opens on: the focus cell's rule, or a new list, over the selection. A column or row header's
// selection is named B:B or 2:2, so the rule covers the whole column or row.
function draftAtSelection(context: Context): DataValidationDraft {
    const last = context.selections?.at(-1);
    const named: RangeOrWholeAxis | undefined =
        last?.column_select && !last.row_select
            ? { row: [null, null], column: last.column }
            : last?.row_select && !last.column_select
              ? { row: last.row, column: [null, null] }
              : last;
    const rangeTxt = named ? rangeLabel(context, context.currentSheetId, named, context.currentSheetId) : '';
    const item =
        last?.row_focus != null && last.column_focus != null
            ? getCellDataValidation(context, last.row_focus, last.column_focus)
            : undefined;
    return {
        type: item?.type ?? 'dropdown',
        type2: item?.type2 ?? '',
        rangeTxt,
        value1: item?.value1 ?? '',
        value2: item?.value2 ?? '',
        prohibitInput: item?.prohibitInput ?? false,
        hintShow: item?.hintShow ?? false,
        hintValue: item?.hintValue ?? '',
    };
}
