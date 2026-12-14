// The fields of a form over a record that keeps changing under it, such as a contact card: a field the user changed
// stays, and every other field follows the record. A field typed back to what the record holds counts as unchanged. It
// also returns whether anything is typed, which is what the form's held etag answers to.

import { isEqual, omitBy } from 'es-toolkit';
import { useState } from 'react';

export function useFollowedFields<Fields extends Record<string, unknown>>(
    record: Fields,
): { fields: Fields; edit: (change: Partial<Fields>) => void; typing: boolean } {
    const [typed, setTyped] = useState<Partial<Fields>>({});
    return {
        fields: { ...record, ...typed },
        edit: (change) =>
            // An upload that finishes late brings the record of its own render, so only what it changes is compared.
            setTyped((current) =>
                omitBy({ ...current, ...change }, (value, name) => name in change && isEqual(value, record[name])),
            ),
        typing: Object.keys(typed).length > 0,
    };
}
