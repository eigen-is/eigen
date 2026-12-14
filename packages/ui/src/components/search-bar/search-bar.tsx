// The search field above a list or on a page, such as Mail's messages or the help center's front page. What the user
// types shows at once, and the host hears it after a short pause. The X clears the field and keeps the focus in it.

import {
    InputGroup,
    InputGroupAddon,
    InputGroupButton,
    InputGroupInput,
    InputGroupText,
} from '@workspace/ui/components/input-group';
import { cn } from '@workspace/ui/lib/utils';
import { Search, X } from 'lucide-react';
import type { ChangeEvent, RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';

type SearchBarProps = {
    placeholder: string;
    value: string;
    onChange: (value: string) => void;
    inputClassName?: string;
    debounceMs?: number;
    // Lets the host focus the field, as Mail's `/` shortcut does.
    inputRef?: RefObject<HTMLInputElement | null>;
};

export function SearchBar({
    placeholder,
    value,
    onChange,
    inputClassName,
    debounceMs = 200,
    inputRef,
}: SearchBarProps) {
    const [displayValue, setDisplayValue] = useState(value);
    const lastEmittedRef = useRef(value);
    const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
    const internalRef = useRef<HTMLInputElement>(null);

    // Takes over a value the host changed itself, not the echo of what was typed here.
    if (value !== lastEmittedRef.current && value !== displayValue) {
        lastEmittedRef.current = value;
        setDisplayValue(value);
    }

    useEffect(() => () => clearTimeout(timerRef.current), []);

    const setInputRef = (el: HTMLInputElement | null) => {
        internalRef.current = el;
        if (inputRef) inputRef.current = el;
    };

    const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
        const newValue = e.target.value;
        setDisplayValue(newValue);
        clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
            lastEmittedRef.current = newValue;
            onChange(newValue);
        }, debounceMs);
    };

    const handleClear = () => {
        clearTimeout(timerRef.current);
        setDisplayValue('');
        lastEmittedRef.current = '';
        onChange('');
        internalRef.current?.focus();
    };

    return (
        <InputGroup>
            <InputGroupAddon align="inline-start">
                <InputGroupText>
                    <Search className="h-4 w-4" />
                </InputGroupText>
            </InputGroupAddon>
            <InputGroupInput
                ref={setInputRef}
                type="text"
                placeholder={placeholder}
                className={cn('w-full', inputClassName)}
                value={displayValue}
                onChange={handleChange}
                autoComplete="one-time-code"
            />
            {displayValue && (
                <InputGroupAddon align="inline-end">
                    <InputGroupButton size="icon-xs" aria-label="Clear search" onClick={handleClear}>
                        <X />
                    </InputGroupButton>
                </InputGroupAddon>
            )}
        </InputGroup>
    );
}
