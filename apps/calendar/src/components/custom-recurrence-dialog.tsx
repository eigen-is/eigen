// Google Calendar's Custom recurrence, which the Repeat select's Custom… opens over the event form: how often an event
// repeats, on which days and when it ends. Done hands the rule to the select, and nothing is saved until the event is.
// It opens on the form's rule, or weekly for an event that does not repeat yet, and days it has no field for show as a
// choice of their own.

import { firstRepeatDay, MAX_LOCAL_DATE, toLocalDateString } from '@workspace/lib/calendar';
import { MAX_RECURRENCE_COUNT } from '@workspace/lib/constants/calendar';
import { formatDateOnly } from '@workspace/lib/date';
import { wholeNumberProblem } from '@workspace/lib/validation';
import { Field, FieldError, FieldLabel, FieldTitle } from '@workspace/ui/components/field';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { useFormSubmitted } from '@workspace/ui/components/form-shell';
import { Label } from '@workspace/ui/components/label';
import { NumberField } from '@workspace/ui/components/number-field';
import { OptionSelect } from '@workspace/ui/components/option-select';
import { RadioGroup, RadioGroupItem } from '@workspace/ui/components/radio-group';
import { TextField } from '@workspace/ui/components/text-field';
import { ToggleGroup, ToggleGroupItem } from '@workspace/ui/components/toggle-group';
import { useId, useState } from 'react';
import type { CustomRecurrence } from './recurrence-rule';
import {
    DAY_NAMES,
    DEFAULT_COUNTS,
    defaultUntil,
    REPEAT_UNITS,
    readRecurrence,
    repeatChoices,
    weeklyRule,
    writeRecurrence,
} from './recurrence-rule';

const MAX_INTERVAL = 999;

const ENDS = [
    { value: 'never', label: 'Never' },
    { value: 'on', label: 'On' },
    { value: 'after', label: 'After' },
] as const;

type CustomRecurrenceFormProps = {
    value: string | null;
    startDate: Date;
    timezone: string;
    onDone: (rrule: string) => void;
};

type CustomRecurrenceDialogProps = CustomRecurrenceFormProps & {
    open: boolean;
    onOpenChange: (open: boolean) => void;
};

export function CustomRecurrenceDialog({ open, onOpenChange, ...form }: CustomRecurrenceDialogProps) {
    return (
        <FormDialog open={open} onOpenChange={onOpenChange} title="Custom recurrence">
            <CustomRecurrenceForm {...form} />
        </FormDialog>
    );
}

function CustomRecurrenceForm({ value, startDate, timezone, onDone }: CustomRecurrenceFormProps) {
    const id = useId();
    const [initial] = useState(() => readRecurrence(value, startDate, timezone));
    const [fields, setFields] = useState(initial);
    const edit = (change: Partial<CustomRecurrence>) => setFields({ ...fields, ...change });
    const { interval, unit, weekdays, rules, ends } = fields;
    const { until = defaultUntil(unit, startDate), count = DEFAULT_COUNTS[unit] } = fields;
    const filled = { ...fields, until, count };

    const firstDay = firstRepeatDay(writeRecurrence({ ...filled, ends: 'never' }), toLocalDateString(startDate));
    const choices = repeatChoices(unit, initial, startDate);
    const problems = {
        interval: wholeNumberProblem(interval, 1, MAX_INTERVAL),
        weekdays: unit === 'week' && weekdays.length === 0 && 'Pick at least one day',
        until:
            ends === 'on' &&
            (until ? firstDay && until < firstDay && `Pick ${formatDateOnly(firstDay)} or later` : 'Pick a date'),
        count: ends === 'after' && wholeNumberProblem(count, 1, MAX_RECURRENCE_COUNT),
    };
    const changed = JSON.stringify(fields) !== JSON.stringify(initial);

    return (
        <FormDialogForm
            changed={changed}
            submitLabel="Done"
            onSubmit={() => {
                // The fields say an end as its day and an hourly rule as weekly, so an unchanged rule is not rewritten.
                if (value && !changed) return onDone(value);
                if (Object.values(problems).some(Boolean)) return false;
                onDone(writeRecurrence(filled));
            }}
        >
            <NumberField
                label="Repeat every"
                value={interval}
                onChange={(interval) => edit({ interval })}
                problem={problems.interval}
                min={1}
                max={MAX_INTERVAL}
                inputClassName="w-20"
                action={
                    <OptionSelect
                        aria-label="Unit"
                        value={unit}
                        onChange={(unit) => edit({ unit })}
                        options={REPEAT_UNITS.map((value) => ({ value, label: interval === 1 ? value : `${value}s` }))}
                    />
                }
            />
            {unit === 'week' && (
                <WeekdaysField
                    weekdays={weekdays}
                    onChange={(weekdays) =>
                        edit({ weekdays, rules: { ...rules, week: weeklyRule(initial, weekdays) } })
                    }
                    problem={problems.weekdays}
                />
            )}
            {unit !== 'week' && choices.length > 1 && (
                <Field>
                    <FieldLabel htmlFor={`${id}-repeat-on`}>Repeat on</FieldLabel>
                    <OptionSelect
                        id={`${id}-repeat-on`}
                        value={rules[unit]}
                        onChange={(rule) => edit({ rules: { ...rules, [unit]: rule } })}
                        options={choices}
                    />
                </Field>
            )}
            <Field>
                <FieldTitle id={`${id}-ends`}>Ends</FieldTitle>
                <RadioGroup
                    aria-labelledby={`${id}-ends`}
                    value={ends}
                    onValueChange={(picked) =>
                        edit({ ends: ENDS.find(({ value }) => value === picked)?.value ?? ends })
                    }
                    className="grid-cols-1 gap-2"
                >
                    {ENDS.map(({ value, label }) => (
                        <div key={value} className="flex items-start gap-2">
                            <div className="flex h-9 w-20 shrink-0 items-center gap-2">
                                <RadioGroupItem value={value} id={`${id}-${value}`} />
                                <Label htmlFor={`${id}-${value}`} className="font-normal">
                                    {label}
                                </Label>
                            </div>
                            {value === 'on' && (
                                <TextField
                                    label="End date"
                                    labelClassName="sr-only"
                                    type="date"
                                    value={until}
                                    onChange={(until) => edit({ until })}
                                    problem={problems.until}
                                    min={firstDay}
                                    max={MAX_LOCAL_DATE}
                                    disabled={ends !== 'on'}
                                    className="w-48 min-w-0"
                                />
                            )}
                            {value === 'after' && (
                                <NumberField
                                    label="Occurrences"
                                    labelClassName="sr-only"
                                    value={count}
                                    onChange={(count) => edit({ count })}
                                    problem={problems.count}
                                    min={1}
                                    max={MAX_RECURRENCE_COUNT}
                                    disabled={ends !== 'after'}
                                    inputClassName="w-20"
                                    action={
                                        <span className="text-sm">{count === 1 ? 'occurrence' : 'occurrences'}</span>
                                    }
                                />
                            )}
                        </div>
                    ))}
                </RadioGroup>
            </Field>
        </FormDialogForm>
    );
}

type WeekdaysFieldProps = {
    weekdays: readonly number[];
    onChange: (weekdays: number[]) => void;
    problem: string | false;
};

function WeekdaysField({ weekdays, onChange, problem }: WeekdaysFieldProps) {
    const id = useId();
    const shown = useFormSubmitted() && problem;
    return (
        <Field>
            <FieldTitle id={`${id}-label`}>Repeat on</FieldTitle>
            <ToggleGroup
                type="multiple"
                variant="outline"
                className="w-full"
                aria-labelledby={`${id}-label`}
                aria-describedby={shown ? `${id}-error` : undefined}
                value={weekdays.map(String)}
                onValueChange={(picked) => onChange(picked.map(Number).sort())}
            >
                {DAY_NAMES.map((name, day) => (
                    <ToggleGroupItem
                        key={name}
                        value={String(day)}
                        aria-label={name}
                        aria-invalid={!!shown || undefined}
                        className="flex-1 px-0 data-[state=on]:border-(--app-current-color) data-[state=on]:bg-(--app-current-color-soft) data-[state=on]:not-first:shadow-[-1px_0_0_0_var(--app-current-color)]"
                    >
                        {name.slice(0, 3)}
                    </ToggleGroupItem>
                ))}
            </ToggleGroup>
            {shown && <FieldError id={`${id}-error`}>{shown}</FieldError>}
        </Field>
    );
}
