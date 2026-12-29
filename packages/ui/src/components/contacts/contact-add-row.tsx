// A field that suggests contacts as you type, with a + button beside it, for adding people one at a time, such as a
// share list or an event's guests. Enter in the field and the + both hand the typed person to the caller, and a
// caller may take a picked suggestion as it is. Neither submits a form the row sits in, unless the caller lets an
// Enter in the empty field do that. A person the caller couldn't take shows the reason under the field, as every
// form's field error does.

import type { ContactSuggestion } from '@workspace/lib/types/contact';
import { Plus } from 'lucide-react';
import { useId } from 'react';
import { FieldError } from '../field';
import { TooltipButton } from '../layout/toolbar/tooltip-button';
import { ContactAutosuggest } from './contact-autosuggest';

type ContactAddRowProps = {
    value: string;
    onChange: (value: string) => void;
    onSubmit: () => void;
    onPick?: (suggestion: ContactSuggestion) => void;
    error: string | undefined;
    excludeIds?: readonly string[];
    placeholder?: string;
    emptySubmitsForm?: boolean;
    id?: string;
    className?: string;
};

export function ContactAddRow({
    value,
    onChange,
    onSubmit,
    onPick,
    error,
    excludeIds,
    placeholder = 'Add people by name or email…',
    emptySubmitsForm,
    id,
    className,
}: ContactAddRowProps) {
    const errorId = useId();
    return (
        <div className={className}>
            <div className="flex items-center">
                <div className="flex-1 relative">
                    <ContactAutosuggest
                        id={id}
                        value={value}
                        onChange={onChange}
                        onPick={onPick}
                        excludeIds={excludeIds}
                        placeholder={placeholder}
                        onSubmit={onSubmit}
                        emptySubmitsForm={emptySubmitsForm}
                        aria-invalid={!!error}
                        aria-describedby={error ? errorId : undefined}
                    />
                </div>
                <TooltipButton
                    icon={Plus}
                    tooltipText="Add"
                    type="button"
                    className="ml-2 shrink-0"
                    onClick={onSubmit}
                    disabled={!value}
                />
            </div>
            {error && (
                <FieldError id={errorId} className="mt-1.5">
                    {error}
                </FieldError>
            )}
        </div>
    );
}
