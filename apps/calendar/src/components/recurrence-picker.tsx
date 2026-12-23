// The Repeat select in the event form: presets built from the start date, such as weekly on its weekday, and any
// other rule shown as a sentence. The form owns the rule and the zone its last date reads in.

import { nthWeekdayOfMonth, rruleToText } from '@workspace/lib/calendar';
import { formatMonth } from '@workspace/lib/date';
import { OptionSelect } from '@workspace/ui/components/option-select';
import type { Options } from 'rrule';
import { Frequency, RRule } from 'rrule';

type RecurrencePickerProps = {
    value: string | null;
    // The rule the event opened with, kept selectable as Custom after trying another preset.
    initialValue?: string | null;
    onChange: (rrule: string | null) => void;
    startDate: Date;
    timezone: string;
    disabled?: boolean;
};

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export function RecurrencePicker({
    value,
    initialValue,
    onChange,
    startDate,
    timezone,
    disabled,
}: RecurrencePickerProps) {
    const weekdayIndex = getWeekdayIndex(startDate);
    const nth = nthWeekdayOfMonth(startDate.getDate());
    const dayName = DAY_NAMES[weekdayIndex];
    const monthName = formatMonth(startDate, 'long');
    const dayOfMonth = startDate.getDate();

    const byDay = [RRule.MO, RRule.TU, RRule.WE, RRule.TH, RRule.FR, RRule.SA, RRule.SU][weekdayIndex];
    const presets = [
        {
            label: 'Does not repeat',
            value: 'none',
        },
        {
            label: 'Daily',
            value: ruleString({ freq: Frequency.DAILY }),
        },
        {
            label: `Weekly on ${dayName}`,
            value: ruleString({ freq: Frequency.WEEKLY, byweekday: [byDay] }),
        },
        {
            label: `Monthly on the ${getOrdinal(nth)} ${dayName}`,
            value: ruleString({ freq: Frequency.MONTHLY, byweekday: [byDay.nth(nth)] }),
        },
        {
            label: `Annually on ${dayOfMonth} ${monthName}`,
            value: ruleString({
                freq: Frequency.YEARLY,
                bymonth: [startDate.getMonth() + 1],
                bymonthday: [dayOfMonth],
            }),
        },
        {
            label: 'Every weekday (Monday to Friday)',
            value: ruleString({
                freq: Frequency.WEEKLY,
                byweekday: [RRule.MO, RRule.TU, RRule.WE, RRule.TH, RRule.FR],
            }),
        },
    ];

    const current = value || 'none';
    const matchesPreset = (rule: string) => presets.some((preset) => preset.value === rule);
    const options = [...presets];
    if (initialValue && !matchesPreset(initialValue)) {
        options.push({ label: `Custom: ${rruleToText(initialValue, timezone)}`, value: initialValue });
    }
    if (value && value !== initialValue && !matchesPreset(value)) {
        options.push({ label: `Custom: ${rruleToText(value, timezone)}`, value: current });
    }

    return (
        <OptionSelect
            aria-label="Repeat"
            value={current}
            onChange={(rule) => onChange(rule === 'none' ? null : rule)}
            options={options}
            disabled={disabled}
            // A custom rule reads as a sentence, such as "every year on the 1st, 2nd …", so the trigger has to shrink.
            className="min-w-0"
        />
    );
}

function getWeekdayIndex(date: Date): number {
    const day = date.getDay();
    return day === 0 ? 6 : day - 1;
}

// A saved rule comes back as the server's iCal reader prints it, with no "RRULE:" prefix, so a preset is written that
// way too and a saved rule finds its preset by plain comparison.
function ruleString(options: Partial<Options>): string {
    return RRule.optionsToString(options).replace(/^RRULE:/, '');
}

function getOrdinal(n: number): string {
    if (n === 1) return 'first';
    if (n === 2) return 'second';
    if (n === 3) return 'third';
    if (n === 4) return 'fourth';
    return 'last';
}
