// The editor of one conditional format, a new one or one the sheet holds, in the rule panel's form. It shows the fields
// of the rule's kind: a condition with its values and colors, a formula, a color scale's stops or a data bar's color.
// A field nobody touched follows the stored rule, so a row inserted meanwhile moves the range along, unless a formula
// was typed over it. The grid shows the rule while it is typed, a moment behind, as a draft in the context. Done writes
// it as one edit, a new one after the sheet's other conditional formats, so it wins.

import type { ConditionalFormatConditionName } from '@workspace/lib/sheets';
import { nextRuleOrder } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord } from '@workspace/lib/sheets/ops';
import { useDebouncedValue } from '@workspace/lib/use-debounced-value';
import { useFollowedFields } from '@workspace/lib/use-followed-fields';
import { Field, FieldError, FieldLabel } from '@workspace/ui/components/field';
import { useFormSubmitted } from '@workspace/ui/components/form-shell';
import { Input } from '@workspace/ui/components/input';
import {
    Select,
    SelectContent,
    SelectGroup,
    SelectItem,
    SelectLabel,
    SelectTrigger,
    SelectValue,
} from '@workspace/ui/components/select';
import { NO_AUTOFILL, TextField } from '@workspace/ui/components/text-field';
import { ToggleGroup, ToggleGroupItem } from '@workspace/ui/components/toggle-group';
import { isEqual } from 'es-toolkit';
import type { LucideIcon } from 'lucide-react';
import { ArrowUpDown, ChartBar, Highlighter, Rows4, SquareFunction } from 'lucide-react';
import { useContext, useEffect, useId, useState } from 'react';
import { WorkbookContext } from '../../context';
import type { ConditionDraft, ConditionKind, Context } from '../../state';
import {
    conditionDraft,
    conditionRule,
    newConditionDraft,
    onSheet,
    rangesText,
    ruleRanges,
    selectionText,
    withKind,
} from '../../state';
import { saveConditionRule } from '../../state/writers/rules';
import { BarField, ScaleField, StyleField } from './condition-looks';
import type { RuleFormHost } from './rule-form';
import { RuleForm } from './rule-form';
import { CONDITION_LABELS, UNIQUE_VALUE_LABEL } from './rule-summary';

const KINDS: readonly { kind: ConditionKind; label: string; icon: LucideIcon }[] = [
    { kind: 'highlight', label: 'Highlight', icon: Highlighter },
    { kind: 'ranking', label: 'Top and bottom', icon: ArrowUpDown },
    { kind: 'scale', label: 'Color scale', icon: Rows4 },
    { kind: 'bar', label: 'Data bar', icon: ChartBar },
    { kind: 'formula', label: 'Formula', icon: SquareFunction },
];

// A duplicateValue rule formats the values found once when its value is '1', which a person picks as a condition.
type Choice = ConditionalFormatConditionName | 'uniqueValue';
type ChoiceGroup = { label?: string; choices: readonly Choice[] };

const HIGHLIGHTS: readonly ChoiceGroup[] = [
    {
        label: 'Number',
        choices: [
            'greaterThan',
            'greaterThanOrEqual',
            'lessThan',
            'lessThanOrEqual',
            'equal',
            'notEqual',
            'between',
            'notBetween',
        ],
    },
    { label: 'Text', choices: ['textContains'] },
    { label: 'Date', choices: ['occurrenceDate'] },
    { label: 'Duplicates', choices: ['duplicateValue', 'uniqueValue'] },
];

const RANKINGS: readonly ChoiceGroup[] = [
    { choices: ['top10', 'top10_percent', 'last10', 'last10_percent', 'aboveAverage', 'belowAverage'] },
];

// Each new preview counts its ranges again, so it waits until the typing rests.
const PREVIEW_DELAY_MS = 150;

type ConditionEditorProps = RuleFormHost & {
    id: string;
    // The rule as the sheet holds it, none for a new one.
    rule?: Readonly<ConditionalFormatRecord>;
};

export function ConditionEditor({ id, rule, ...form }: ConditionEditorProps) {
    const { context, setContext } = useContext(WorkbookContext);
    const { sheetId, hidden } = form;
    const [blank] = useState(() => newConditionDraft(selectionText(context, sheetId, true)));
    // The range as it was when a formula was typed over it. The two belong together, so it then follows no more.
    const [pinned, setPinned] = useState<string>();
    const range = useFollowedFields({ ranges: pinned ?? (rule ? rangesText(rule.ranges) : blank.ranges) });
    const { ranges } = range.fields;
    const held = rule ? conditionDraft(onSheet(context, sheetId), rule, ruleRanges(context, ranges)) : blank;
    const rest = useFollowedFields(held);
    const fields = { ...rest.fields, ranges };
    const typing = range.typing || rest.typing;
    const { kind } = fields;

    const edit = (change: Partial<ConditionDraft>) => {
        rest.edit(change);
        const next = { ...fields, ...change };
        const typed = (['value1', 'value2'] as const).filter((name) => next[name] !== held[name]);
        setPinned(typed.some((name) => next[name].startsWith('=')) ? (pinned ?? ranges) : undefined);
    };

    const orderIn = (ctx: Context) =>
        rule?.order ?? nextRuleOrder(Object.fromEntries(ctx.book.sheet(sheetId)?.records('conditionalFormat') ?? []));
    const built = (ctx: Context) => conditionRule(onSheet(ctx, sheetId), fields, orderIn(ctx), rule);
    const shown = built(context);
    const problem = 'message' in shown ? shown : undefined;
    const valueProblem = problem?.field === 'value' ? problem.message : undefined;

    // As text, which stays the same while nobody changes the rule, where each render makes new objects. The grid keeps a
    // rule's counts by its record, so the record must stay the same too.
    const draftText = useDebouncedValue(JSON.stringify({ fields, order: orderIn(context) }), PREVIEW_DELAY_MS);
    useEffect(() => {
        if (hidden) return;
        const draft: { fields: ConditionDraft; order: string } = JSON.parse(draftText);
        setContext((ctx) => {
            const held = ctx.book.sheet(sheetId)?.records('conditionalFormat').get(id);
            const made = conditionRule(onSheet(ctx, sheetId), draft.fields, draft.order, held);
            const unchanged = 'message' in made || isEqual(made, held);
            const draftRule = unchanged ? undefined : { sheetId, id, rule: made };
            if (!isEqual(ctx.draftRule, draftRule)) ctx.draftRule = draftRule;
        });
    }, [draftText, hidden, sheetId, id, setContext]);
    useEffect(() => {
        if (hidden) return;
        return () =>
            setContext((ctx) => {
                ctx.draftRule = undefined;
            });
    }, [hidden, setContext]);

    const save = () => {
        if (rule && !typing) return;
        let saved = false;
        setContext((ctx, apply) => {
            const made = built(ctx);
            saved = !('message' in made) && saveConditionRule(ctx, apply, sheetId, id, made);
            if (saved) ctx.draftRule = undefined;
        });
        return saved ? undefined : false;
    };

    return (
        <RuleForm
            {...form}
            ranges={ranges}
            onRangesChange={(ranges) => range.edit({ ranges })}
            rangesProblem={problem?.field === 'ranges' ? problem.message : undefined}
            changed={typing}
            onSave={save}
        >
            <ToggleGroup
                type="single"
                aria-label="Kind of rule"
                className="grid w-full shrink-0 grid-cols-[repeat(auto-fit,minmax(3.25rem,1fr))]"
                spacing={1}
                value={kind}
                // Radix answers '' for a press on the one that is on.
                onValueChange={(picked) => {
                    const next = KINDS.find((each) => each.kind === picked);
                    if (next) edit(withKind(fields, next.kind));
                }}
            >
                {KINDS.map(({ kind: each, label, icon: Icon }) => (
                    <ToggleGroupItem
                        key={each}
                        value={each}
                        // Not the range, where the focus starts a pick.
                        autoFocus={!form.isNew && each === kind}
                        className="h-full flex-col justify-start gap-1 px-0.5 py-2 text-2xs whitespace-normal"
                    >
                        <Icon />
                        {label}
                    </ToggleGroupItem>
                ))}
            </ToggleGroup>
            {(kind === 'highlight' || kind === 'ranking') && (
                <ConditionField draft={fields} onChange={edit} problem={valueProblem} />
            )}
            {kind === 'formula' && (
                <TextField
                    label="Format cells if"
                    placeholder="=$A1>10"
                    spellCheck={false}
                    value={fields.value1}
                    onChange={(value1) => edit({ value1 })}
                    problem={valueProblem}
                />
            )}
            {kind === 'scale' && <ScaleField colors={fields.colors} onChange={(colors) => edit({ colors })} />}
            {kind === 'bar' && <BarField colors={fields.colors} onChange={(colors) => edit({ colors })} />}
            {kind !== 'scale' && kind !== 'bar' && <StyleField draft={fields} onChange={edit} />}
        </RuleForm>
    );
}

type ConditionFieldProps = {
    draft: ConditionDraft;
    onChange: (change: Partial<ConditionDraft>) => void;
    problem?: string;
};

// The condition and the boxes of its values, with one reason under them.
function ConditionField({ draft, onChange, problem }: ConditionFieldProps) {
    const id = useId();
    const submitted = useFormSubmitted();
    const { kind, condition, value1 } = draft;
    const groups = kind === 'ranking' ? RANKINGS : HIGHLIGHTS;
    const inputs = valueInputs(condition);
    const error = submitted && problem;
    return (
        <Field>
            <FieldLabel htmlFor={id}>Format cells if</FieldLabel>
            <Select
                value={condition === 'duplicateValue' && value1 === '1' ? 'uniqueValue' : condition}
                onValueChange={(picked) => {
                    const choice = groups.flatMap(({ choices }) => choices).find((each) => each === picked);
                    if (choice) onChange(withChoice(draft, choice));
                }}
            >
                <SelectTrigger id={id}>
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    {groups.map(({ label, choices }) => (
                        <SelectGroup key={choices[0]}>
                            {label && <SelectLabel>{label}</SelectLabel>}
                            {choices.map((choice) => (
                                <SelectItem key={choice} value={choice}>
                                    <span>
                                        {choice === 'uniqueValue' ? UNIQUE_VALUE_LABEL : CONDITION_LABELS[choice]}
                                    </span>
                                </SelectItem>
                            ))}
                        </SelectGroup>
                    ))}
                </SelectContent>
            </Select>
            {inputs.length > 0 && (
                <div className="flex gap-2">
                    {inputs.map(({ name, label, type }) => (
                        <Input
                            key={name}
                            {...NO_AUTOFILL}
                            type={type}
                            aria-label={label}
                            aria-invalid={!!error || undefined}
                            aria-describedby={error ? `${id}-error` : undefined}
                            spellCheck={false}
                            value={draft[name]}
                            onChange={(event) => onChange({ [name]: event.target.value })}
                        />
                    ))}
                </div>
            )}
            {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
        </Field>
    );
}

type ValueInput = { name: 'value1' | 'value2'; label: string; type: 'text' | 'number' | 'date' };

// None for a condition that takes no value.
function valueInputs(condition: ConditionalFormatConditionName): readonly ValueInput[] {
    switch (condition) {
        case 'between':
        case 'notBetween':
            return [
                { name: 'value1', label: 'Lower value', type: 'text' },
                { name: 'value2', label: 'Upper value', type: 'text' },
            ];
        case 'occurrenceDate':
            return [{ name: 'value1', label: 'Date', type: 'date' }];
        case 'top10':
        case 'last10':
            return [{ name: 'value1', label: 'Number of cells', type: 'number' }];
        case 'top10_percent':
        case 'last10_percent':
            return [{ name: 'value1', label: 'Percent of cells', type: 'number' }];
        case 'duplicateValue':
        case 'aboveAverage':
        case 'belowAverage':
            return [];
        default:
            return [{ name: 'value1', label: 'Value', type: 'text' }];
    }
}

// A typed value stays where the new condition takes one of the same sort, so a date is never compared as a number.
function withChoice(
    { condition, value1, value2 }: ConditionDraft,
    choice: Choice,
): Pick<ConditionDraft, 'condition' | 'value1' | 'value2'> {
    if (choice === 'uniqueValue') return { condition: 'duplicateValue', value1: '1', value2: '' };
    if (choice === 'duplicateValue') return { condition: choice, value1: '0', value2: '' };
    const [before] = valueInputs(condition);
    const [first, second] = valueInputs(choice);
    const start = first?.type === 'number' ? '10' : '';
    return {
        condition: choice,
        value1: first && first.type === before?.type ? value1 : start,
        value2: second ? value2 : '',
    };
}
