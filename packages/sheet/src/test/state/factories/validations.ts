import type { ConditionalFormatRule, DataValidationRule, ListOption, SheetValidation } from '@workspace/lib/sheets';
import { parseCellKey } from '@workspace/lib/sheets';
import type { Rect } from '@workspace/lib/sheets/ops';
import { generateNKeysBetween } from '@workspace/lib/vector';

type Unordered<R> = R extends unknown ? Omit<R, 'order'> : never;

// A sheet's conditional formats from a list, first to last: the ids f1, f2 and on, each with the next order key.
export function formatsOf(rules: readonly Unordered<ConditionalFormatRule>[]): Record<string, ConditionalFormatRule> {
    const orders = generateNKeysBetween(null, null, rules.length);
    return Object.fromEntries(rules.map((rule, i) => [`f${i + 1}`, { ...rule, order: orders[i] }]));
}

// A list rule of typed options, each a text or an option with its color, which lets one be picked or, with `several`,
// many.
export function listRule(options: readonly (string | ListOption)[], several = false): DataValidationRule {
    const rule: DataValidationRule = {
        type: 'list',
        options: options.map((option) => (typeof option === 'string' ? { text: option } : option)),
    };
    return several ? { ...rule, several: 1 } : rule;
}

// A list rule whose options are the cells of `rect` on `sheet`, or a source whose cells are gone with no rect.
export function sourceRule(sheet: string, rect: Rect | null, several = false): DataValidationRule {
    const rule: DataValidationRule = { type: 'list', source: rect && { sheet, rect } };
    return several ? { ...rule, several: 1 } : rule;
}

export function tickBox(checked = 'TRUE', unchecked = 'FALSE'): Extract<DataValidationRule, { type: 'tickBox' }> {
    return { type: 'tickBox', checked, unchecked };
}

// A sheet's validation rules given per cell: each cell its own rule, under the cell's key as its id.
export function validationsByCell(rules: Record<string, DataValidationRule>): Record<string, SheetValidation> {
    return Object.fromEntries(
        Object.entries(rules).map(([key, rule]) => {
            const [r, c] = parseCellKey(key);
            return [key, { ranges: [{ row: [r, r], column: [c, c] }], order: 'a0', rule }];
        }),
    );
}

// The cells a sheet's rules cover, as "r_c" keys in row order. Only for small ranges.
export function cellsWithRules(validations: Record<string, SheetValidation> | undefined): string[] {
    const cells: [number, number][] = [];
    for (const { ranges } of Object.values(validations ?? {})) {
        for (const { row, column } of ranges) {
            for (let r = row[0]; r <= row[1]; r += 1)
                for (let c = column[0]; c <= column[1]; c += 1) cells.push([r, c]);
        }
    }
    return cells.sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([r, c]) => `${r}_${c}`);
}
