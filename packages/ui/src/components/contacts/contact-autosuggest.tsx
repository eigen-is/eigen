// A text field that suggests contacts as you type an address, such as a mail draft's To line or a share
// list's add row. In append mode a pick adds to a comma-separated list; otherwise it replaces the value, unless the
// caller takes the pick itself, as a share list does to keep a member's reference. Arrow keys, Enter and Tab pick
// from the list, and the caller may own the value or leave it to the field.

import { useContactSuggestions } from '@workspace/lib/contacts';
import type { ContactSuggestion } from '@workspace/lib/types/contact';
import { Input } from '@workspace/ui/components/input';
import type { ChangeEvent, KeyboardEvent } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { isImeKey } from '../../hooks/is-ime-key';
import { ContactSuggestList } from './contact-suggest-list';

type ContactAutosuggestProps = {
    initialValue?: string;
    value?: string;
    onChange?: (value: string) => void;
    onPick?: (suggestion: ContactSuggestion) => void;
    appendMode?: boolean;
    excludeIds?: readonly string[];
    inputClassName?: string;
    placeholder?: string;
    disabled?: boolean;
    autoComplete?: string;
    id?: string;
    'aria-invalid'?: boolean;
    'aria-describedby'?: string;
    onSubmit?: (value: string) => void;
    // An Enter in the empty field submits the form, as in any other field, where `onSubmit` would take it.
    emptySubmitsForm?: boolean;
};

export function ContactAutosuggest({
    initialValue = '',
    value: controlledValue,
    onChange,
    onPick,
    appendMode = false,
    excludeIds,
    inputClassName = '',
    placeholder = '',
    disabled = false,
    autoComplete = 'one-time-code',
    id,
    'aria-invalid': ariaInvalid,
    'aria-describedby': ariaDescribedBy,
    onSubmit,
    emptySubmitsForm = false,
}: ContactAutosuggestProps) {
    const [isOpen, setIsOpen] = useState(false);
    const [selectedIndex, setSelectedIndex] = useState(0);
    const inputRef = useRef<HTMLInputElement>(null);

    const [internalValue, setInternalValue] = useState(initialValue);
    const inputValue = controlledValue ?? internalValue;

    const { suggestions, isLoading } = useContactSuggestions(inputValue, false, excludeIds);
    const listOpen = isOpen && suggestions.length > 0;

    const handleSelect = useCallback(
        (suggestion: ContactSuggestion) => {
            setSelectedIndex(0);
            setIsOpen(appendMode);
            inputRef.current?.focus();
            if (onPick) {
                onPick(suggestion);
                return;
            }

            const formattedContact = `${suggestion.displayName} <${suggestion.email}>`;

            const newValue =
                appendMode && inputValue
                    ? `${[...inputValue.trim().split(',').slice(0, -1), formattedContact].join(', ')}, `
                    : formattedContact;

            setInternalValue(newValue);
            onChange?.(newValue);
        },
        [inputValue, onChange, onPick, appendMode],
    );

    const handleInputChange = useCallback(
        (e: ChangeEvent<HTMLInputElement>) => {
            const newValue = e.target.value;
            setInternalValue(newValue);
            setSelectedIndex(0);
            setIsOpen(true);
            onChange?.(newValue);
        },
        [onChange],
    );

    const handleKeyDown = useCallback(
        (e: KeyboardEvent<HTMLInputElement>) => {
            if (!listOpen) return;

            switch (e.key) {
                case 'ArrowDown':
                    e.preventDefault();
                    setSelectedIndex((prev) => (prev < suggestions.length - 1 ? prev + 1 : prev));
                    break;

                case 'ArrowUp':
                    e.preventDefault();
                    setSelectedIndex((prev) => (prev > 0 ? prev - 1 : 0));
                    break;

                case 'Enter':
                case 'Tab':
                    e.preventDefault();
                    if (suggestions[selectedIndex]) {
                        handleSelect(suggestions[selectedIndex]);
                    }
                    break;

                case 'Escape':
                    e.preventDefault();
                    setIsOpen(false);
                    break;
            }
        },
        [listOpen, suggestions, selectedIndex, handleSelect],
    );

    const handleKeyDownSubmit = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key !== 'Enter' || event.defaultPrevented || !onSubmit) return;
        if (emptySubmitsForm && !inputValue.trim()) return;
        event.preventDefault();
        onSubmit(inputValue);
    };

    const handleFocus = useCallback(() => {
        setIsOpen(true);
    }, []);

    // The list closes a moment after a blur, so a click on a suggestion lands first. An unmount cancels the close.
    const blurTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
    useEffect(() => () => clearTimeout(blurTimer.current), []);
    const handleBlur = useCallback(() => {
        clearTimeout(blurTimer.current);
        blurTimer.current = setTimeout(() => {
            if (inputRef.current !== document.activeElement) {
                setIsOpen(false);
            }
        }, 300);
    }, []);

    return (
        <div className="relative">
            <Input
                id={id}
                ref={inputRef}
                value={inputValue}
                onChange={handleInputChange}
                onFocus={handleFocus}
                onBlur={handleBlur}
                onKeyDown={(e) => {
                    if (isImeKey(e.nativeEvent)) return;
                    handleKeyDown(e);
                    handleKeyDownSubmit(e);
                }}
                role="combobox"
                aria-expanded={listOpen}
                className={inputClassName}
                placeholder={placeholder}
                disabled={disabled}
                autoComplete={autoComplete}
                aria-invalid={ariaInvalid}
                aria-describedby={ariaDescribedBy}
            />

            {isOpen && (
                <ContactSuggestList
                    items={suggestions}
                    selectedIndex={selectedIndex}
                    onSelect={handleSelect}
                    className="w-full mt-1"
                />
            )}

            {isOpen && isLoading && (
                <div className="eigen-late absolute z-10 w-full bg-background mt-1 border rounded-md shadow-lg p-3 text-center">
                    Loading...
                </div>
            )}
        </div>
    );
}
