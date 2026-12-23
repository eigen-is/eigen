// A Select over a list of options, such as a calendar's view or a sort's column. It hands back the picked option's own
// value, so a caller never checks or converts the string Radix holds. It asks for a name a screen reader can say: the
// id a label points at, or an aria-label. A select with groups or a separator is built on Select itself.

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select';
import type { LucideIcon } from 'lucide-react';

export type OptionSelectProps<T extends string | number> = {
    value: T | undefined;
    onChange: (value: T) => void;
    // A shortLabel stands in for the label once the option is picked and the list is closed.
    options: readonly { value: T; label: string; shortLabel?: string; icon?: LucideIcon; disabled?: boolean }[];
    // Shown while the value is undefined.
    placeholder?: string;
    disabled?: boolean;
    autoFocus?: boolean;
    size?: 'xs' | 'sm';
    className?: string;
    'aria-describedby'?: string;
} & ({ id: string } | { 'aria-label': string });

export function OptionSelect<T extends string | number>({
    value,
    onChange,
    options,
    placeholder,
    disabled,
    ...trigger
}: OptionSelectProps<T>) {
    const shortLabel = options.find((option) => option.value === value)?.shortLabel;
    return (
        <Select
            // Radix shows the placeholder for '', and undefined would make the select uncontrolled.
            value={value === undefined ? '' : String(value)}
            onValueChange={(picked) => {
                const option = options.find((o) => String(o.value) === picked);
                if (option) onChange(option.value);
            }}
            disabled={disabled}
        >
            <SelectTrigger {...trigger}>
                <SelectValue placeholder={placeholder}>{shortLabel && <span>{shortLabel}</span>}</SelectValue>
            </SelectTrigger>
            <SelectContent>
                {options.map(({ value: option, label, icon: Icon, disabled: unavailable }) => (
                    <SelectItem key={option} value={String(option)} disabled={unavailable}>
                        {Icon && <Icon />}
                        <span>{label}</span>
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}
