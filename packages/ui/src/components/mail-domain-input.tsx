// The text box for an address on this server, such as a new user's username or a team's address: the person types
// the part before the @ and the mail domain shows after it. A form that also takes a whole address passes no domain
// once the value has its own @, so what shows is what is sent. The field around it, such as a Field or a FormItem,
// gives the label and the error.

import type { ComponentProps } from 'react';
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from './input-group';

type MailDomainInputProps = Omit<ComponentProps<'input'>, 'value'> & {
    value: string;
    mailDomain?: string | null;
    groupClassName?: string;
};

export function MailDomainInput({ value, mailDomain, groupClassName, ...inputProps }: MailDomainInputProps) {
    return (
        <InputGroup className={groupClassName}>
            <InputGroupInput value={value} {...inputProps} />
            {mailDomain && (
                <InputGroupAddon align="inline-end">
                    <InputGroupText>@{mailDomain}</InputGroupText>
                </InputGroupAddon>
            )}
        </InputGroup>
    );
}
