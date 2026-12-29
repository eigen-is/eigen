// Excel's rule for a sheet name: not blank, a length limit, characters it refuses, and no quote at either end. Every
// place a name enters a workbook, such as a rename or a peer's op, holds it to this rule, so a name a formula prints
// reads back as the same sheet. The imports and exports repair a file's names to it.

import { sheetNameKey } from '@workspace/formula/text';
import { stripNonXmlChars } from '../core/xml';
import { truncateText } from '../validation/text';

export const MAX_SHEET_NAME_LENGTH = 31;
const FORBIDDEN_CHARACTERS = ['\\', '/', '?', '*', '[', ']', ':'];
export const SHEET_NAME_FORBIDDEN = new RegExp(`[${FORBIDDEN_CHARACTERS.map((c) => `\\${c}`).join('')}]`, 'g');
export const SHEET_NAME_END_QUOTES = /^'+|'+$/g;

// `search` ignores the global pattern's lastIndex, which `test` would carry from one call into the next.
export function isSheetName(name: string): boolean {
    return (
        name.trim().length > 0 &&
        name.length <= MAX_SHEET_NAME_LENGTH &&
        name.search(SHEET_NAME_END_QUOTES) === -1 &&
        name.search(SHEET_NAME_FORBIDDEN) === -1
    );
}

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
            candidate = `${truncateText(base, MAX_SHEET_NAME_LENGTH - suffix.length)}${suffix}`;
        }
        taken.add(sheetNameKey(candidate));
        return candidate;
    });
}

function legalSheetName(name: string): string {
    const replaced = stripNonXmlChars(name).replace(SHEET_NAME_FORBIDDEN, '_');
    const legal = truncateText(replaced, MAX_SHEET_NAME_LENGTH).replace(SHEET_NAME_END_QUOTES, '');
    return legal.trim() ? legal : '';
}
