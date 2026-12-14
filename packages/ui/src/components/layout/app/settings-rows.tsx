// The fields of a settings page as rows, such as Space's Personal info: each has its label and hint at the
// left and its control at the right, and on a narrow page the control under them. TextField, SelectField, CopyInput and
// SwitchRow need nothing for it, since the eigen-settings-rows class lays out every Field inside. A control none of
// them draws, such as a picture or a button, sits in a SettingRow,
// at the right edge as a switch is.

import type { ReactNode } from 'react';
import { useId } from 'react';
import { Field, FieldDescription, FieldTitle } from '../../field';

export function SettingsRows({ children }: { children: ReactNode }) {
    return <div className="eigen-settings-rows">{children}</div>;
}

type SettingRowProps = {
    label: string;
    description?: ReactNode;
    children: ReactNode;
};

export function SettingRow({ label, description, children }: SettingRowProps) {
    const id = useId();
    return (
        <Field aria-labelledby={id} aria-describedby={description ? `${id}-description` : undefined}>
            <FieldTitle id={id}>{label}</FieldTitle>
            <div className="flex @xl:justify-end">{children}</div>
            {description && <FieldDescription id={`${id}-description`}>{description}</FieldDescription>}
        </Field>
    );
}
