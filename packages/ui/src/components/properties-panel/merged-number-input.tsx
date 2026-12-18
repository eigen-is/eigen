// A number field of a properties panel over a merged value, such as a selection's width: the number the selected objects
// share, or a '—' placeholder when they disagree, until a typed number sets them all.

import type { MergedValue } from './merged-value';
import { isMixed } from './merged-value';
import { PropertyNumberInput } from './property-number-input';

type MergedNumberInputProps = {
    value: MergedValue<number>;
    onChange: (v: number) => void;
    min?: number;
    max?: number;
    step?: number;
    disabled?: boolean;
    className?: string;
    'aria-label'?: string;
};

export function MergedNumberInput({ value, ...input }: MergedNumberInputProps) {
    const mixed = isMixed(value);
    return <PropertyNumberInput {...input} value={mixed ? undefined : value} placeholder={mixed ? '—' : undefined} />;
}
