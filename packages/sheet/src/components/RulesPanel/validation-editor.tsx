// The editor of one data-validation rule, a new one or one the sheet holds, in the rule panel's form. It shows the
// fields of the rule's type, such as a drop-down's options or a number's condition, and what happens to a value that
// doesn't fit. A new rule starts as a drop-down of what its cells hold, which follows its range until an option is
// typed. A field nobody touched follows the stored rule. A notice counts the cells that don't fit and walks through
// them. Done writes the rule as one edit, which also takes its cells out of the sheet's other validation rules.

import type { DataValidationRule } from '@workspace/lib/sheets';
import { MAX_HELP_TEXT, MAX_SHORT_TEXT } from '@workspace/lib/sheets/limits';
import type { Rect, ValidationRecord } from '@workspace/lib/sheets/ops';
import { useFollowedFields } from '@workspace/lib/use-followed-fields';
import { Button } from '@workspace/ui/components/button';
import { Checkbox } from '@workspace/ui/components/checkbox';
import { Field, FieldError, FieldLabel, FieldTitle } from '@workspace/ui/components/field';
import { useFormSubmitted } from '@workspace/ui/components/form-shell';
import { Input } from '@workspace/ui/components/input';
import { OptionSelect } from '@workspace/ui/components/option-select';
import { RadioGroup, RadioGroupItem } from '@workspace/ui/components/radio-group';
import { NO_AUTOFILL, TextField } from '@workspace/ui/components/text-field';
import { cn } from '@workspace/ui/lib/utils';
import { isEqual, upperFirst } from 'es-toolkit';
import { useContext, useDeferredValue, useId, useMemo, useState } from 'react';
import { WorkbookContext } from '../../context';
import type { Context, RuleProblem, ValidationDraft } from '../../state';
import {
    byRow,
    CHECKBOX_CHECKED_VALUE,
    CHECKBOX_UNCHECKED_VALUE,
    CONDITION_NAMES,
    cellOptions,
    cellSelection,
    centerCellInView,
    changeSheet,
    DATE_CONDITION_NAMES,
    isBetween,
    misfits,
    newValidationDraft,
    reachView,
    ruleRanges,
    selectionText,
    TEXT_CONDITION_NAMES,
    validationDraft,
    validationRule,
} from '../../state';
import { saveValidation } from '../../state/writers/rules';
import { OptionsField } from './options-field';
import { RangeField } from './range-field';
import type { RuleFormHost } from './rule-form';
import { RuleForm } from './rule-form';
import { VALIDATION_TYPES } from './rule-summary';

const CRITERIA = Object.entries(VALIDATION_TYPES).flatMap(([value, { label }]) =>
    value === 'list'
        ? [
              { value, label },
              { value: 'range', label: 'Drop-down (from a range)' },
          ]
        : [{ value, label }],
);

type Comparison = {
    conditions: readonly { value: string; label: string }[];
    input: 'number' | 'text' | 'date';
    // The name of the one value, and of the two a range takes.
    names: readonly [one: string, first: string, second: string];
};

const named = <Word extends string>(names: Readonly<Record<Word, string>>, conditions: readonly Word[]) =>
    conditions.map((value) => ({ value, label: upperFirst(names[value]) }));

const NUMBER: Comparison = {
    conditions: named(CONDITION_NAMES, [
        'between',
        'notBetween',
        'equal',
        'notEqual',
        'greaterThan',
        'lessThan',
        'greaterThanOrEqual',
        'lessThanOrEqual',
    ]),
    input: 'number',
    names: ['Value', 'Lower value', 'Upper value'],
};

// What a type compares a cell with, none for a drop-down and a tick box. A type starts on its first condition.
const COMPARISONS: Partial<Record<ValidationDraft['type'], Comparison>> = {
    number: NUMBER,
    whole: NUMBER,
    decimal: NUMBER,
    length: NUMBER,
    text: {
        conditions: named(TEXT_CONDITION_NAMES, ['contains', 'notContains', 'exactly']),
        input: 'text',
        names: ['Text', 'Text', 'Text'],
    },
    date: {
        conditions: named(DATE_CONDITION_NAMES, [
            'between',
            'notBetween',
            'equal',
            'notEqual',
            'lessThan',
            'greaterThanOrEqual',
            'greaterThan',
            'lessThanOrEqual',
        ]),
        input: 'date',
        names: ['Date', 'First date', 'Last date'],
    },
};

type ValidationEditorProps = RuleFormHost & {
    id: string;
    // The rule as the sheet holds it, none for a new one.
    held?: Readonly<ValidationRecord>;
};

export function ValidationEditor({ id, held, ...form }: ValidationEditorProps) {
    const { context, setContext } = useContext(WorkbookContext);
    const { sheetId, isNew, hidden } = form;
    const ctx = { book: context.book, currentSheetId: sheetId };
    const [blank, setBlank] = useState(() => newValidationDraft(ctx, selectionText(context, sheetId, true)));
    const { fields, edit, typing } = useFollowedFields(held ? validationDraft(ctx, held) : blank);
    const { type, options } = fields;
    const fieldId = useId();

    const made = validationRule(ctx, fields, held);
    const problem = 'message' in made ? made : undefined;
    const listProblem = problem?.field === 'value1' ? problem.message : undefined;

    const save = () => {
        if (held && !typing) return;
        let saved = false;
        setContext((ctx, apply) => {
            const made = validationRule({ book: ctx.book, currentSheetId: sheetId }, fields, held);
            saved = !('message' in made) && saveValidation(ctx, apply, sheetId, id, made.ranges, made.rule);
        });
        return saved ? undefined : false;
    };

    return (
        <RuleForm
            {...form}
            ranges={fields.ranges}
            onRangesChange={(ranges) => {
                edit({ ranges });
                const rects = ruleRanges(ranges);
                if (!held && rects) setBlank({ ...blank, options: cellOptions(ctx, rects) });
            }}
            problem={problem}
            changed={typing}
            onSave={save}
        >
            <Field>
                <FieldLabel htmlFor={`${fieldId}-type`}>Criteria</FieldLabel>
                <OptionSelect
                    id={`${fieldId}-type`}
                    value={type}
                    onChange={(picked) => edit(withType(fields, picked))}
                    options={CRITERIA}
                    // Not the range, where the focus starts a pick.
                    autoFocus={!isNew}
                />
            </Field>
            {type === 'list' && (
                <OptionsField
                    options={options}
                    several={fields.several}
                    onChange={(options) => edit({ options })}
                    problem={listProblem}
                    filledIn={!held && options.length > 0 && options === blank.options}
                />
            )}
            {type === 'range' && (
                <RangeField
                    label="Options from range"
                    value={fields.value1}
                    onChange={(value1) => edit({ value1 })}
                    problem={listProblem}
                    sheetId={sheetId}
                    several={false}
                    hidden={hidden}
                />
            )}
            {(type === 'list' || type === 'range') && (
                <CheckboxField
                    label="Allow multiple selections"
                    checked={fields.several}
                    onChange={(several) => edit({ several })}
                />
            )}
            <ValuesField draft={fields} onChange={edit} problem={problem} />
            <Field>
                <FieldTitle id={`${fieldId}-invalid`}>If the data is invalid</FieldTitle>
                <RadioGroup
                    aria-labelledby={`${fieldId}-invalid`}
                    className="flex flex-wrap gap-x-4 gap-y-2"
                    value={fields.prohibitInput ? 'reject' : 'warn'}
                    onValueChange={(picked) => edit({ prohibitInput: picked === 'reject' })}
                >
                    {INVALID_INPUT.map(({ value, label }) => (
                        <div key={value} className="flex items-center gap-2">
                            <RadioGroupItem value={value} id={`${fieldId}-${value}`} />
                            <FieldLabel htmlFor={`${fieldId}-${value}`} className="font-normal">
                                {label}
                            </FieldLabel>
                        </div>
                    ))}
                </RadioGroup>
            </Field>
            <CheckboxField
                label="Show help text for a selected cell"
                checked={fields.hintShow}
                onChange={(hintShow) => edit({ hintShow })}
            />
            {fields.hintShow && (
                <TextField
                    label="Help text"
                    maxLength={MAX_HELP_TEXT}
                    value={fields.hintValue}
                    onChange={(hintValue) => edit({ hintValue })}
                />
            )}
            <MisfitsNotice sheetId={sheetId} made={'message' in made ? undefined : made} />
        </RuleForm>
    );
}

const INVALID_INPUT = [
    { value: 'warn', label: 'Show a warning' },
    { value: 'reject', label: 'Reject the input' },
] as const;

// The draft's type with what it starts on. Values stay between types that compare alike, and the options always.
function withType(draft: ValidationDraft, type: ValidationDraft['type']): Partial<ValidationDraft> {
    const comparison = COMPARISONS[type];
    if (comparison && comparison === COMPARISONS[draft.type]) return { type };
    const ticks = type === 'tickBox';
    return {
        type,
        type2: comparison?.conditions[0].value ?? '',
        value1: ticks ? CHECKBOX_CHECKED_VALUE : '',
        value2: ticks ? CHECKBOX_UNCHECKED_VALUE : '',
    };
}

type ValuesFieldProps = {
    draft: ValidationDraft;
    onChange: (change: Partial<ValidationDraft>) => void;
    problem?: RuleProblem;
};

// A condition and the boxes of its values, or the two values of a tick box, with one reason under them.
function ValuesField({ draft, onChange, problem }: ValuesFieldProps) {
    const id = useId();
    const submitted = useFormSubmitted();
    const { type, type2 } = draft;
    const comparison = COMPARISONS[type];
    if (!comparison && type !== 'tickBox') return null;
    const refused = submitted && problem?.field !== 'ranges' ? problem : undefined;
    const box = (name: 'value1' | 'value2') => ({
        ...NO_AUTOFILL,
        'aria-invalid': refused?.field === name || undefined,
        'aria-describedby': refused?.field === name ? `${id}-error` : undefined,
        spellCheck: false,
        maxLength: MAX_SHORT_TEXT,
        value: draft[name],
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => onChange({ [name]: event.target.value }),
    });
    const [one, first, second] = comparison?.names ?? [];
    const several = isBetween(type2);
    return (
        <Field>
            {comparison ? (
                <>
                    <FieldLabel htmlFor={id}>Condition</FieldLabel>
                    <OptionSelect
                        id={id}
                        value={type2}
                        onChange={(picked) =>
                            onChange({ type2: picked, value2: isBetween(picked) ? draft.value2 : '' })
                        }
                        options={comparison.conditions}
                    />
                    <div
                        className={cn(
                            'gap-2',
                            // Room for an empty date, such as "dd/mm/yyyy", and its calendar icon.
                            comparison.input === 'date'
                                ? 'grid grid-cols-[repeat(auto-fit,minmax(8.25rem,1fr))]'
                                : 'flex',
                        )}
                    >
                        <Input type={comparison.input} aria-label={several ? first : one} {...box('value1')} />
                        {several && <Input type={comparison.input} aria-label={second} {...box('value2')} />}
                    </div>
                </>
            ) : (
                <div className="grid grid-cols-[auto_1fr] items-center gap-2">
                    <FieldLabel htmlFor={`${id}-selected`}>Selected</FieldLabel>
                    <Input id={`${id}-selected`} {...box('value1')} />
                    <FieldLabel htmlFor={`${id}-not-selected`}>Not selected</FieldLabel>
                    <Input id={`${id}-not-selected`} {...box('value2')} />
                </div>
            )}
            {refused && <FieldError id={`${id}-error`}>{refused.message}</FieldError>}
        </Field>
    );
}

type CheckboxFieldProps = { label: string; checked: boolean; onChange: (checked: boolean) => void };

function CheckboxField({ label, checked, onChange }: CheckboxFieldProps) {
    const id = useId();
    return (
        <Field orientation="horizontal">
            <Checkbox id={id} checked={checked} onCheckedChange={(next) => onChange(next === true)} />
            <FieldLabel htmlFor={id} className="font-normal">
                {label}
            </FieldLabel>
        </Field>
    );
}

type MisfitsNoticeProps = {
    sheetId: string;
    // What the draft makes, none while it can't be saved.
    made?: { ranges: readonly Rect[]; rule: DataValidationRule };
};

// How many cells hold a value the draft's rule refuses, with a button to the next one.
function MisfitsNotice({ sheetId, made }: MisfitsNoticeProps) {
    const { context, setContext } = useContext(WorkbookContext);
    // One object while the rule reads the same, as the draft makes a new one on every render.
    const [checked, setChecked] = useState(made);
    if (!isEqual(checked, made)) setChecked(made);
    // A rule may cover 100,000 cells, so typing and the opening panel never wait for the count.
    const rule = useDeferredValue(checked, undefined);
    const book = useDeferredValue(context.book);
    const found = useMemo(
        () => rule && misfits({ book, currentSheetId: sheetId }, rule.ranges, rule.rule),
        [book, sheetId, rule],
    );
    if (!found || found.cells.length === 0) return null;

    const { cells, more } = found;
    const showNext = () =>
        setContext((ctx) => {
            changeSheet(ctx, sheetId);
            const { r, c } = nextCell(ctx, cells);
            reachView(ctx, r, c);
            ctx.selections = [cellSelection(ctx, r, c)];
            centerCellInView(ctx, r, c);
        });
    return (
        <div
            role="status"
            className="flex items-center justify-between gap-2 rounded-md bg-warning/10 px-3 py-1 text-sm"
        >
            <span>
                {cells.length === 1 && !more
                    ? "1 cell doesn't fit this rule"
                    : `${cells.length.toLocaleString('en')}${more ? '+' : ''} cells don't fit this rule`}
            </span>
            <Button variant="outline" size="sm" onClick={showNext}>
                Show
            </Button>
        </div>
    );
}

type Cell = { r: number; c: number };

// The cell after the focus cell, read row by row, or the first one past the last.
function nextCell({ selections }: Context, cells: readonly Cell[]): Cell {
    const { row_focus: r = -1, column_focus: c = -1 } = selections?.at(-1) ?? {};
    const sorted = cells.toSorted(byRow);
    return sorted.find((cell) => byRow(cell, { r, c }) > 0) ?? sorted[0];
}
