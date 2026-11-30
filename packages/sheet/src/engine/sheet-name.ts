// A sheet's name: the one it takes when the workbook already holds its own, such as a copy the tab menu's Duplicate
// makes or a tab Import… brings, the one it takes in a file that breaks the rule, a rename, which every text naming
// the sheet follows, and a delete, which breaks every text naming it. It is DOM-free, so the editor names copies as
// the API does, and a live tab renames and deletes as the op replay does.

import { MAX_SHEET_NAME_LENGTH, SHEET_NAME_END_QUOTES, SHEET_NAME_FORBIDDEN } from '@workspace/lib/sheets';
import { stripNonXmlChars } from '@workspace/lib/xml';
import { sheetNameKey } from './a1-notation';

// What a file's sheets are called, each unique in any case: the first holding a name keeps it, any other is repaired
// and numbered as Excel numbers a copy. `reserved` holds names none may take, such as the workbook's own on an add.
export function legalSheetNames(names: readonly string[], reserved: readonly string[] = []): string[] {
    const taken = new Set(reserved.map(sheetNameKey));
    const kept = names.map((name) => {
        if (!name || name !== legalSheetName(name) || taken.has(sheetNameKey(name))) return undefined;
        taken.add(sheetNameKey(name));
        return name;
    });
    return kept.map((name, index) => {
        if (name !== undefined) return name;
        const base = legalSheetName(names[index]) || `Sheet${index + 1}`;
        let candidate = base;
        for (let copy = 2; taken.has(sheetNameKey(candidate)); copy += 1) {
            const suffix = ` (${copy})`;
            candidate = `${fit(base, MAX_SHEET_NAME_LENGTH - suffix.length)}${suffix}`;
        }
        taken.add(sheetNameKey(candidate));
        return candidate;
    });
}

function legalSheetName(name: string): string {
    const replaced = stripNonXmlChars(name).replace(SHEET_NAME_FORBIDDEN, '_');
    const legal = fit(replaced, MAX_SHEET_NAME_LENGTH).replace(SHEET_NAME_END_QUOTES, '');
    return legal.trim() ? legal : '';
}

// A cut between a surrogate pair's halves leaves a character XML can't hold, which the strip takes off.
function fit(name: string, length: number): string {
    return name.length > length ? stripNonXmlChars(name.slice(0, length)) : name;
}
