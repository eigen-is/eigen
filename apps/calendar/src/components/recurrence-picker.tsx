// The Repeat select in the event form: presets built from the start date, such as weekly on its weekday, any other
// rule shown as a sentence, and Custom…, which opens the dialog that makes one. The form owns the rule and the zone its
// last date reads in.

import { nthWeekdayOfMonth, rruleToText } from '@workspace/lib/calendar';
import { formatMonth } from '@workspace/lib/date';
import { OptionSelect } from '@workspace/ui/components/option-select';
import { useState } from 'react';
import { CustomRecurrenceDialog } from './custom-recurrence-dialog';
import { DAY_NAMES, monthlyOption, weekdayOf } from './recurrence-rule';

type RecurrencePickerProps = {
    value: string | null;
    onChange: (rrule: string | null) => void;
    startDate: Date;
    timezone: string;
    disabled?: boolean;
};

const NONE = 'none';
const CUSTOM = 'custom';

export function RecurrencePicker({ value, onChange, startDate, timezone, disabled }: RecurrencePickerProps) {
    const [dialogOpen, setDialogOpen] = useState(false);
    // The custom rule a later pick replaced, so it can be picked back.
    const [replaced, setReplaced] = useState<string>();
    const weekday = weekdayOf(startDate);
    const dayOfMonth = startDate.getDate();
    const monthly = monthlyOption(weekday.nth(nthWeekdayOfMonth(dayOfMonth)));

    // As the server's iCal reader prints a saved rule, so one finds its preset by plain comparison.
    const presets = [
        {
            label: 'Does not repeat',
            value: NONE,
        },
        {
            label: 'Daily',
            value: 'FREQ=DAILY',
        },
        {
            label: `Weekly on ${DAY_NAMES[weekday.weekday]}`,
            value: `FREQ=WEEKLY;BYDAY=${weekday}`,
        },
        {
            label: monthly.label,
            value: `FREQ=MONTHLY;${monthly.value}`,
        },
        {
            label: `Annually on ${dayOfMonth} ${formatMonth(startDate, 'long')}`,
            value: `FREQ=YEARLY;BYMONTH=${startDate.getMonth() + 1};BYMONTHDAY=${dayOfMonth}`,
        },
        {
            label: 'Every weekday (Monday to Friday)',
            value: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
        },
    ];

    const current = value || NONE;
    const isPreset = (rule: string) => presets.some((preset) => preset.value === rule);
    const custom = isPreset(current) ? replaced : current;
    const pick = (rule: string) => {
        setReplaced(custom);
        onChange(rule === NONE ? null : rule);
    };

    return (
        <>
            <OptionSelect
                aria-label="Repeat"
                value={current}
                onChange={(picked) => (picked === CUSTOM ? setDialogOpen(true) : pick(picked))}
                options={[
                    ...presets,
                    // A new start date can make a preset of the rule that was replaced.
                    ...(custom && !isPreset(custom)
                        ? [{ label: `Custom: ${rruleToText(custom, timezone)}`, value: custom }]
                        : []),
                    { label: 'Custom…', value: CUSTOM },
                ]}
                disabled={disabled}
                // A custom rule reads as a sentence, such as "every year on the 1st, 2nd …", so the trigger has to
                // shrink.
                className="min-w-0 max-w-full"
            />
            <CustomRecurrenceDialog
                open={dialogOpen}
                onOpenChange={setDialogOpen}
                value={value}
                startDate={startDate}
                timezone={timezone}
                onDone={pick}
            />
        </>
    );
}
