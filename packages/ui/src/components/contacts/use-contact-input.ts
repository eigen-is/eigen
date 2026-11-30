// The typed value of a people-picking field, such as a guest list, a share dialog or a new chat. It parses
// "Name <email>" text and names a typed address by its contact, and a pick hands on its reference when it has one.
// A person already in the list is refused in every field alike, unless a member is picked for an address the list
// holds under someone else's reference. The caller's `onAdd` decides the rest; a refusal keeps the text, with the
// reason ContactAddRow shows under it. Typed text counts as a change, and the form's Save commits it.

import { useContacts } from '@workspace/lib/contacts';
import type { ContactSuggestion } from '@workspace/lib/types/contact';
import { contactFullName, findContactByEmail } from '@workspace/lib/types/contact';
import type { Reference } from '@workspace/lib/types/owner';
import type { ParsedContactInput } from '@workspace/lib/validation';
import { FIELD_MESSAGES, parseContactInput } from '@workspace/lib/validation';
import { useCallback, useState } from 'react';

// A typed person is only an address. A picked one also has a reference when the list it came from knows it, such as a
// member of the user's teams.
export type AddedPerson = NonNullable<ParsedContactInput> & { ref?: Reference };

// The person a commit added, nobody when the field was empty, or the reason it refused, which the field shows too.
type Committed = { added?: AddedPerson } | { refused: string };

type ContactInput = {
    value: string;
    setValue: (value: string) => void;
    handleChange: (input: string) => void;
    pick: (suggestion: ContactSuggestion) => void;
    submit: () => void;
    error: string | undefined;
    // Shows a reason found after the commit, such as the server refusing the person on Save.
    refuse: (reason: string) => void;
    hasText: boolean;
    commitTyped: () => Committed;
};

export function useContactInput({
    listed,
    listedRefs,
    onAdd,
}: {
    // The addresses or references the field's list holds already.
    listed: readonly string[];
    // The reference a listed address holds, by lower-case address. One address has one holder, so a member picked
    // under another reference is its new holder, and `onAdd` takes them to replace the former one.
    listedRefs?: ReadonlyMap<string, Reference>;
    // Returns the reason it refuses the person, or nothing to take them.
    onAdd: (person: AddedPerson) => string | undefined;
}): ContactInput {
    const { data: contacts } = useContacts();
    const [value, setValue] = useState('');
    // A reason holds until the text changes, so an edit or the caller's reset clears it, and retyping the same text
    // brings no old reason back before it is submitted again.
    const [refusal, setRefusal] = useState<string>();

    const refused = (reason: string): Committed => {
        setRefusal(reason);
        return { refused: reason };
    };

    const take = (person: AddedPerson): Committed => {
        const held = listedRefs?.get(person.email);
        const replaces = person.ref !== undefined && held !== undefined && held !== person.ref;
        if (!replaces && listed.some((id) => id.toLowerCase() === person.email || id === person.ref)) {
            return refused(`${person.email} is already in the list`);
        }
        const reason = onAdd(person);
        if (reason) return refused(reason);
        setValue('');
        return { added: person };
    };

    const add = (input: string): Committed => {
        const parsed = parseContactInput(input);
        if (!parsed) return refused(FIELD_MESSAGES.invalidEmail);
        const known = contacts && findContactByEmail(contacts, parsed.email);
        return take({
            email: parsed.email,
            displayName: parsed.displayName ?? ((known && contactFullName(known)) || undefined),
        });
    };

    const commitTyped = (): Committed => (value.trim() ? add(value) : {});

    // Stable, since callers reset the field from an effect that lists it.
    const reset = useCallback((next: string) => {
        setRefusal(undefined);
        setValue(next);
    }, []);

    const handleChange = (input: string) => {
        setRefusal(undefined);
        if (input.includes('<') && input.includes('>') && 'added' in add(input)) return;
        setValue(input);
    };

    return {
        value,
        setValue: reset,
        handleChange,
        pick: (suggestion) => {
            take({ email: suggestion.email.toLowerCase(), displayName: suggestion.displayName, ref: suggestion.ref });
        },
        submit: () => {
            commitTyped();
        },
        error: refusal,
        refuse: setRefusal,
        hasText: !!value.trim(),
        commitTyped,
    };
}
