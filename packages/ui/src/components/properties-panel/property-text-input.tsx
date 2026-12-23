// The text field of the properties panels, such as a chart's title, and the number field's twin. It writes on every
// keystroke and folds one edit into one undo step, until Enter, Esc, undo or leaving the field. During the edit it shows
// what was typed, so a stored value the reader normalizes, or a peer's write, never moves the caret; after it, the
// stored text.

import { Input } from '@workspace/ui/components/input';
import { useState } from 'react';
import { usePropertyRowName } from './properties-panel';
import { useHeldGesture } from './property-gesture';

type PropertyTextInputProps = {
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
    maxLength?: number;
};

export function PropertyTextInput({ value, onChange, placeholder, maxLength }: PropertyTextInputProps) {
    const name = usePropertyRowName();
    const [draft, setDraft] = useState<string | null>(null);
    const { hold, end: endGesture, undoKey } = useHeldGesture();
    const endEdit = () => {
        endGesture();
        setDraft(null);
    };

    return (
        <Input
            aria-label={name}
            className="h-7 text-xs"
            value={draft ?? value}
            placeholder={placeholder}
            maxLength={maxLength}
            onFocus={() => setDraft(value)}
            onChange={(e) => {
                setDraft(e.target.value);
                hold();
                onChange(e.target.value);
            }}
            onKeyDown={(e) => {
                if (undoKey(e) || e.key === 'Enter' || e.key === 'Escape') endEdit();
            }}
            onBlur={endEdit}
        />
    );
}
