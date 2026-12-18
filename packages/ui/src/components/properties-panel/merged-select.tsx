// A properties panel's row with a select, such as a chart's type or a table of contents' levels. It shows a merged
// value: the option all selected objects share, or a '—' placeholder when they disagree. The row's label also names
// the select for a screen reader. An option may carry an icon, which shows before its label.

import type { ComponentProps } from 'react';
import { OptionSelect } from '../option-select';
import type { MergedValue } from './merged-value';
import { isMixed } from './merged-value';
import { PropertyRow } from './properties-panel';

type MergedSelectProps<T extends string | number> = {
    label: string;
    value: MergedValue<T>;
    // For a label two rows of a panel share, e.g. "Series type".
    'aria-label'?: string;
} & Pick<ComponentProps<typeof OptionSelect<T>>, 'onChange' | 'options'>;

export function MergedSelect<T extends string | number>({
    label,
    value,
    onChange,
    options,
    'aria-label': ariaLabel = label,
}: MergedSelectProps<T>) {
    const mixed = isMixed(value);
    return (
        <PropertyRow label={label}>
            <OptionSelect
                aria-label={ariaLabel}
                size="xs"
                className="w-full"
                value={mixed ? undefined : value}
                placeholder={mixed ? '—' : undefined}
                onChange={onChange}
                options={options}
            />
        </PropertyRow>
    );
}
