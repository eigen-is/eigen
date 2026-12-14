// One on/off setting on a settings page, such as an email notification in Admin or Celebrations in Space: its label and
// a sentence on what it does, with the switch on the right. The label names the switch and the sentence describes it.

import { useId } from 'react';
import { FieldLabel } from '../../field';
import { Switch } from '../../switch';

export function SwitchRow({
    label,
    description,
    checked,
    onChange,
}: {
    label: string;
    description: string;
    checked: boolean;
    onChange: (value: boolean) => void;
}) {
    const id = useId();
    return (
        <div data-slot="switch-row" className="flex items-start justify-between gap-4">
            <div className="space-y-0.5">
                <FieldLabel htmlFor={id}>{label}</FieldLabel>
                <p id={`${id}-description`} className="text-sm text-muted-foreground">
                    {description}
                </p>
            </div>
            <Switch id={id} aria-describedby={`${id}-description`} checked={checked} onCheckedChange={onChange} />
        </div>
    );
}
