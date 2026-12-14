// The two fields every link dialog shares, such as the Sheets cell link's and the Docs text link's: the text the link
// shows and the address it opens. The address field says so under itself when webLinkHref refuses what was typed, or
// once the form was submitted without one, and each dialog keeps its own submit and what it stores.

import { webLinkHref } from '@workspace/lib/validation';
import { TextField } from './text-field';

type LinkFieldProps = {
    value: string;
    onValueChange: (value: string) => void;
};

export function LinkTextField({ value, onValueChange, disabled }: LinkFieldProps & { disabled?: boolean }) {
    return (
        <TextField
            id="link-text"
            label="Display text"
            spellCheck={false}
            disabled={disabled}
            value={value}
            onChange={onValueChange}
        />
    );
}

export function LinkAddressField({ value, onValueChange }: LinkFieldProps) {
    return (
        <TextField
            id="link-address"
            label="Link address"
            spellCheck={false}
            value={value}
            onChange={onValueChange}
            problem={!value.trim() && 'Add a link address'}
            error={value.trim() !== '' && webLinkHref(value) == null && 'Please enter a valid link'}
        />
    );
}
