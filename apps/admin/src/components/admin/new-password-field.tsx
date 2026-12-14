// The password field of the admin's dialogs that set a user's password, such as Create user and Reset password.
// The dialog fills it with generatePassword() and the admin may edit it. It shows the password in clear text with a
// button that copies it, since the admin passes it on.

import { copyToClipboard } from '@workspace/lib/clipboard';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar/tooltip-button';
import { TextField } from '@workspace/ui/components/text-field';
import { Copy } from 'lucide-react';

type NewPasswordFieldProps = {
    label: string;
    password: string;
    onPasswordChange: (password: string) => void;
    problem: string | false;
};

// Clear text also keeps Chrome from taking the dialog for a sign-in form and filling in a saved login.
export function NewPasswordField({ label, password, onPasswordChange, problem }: NewPasswordFieldProps) {
    return (
        <TextField
            label={label}
            spellCheck={false}
            inputClassName="font-mono"
            value={password}
            onChange={onPasswordChange}
            endAddon={
                <TooltipButton
                    icon={Copy}
                    tooltipText="Copy password"
                    className="size-6"
                    onClick={() => copyToClipboard(password, 'Password copied')}
                />
            }
            problem={problem}
        />
    );
}

export function generatePassword() {
    const chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let password = '';
    const array = new Uint8Array(12);
    crypto.getRandomValues(array);
    for (const byte of array) {
        password += chars[byte % chars.length];
    }
    return password;
}
