// One on/off setting on an admin page, such as an email notification in Server settings or a team's calendar: its
// label, often a sentence on what it does, and the switch on the right. The label names the switch and the sentence
// describes it.

import { Label } from '@workspace/ui/components/label';
import { Switch } from '@workspace/ui/components/switch';
import { cn } from '@workspace/ui/lib/utils';
import { useId } from 'react';

export function SwitchRow({
    label,
    description,
    checked,
    onChange,
}: {
    label: string;
    description?: string;
    checked: boolean;
    onChange: (value: boolean) => void;
}) {
    const id = useId();
    return (
        <div className={cn('flex justify-between gap-4', description ? 'items-start' : 'items-center')}>
            <div className="space-y-0.5">
                <Label htmlFor={id}>{label}</Label>
                {description && (
                    <p id={`${id}-description`} className="text-xs text-muted-foreground">
                        {description}
                    </p>
                )}
            </div>
            <Switch
                id={id}
                aria-describedby={description ? `${id}-description` : undefined}
                checked={checked}
                onCheckedChange={onChange}
            />
        </div>
    );
}
